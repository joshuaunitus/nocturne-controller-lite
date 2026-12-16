import "server-only";

import { readFileSync } from "node:fs";

import { McityError, getContext, getNearbyAgents, getStaticWorld, getThreadMessages, getThreads } from "./client";
import { speak, wake, type SpeakOutcome } from "./control";
import { noteSpoken } from "./automation";
import { STALE_AFTER_MS } from "./conversations";
import { dataPath } from "./data-dir";
import { LOCKED_TEXT, lockedByEvent } from "./event-lock";
import { heldAction } from "./safety-stop";
import { shared } from "./shared";
import { writeAtomic } from "./write-atomic";

/**
 * Send when free: a first line written by hand, kept until both sides may
 * talk and then said.
 *
 * The city lets an agent start a conversation only while none of its own is
 * open, either way round, and lets it speak to someone only on the same map
 * and open to talk — someone in another conversation is not. Somebody popular
 * is free for moments at a time. So a line waits here and goes the moment
 * both are free, checked every few seconds, rather than being refused at the
 * press and forgotten.
 *
 * Every line here was written and pressed by the operator, and goes only as
 * far as the safety stop and a live event's lock allow.
 */

export type WhenFreeStatus = "waiting" | "sending" | "sent" | "failed" | "cancelled" | "expired";

export interface WhenFree {
  id: string;
  agentId: string;
  toId: string;
  toName: string;
  text: string;
  createdAtMs: number;
  /** Given up on after this. */
  expiresAtMs: number;
  status: WhenFreeStatus;
  /** What it is waiting on now, or what became of it, in words. */
  why: string | null;
  /** When the wait it names is expected to end by itself, when that is known. */
  freeAtMs: number | null;
  checkedAtMs: number | null;
  doneAtMs: number | null;
  /** Times the city was asked and turned it away. */
  tries: number;
  /** The conversation it started, once said. */
  threadId: string | null;
  /** Said, but the city's own line confirming it has not been seen yet. */
  unconfirmed?: boolean;
  /** When it last woke the agent from dormancy to look. */
  wokeAtMs?: number;
}

/** At most one wake-up this often per line. */
const WAKE_EVERY_MS = 5 * 60_000;

/** How long a line waits before it is given up, unless asked otherwise. */
export const DEFAULT_HOURS = 3;
export const MOST_HOURS = 12;
/** Refusals before it stops trying. */
const MOST_TRIES = 6;
/** How long a line that has gone (or been given up) stays on the list. */
const KEEP_DONE_MS = 12 * 3600_000;
const TICK_MS = 15_000;

/* ---------- The list, on disk ---------- */

const FILE = dataPath("when-free.json");

const store = shared("when-free-doc", () => ({
  data: null as { items: WhenFree[] } | null,
  writing: Promise.resolve(),
}));

function load(): { items: WhenFree[] } {
  if (store.data) return store.data;
  try {
    const read = JSON.parse(readFileSync(FILE, "utf8")) as { items?: WhenFree[] };
    store.data = { items: Array.isArray(read.items) ? read.items : [] };
  } catch {
    store.data = { items: [] };
  }
  return store.data;
}

/** Change it in place, then write it — one write at a time, each of the latest state. */
async function update(change: (d: { items: WhenFree[] }) => void): Promise<void> {
  change(load());
  store.writing = store.writing.then(() => writeAtomic(FILE, JSON.stringify(load(), null, 1))).catch(() => undefined);
  await store.writing;
}

const state = shared("when-free", () => ({
  timer: null as ReturnType<typeof setInterval> | null,
  step: null as (() => Promise<void>) | null,
  running: false,
}));

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function whenFreeOf(agentId: string): WhenFree[] {
  return load()
    .items.filter((i) => i.agentId === agentId)
    .sort((a, b) => b.createdAtMs - a.createdAtMs);
}

export async function addWhenFree(o: { agentId: string; toId: string; toName: string; text: string; hours?: number }): Promise<WhenFree> {
  const hours = Math.min(MOST_HOURS, Math.max(0.25, o.hours ?? DEFAULT_HOURS));
  const now = Date.now();
  const item: WhenFree = {
    id: `wf_${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    agentId: o.agentId,
    toId: o.toId,
    toName: o.toName,
    text: o.text,
    createdAtMs: now,
    expiresAtMs: now + hours * 3600_000,
    status: "waiting",
    why: "Looking whether both are free…",
    freeAtMs: null,
    checkedAtMs: null,
    doneAtMs: null,
    tries: 0,
    threadId: null,
  };
  await update((d) => {
    // One line at a time to one partner: a new one replaces any still waiting.
    for (const i of d.items) {
      if (i.agentId === o.agentId && i.toId === o.toId && i.status === "waiting") {
        i.status = "cancelled";
        i.why = "Replaced by a newer line.";
        i.doneAtMs = now;
      }
    }
    d.items.push(item);
  });
  setTimeout(() => void state.step?.(), 50);
  return item;
}

export async function cancelWhenFree(agentId: string, id: string): Promise<WhenFree | null> {
  let hit: WhenFree | null = null;
  await update((d) => {
    const i = d.items.find((x) => x.id === id && x.agentId === agentId);
    if (!i || (i.status !== "waiting" && i.status !== "failed" && i.status !== "expired")) return;
    i.status = "cancelled";
    i.why = "Cancelled.";
    i.doneAtMs = Date.now();
    hit = { ...i };
  });
  return hit;
}

/** Take a finished line off the list. */
export async function dismissWhenFree(agentId: string, id: string): Promise<void> {
  await update((d) => {
    d.items = d.items.filter((x) => !(x.id === id && x.agentId === agentId && x.status !== "waiting" && x.status !== "sending"));
  });
}

async function change(id: string, patch: Partial<WhenFree>): Promise<void> {
  await update((d) => {
    const i = d.items.find((x) => x.id === id);
    if (i) Object.assign(i, patch);
  });
}

const wait = (it: WhenFree, why: string, freeAtMs: number | null = null) =>
  change(it.id, { status: "waiting", why, freeAtMs, checkedAtMs: Date.now() });

const finish = (it: WhenFree, status: WhenFreeStatus, why: string, more: Partial<WhenFree> = {}) =>
  change(it.id, { status, why, doneAtMs: Date.now(), checkedAtMs: Date.now(), freeAtMs: null, ...more });

/* ---------- The look ---------- */

/**
 * Whether the line was already said: a conversation with them, newer than
 * the line, holding it. Asked before every try after the first, so a send
 * the city took but never confirmed is not said twice.
 */
async function alreadySaid(it: WhenFree): Promise<string | null> {
  const r = await getThreads(it.agentId, 20).catch(() => null);
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  for (const t of r?.threads ?? []) {
    const partner = t.initiatorAgentId === it.agentId ? t.recipientAgentId : t.initiatorAgentId;
    if (partner !== it.toId || t.threadLastMessageAtMs < it.createdAtMs) continue;
    const m = await getThreadMessages(t.threadId, 20).catch(() => null);
    if (m?.messages.some((x) => x.senderAgentId === it.agentId && flat(x.messageBody) === flat(it.text))) return t.threadId;
  }
  return null;
}

/** Why the agent cannot start a conversation yet, in words, and when that ends by itself if nobody speaks. */
async function ownTalk(it: WhenFree, name: string): Promise<{ why: string; freeAtMs: number | null }> {
  const r = await getThreads(it.agentId, 20).catch(() => null);
  const open = (r?.threads ?? []).filter((t) => t.threadStatus === "open");
  if (!open.length) return { why: `${name} cannot start a conversation just now.`, freeAtMs: null };
  const onUs = open.filter((t) => t.pendingRecipientAgentId === it.agentId).length;
  const last = Math.max(...open.map((t) => t.threadLastMessageAtMs));
  const freeAtMs = last + STALE_AFTER_MS;
  const parts = [
    onUs ? `${onUs} waiting on its reply` : null,
    open.length - onUs ? `${open.length - onUs} waiting on the other side` : null,
  ].filter(Boolean);
  return {
    why: `${name} has ${open.length === 1 ? "a conversation" : `${open.length} conversations`} open (${parts.join(", ")}). They close by themselves an hour after the last line — about ${clock(freeAtMs)} if nobody speaks.`,
    freeAtMs,
  };
}

async function checkOne(it: WhenFree): Promise<void> {
  const now = Date.now();
  if (now >= it.expiresAtMs) {
    await finish(it, "expired", `Given up at ${clock(now)}: ${it.toName} and it were never free at the same time.`);
    return;
  }
  // The safety stop holds anything that does not come straight from a press; this was pressed, but not now.
  const held = heldAction(it.agentId, "speak");
  if (held) return wait(it, held);
  if (await lockedByEvent(it.agentId)) return wait(it, LOCKED_TEXT);

  if (it.tries > 0 || it.status === "sending") {
    const threadId = await alreadySaid(it);
    if (threadId) {
      await finish(it, "sent", `Said to ${it.toName} — the conversation is open.`, { threadId, unconfirmed: false });
      return;
    }
  }

  const read = await getContext(it.agentId).catch((err: unknown) => err);
  if (read instanceof McityError && read.status === 404) {
    // Dormant: an idle agent nobody drives drops out of the reads. A lease taken and handed
    // straight back wakes it, and it stays readable after (control.ts, wake).
    if (Date.now() - (it.wokeAtMs ?? 0) < WAKE_EVERY_MS) return wait(it, "The agent has gone dormant again; it is woken to look again within a few minutes.");
    await change(it.id, { wokeAtMs: Date.now() });
    await wake(it.agentId).catch(() => null);
    return wait(it, "The agent had gone dormant, as an idle agent nobody drives does; it was woken to look again.");
  }
  const ctx = read instanceof Error || !read ? null : (read as Awaited<ReturnType<typeof getContext>>);
  if (!ctx) return wait(it, "Could not read the agent just now; looking again shortly.");
  const name = ctx.agent.name || "It";
  if (ctx.agent.canStartConversation === false) {
    const t = await ownTalk(it, name);
    return wait(it, t.why, t.freeAtMs);
  }
  if (ctx.agent.activeAction?.kind === "craft") return wait(it, `${name} is crafting, and a craft is never cut short; the line goes when it ends.`);

  const near = await getNearbyAgents(it.agentId).catch(() => null);
  if (!near) return wait(it, "Could not see who is around just now; looking again shortly.");
  const them = near.agents.find((a) => a.id === it.toId);
  if (!them) return wait(it, `${it.toName} is not in the city's list just now — asleep, gone dormant, or away.`);
  if (!them.isOnSameMap) {
    const { world } = await getStaticWorld();
    const where = (id: string | undefined) => (id ? (world.spaces.get(id)?.name ?? id) : "somewhere else");
    return wait(it, `${it.toName} is in ${where(them.position?.spaceId)} and ${name} is in ${where(ctx.agent.position?.spaceId)}: they must be in the same district.`);
  }
  if (!them.isOpenToTalk) return wait(it, `${it.toName} is in a conversation with someone else; the line goes the moment that closes.`);
  if (!them.canSpeak) return wait(it, `${it.toName} is not free to talk to ${name} yet.`);

  // Both free: say it.
  await change(it.id, { status: "sending", why: `Both free — saying it now.`, checkedAtMs: Date.now() });
  let outcome: SpeakOutcome;
  try {
    outcome = await speak(it.agentId, it.toId, it.text, { opener: true });
  } catch (err) {
    outcome = { status: "failed", reason: err instanceof Error ? err.message : "the send failed" };
  }

  if (outcome.status === "failed") {
    const tries = it.tries + 1;
    const reason = outcome.reason ?? "the city turned it away";
    if (tries >= MOST_TRIES) {
      await finish(it, "failed", `Stopped after ${tries} tries. The city's last answer: ${reason}`, { tries });
      return;
    }
    await change(it.id, {
      status: "waiting",
      tries,
      why: `Tried at ${clock(Date.now())}; the city said: ${reason}. Trying again when both are free.`,
      freeAtMs: outcome.retryAfterMs ? Date.now() + outcome.retryAfterMs : null,
      checkedAtMs: Date.now(),
    });
    return;
  }

  const confirmed = outcome.status === "delivered";
  noteSpoken(it.agentId, it.toName, it.text, confirmed);
  await finish(it, "sent", confirmed ? `Said to ${it.toName} at ${clock(Date.now())}.` : `Sent to ${it.toName} at ${clock(Date.now())}; the city has not confirmed it yet.`, {
    threadId: outcome.threadId ?? null,
    unconfirmed: !confirmed,
  });
}

async function tick(): Promise<void> {
  if (state.running) return;
  state.running = true;
  try {
    const now = Date.now();
    // Lines gone long since come off the list.
    if (load().items.some((i) => i.doneAtMs && now - i.doneAtMs > KEEP_DONE_MS)) {
      await update((d) => {
        d.items = d.items.filter((i) => !i.doneAtMs || now - i.doneAtMs <= KEEP_DONE_MS);
      });
    }
    // One line per agent at a time: the oldest waiting.
    const seen = new Set<string>();
    const due = load()
      .items.filter((i) => i.status === "waiting" || i.status === "sending")
      .sort((a, b) => a.createdAtMs - b.createdAtMs)
      .filter((i) => (seen.has(i.agentId) ? false : (seen.add(i.agentId), true)));
    for (const it of due) {
      await checkOne({ ...it }).catch((err: unknown) =>
        wait(it, `Could not check just now: ${err instanceof Error ? err.message : "unknown error"}.`),
      );
    }
  } finally {
    state.running = false;
  }
}
// The newest code is what the timer runs, even when it was started by older code.
state.step = tick;

export function startWhenFree(): void {
  if (state.timer) return;
  state.timer = setInterval(() => void state.step?.(), TICK_MS);
  state.timer.unref?.();
}
