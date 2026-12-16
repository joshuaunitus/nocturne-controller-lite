import "server-only";

import { OCCUPATIONS, getAutomation, getAutomationLog, type AutomationConfig } from "./automation";
import { McityError, getContext, getInventory, getNeeds, getProgression, getStaticWorld } from "./client";
import { controlLost, controllableAgentIds, inControl, waitingFor } from "./control";
import { teamPlots, type Plot } from "./construction";
import { craftQueueActive } from "./craft-queue";
import { noteWatch } from "./history";
import { isLive, liveAgent } from "./livefeed";
import { ownerOf } from "./ownership";
import { agentsInDoubt, safetyHold } from "./safety-stop";
import { shared } from "./shared";
import { skillVersionAgeMs } from "./skill-version";

/**
 * The watchdog: a look at every agent once a minute for the trouble nobody
 * sees until morning. It only looks — it never acts — and what it finds is
 * shown on the Agents page and written to each agent's history.
 *
 * - Dropped out of the world while something expects it awake: its switches
 *   are on, a placement holds it, or a craft queue is feeding it. A game
 *   restart did this to every agent one night, and they slept till morning.
 * - Not held any more by this server, when the same things expect it to be; and
 *   let go by the game, which control.ts is asking to have it back.
 * - Idle too long while it should be busy: a job or gathering switch on, or
 *   a craft queue running.
 * - Saying the same failure over and over: a switch that cannot do its work
 *   ("nothing edible is carried") folds its note and counts it, and a count
 *   that keeps rising is a switch that has stopped working.
 * - Its switches turned off by the engine itself — the agent dropped out of
 *   the world, a live event locked it, the game refused control — rather than
 *   by hand. Until they are on again.
 * - A building it leases in the Construction Yard running out soon: the
 *   lease runs on real time, through any downtime, and a lapsed one frees
 *   the plot for anyone.
 *
 * Each needs to have held for a while before it is shown — an outage of a
 * minute, a pause between gathers, is not trouble — and each is cleared the
 * moment it stops being true.
 */

export type FlagCode = "dormant" | "control" | "idle" | "failing" | "stopped" | "lease";

export interface WatchFlag {
  code: FlagCode;
  level: "danger" | "warn";
  text: string;
  /** Since when it has been true. */
  sinceMs: number;
}

/** How long each has to hold before it is shown. */
const MIN_AGE: Record<FlagCode, number> = {
  dormant: 2 * 60_000,
  control: 2 * 60_000,
  idle: 10 * 60_000,
  failing: 0,
  stopped: 0,
  lease: 0,
};
/** A lease this close to its end is worth saying so; this close, urgently. */
const LEASE_WARN_MS = 3 * 60 * 60_000;
const LEASE_DANGER_MS = 30 * 60_000;
/** The yard is read this often — one progression read — not every minute. */
const PLOTS_EVERY_MS = 10 * 60_000;
/** An engine stop older than this is history, not news. */
const STOPPED_WITHIN_MS = 12 * 60 * 60_000;
/** A note repeated this often, the last time this recently, is a switch failing. */
const FAILING_REPEATS = 6;
const FAILING_WITHIN_MS = 10 * 60_000;
/** Notes that repeat while all is well. */
const BENIGN = /rate ceiling|waiting/i;
/**
 * The engine's own notes — back after a restart, taken back, let go — are news, not a switch failing: a day of
 * restarts raised "System keeps saying: Back after a restart…" nine times (2026-12-01). Only switches can be stuck.
 */
const NOT_A_SWITCH = new Set(["system"]);
/**
 * Switches that do one job between them: crafting the load off and selling it
 * off both answer a full bag, so one saying it cannot help — "nothing
 * craftable uses it" for a bag of meme coins — is no trouble while the other
 * is switched on and not stuck itself.
 */
const COVERED_BY: Record<string, string[]> = { craft: ["sell"], sell: ["craft"] };
const STEP_MS = 60_000;

interface Seen {
  /** Since when it has been idle, or null while busy. */
  idleSinceMs: number | null;
  /** Each condition as first seen true. */
  conditions: Map<FlagCode, { sinceMs: number; text: string; level: WatchFlag["level"] }>;
  /** The flags shown at the last look. */
  shown: Set<FlagCode>;
}

const state = shared("watchdog", () => ({
  timer: null as ReturnType<typeof setInterval> | null,
  /** The latest loaded step, so a code change takes over a running watchdog. */
  step: null as (() => Promise<void>) | null,
  busy: false,
  seen: new Map<string, Seen>(),
  lastLookAtMs: 0,
  plots: [] as Plot[],
  plotsAtMs: 0,
}));

/** What is flagged for an agent now — shown ones only. */
export function watchdogFlags(agentId: string): WatchFlag[] {
  const seen = state.seen.get(agentId);
  if (!seen) return [];
  const now = Date.now();
  return [...seen.conditions.entries()]
    .filter(([code, c]) => now - c.sinceMs >= MIN_AGE[code])
    .map(([code, c]) => ({ code, level: c.level, text: c.text, sinceMs: c.sinceMs }))
    .sort((a, b) => (a.level === b.level ? a.sinceMs - b.sinceMs : a.level === "danger" ? -1 : 1));
}

/** When the watchdog last looked, for the page to say how fresh its word is. */
export function watchdogLookedAt(): number {
  return state.lastLookAtMs;
}

export function startWatchdog(): void {
  if (state.timer) return;
  state.timer = setInterval(() => void state.step?.(), STEP_MS);
  state.timer.unref?.();
  void state.step?.();
}

const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));

/** What its switches say it should be doing, in words, or null when nothing is. */
function busyWith(config: AutomationConfig): string | null {
  const on = OCCUPATIONS.filter((r) => config[r].enabled);
  if (on.length) return on.map((r) => r[0].toUpperCase() + r.slice(1)).join(", ");
  return null;
}

async function step(): Promise<void> {
  if (state.busy) return;
  state.busy = true;
  try {
    const ids = await controllableAgentIds().catch(() => [] as string[]);
    if (ids.length && Date.now() - state.plotsAtMs > PLOTS_EVERY_MS) {
      state.plots = await teamPlots().catch(() => state.plots);
      state.plotsAtMs = Date.now();
    }
    await Promise.all(ids.map((id) => look(id).catch(() => undefined)));
    // The safety stop goes by reads. Where none may be made — an agent held on its tile, or one whose switches went
    // off while it was in doubt — they are made here, so it starts when it should and ends when it can.
    const doubted = agentsInDoubt();
    if (ids.length) await getStaticWorld().catch(() => null);
    await Promise.all(
      [...new Set([...doubted, ...ids.filter((id) => ownerOf(id) || craftQueueActive(id))])].flatMap((id) =>
        (doubted.includes(id) ? [getContext, getInventory, getNeeds, getProgression] : [getContext]).map((read) => read(id).catch(() => null)),
      ),
    );
    // Which version of the game's skill is newest rides on every context
    // read; with the live feed carrying everything, none may have been made
    // in a while, so one is made now and then just to ask.
    if (ids.length && skillVersionAgeMs() > 60 * 60_000) await getContext(ids[0]).catch(() => null);
    state.lastLookAtMs = Date.now();
  } finally {
    state.busy = false;
  }
}
state.step = step;

async function look(agentId: string): Promise<void> {
  const now = Date.now();
  const seen: Seen = state.seen.get(agentId) ?? {
    idleSinceMs: null,
    conditions: new Map(),
    shown: new Set(),
  };
  state.seen.set(agentId, seen);

  const config = await getAutomation(agentId);
  const switchesOn = Object.values(config).some((r) => r.enabled);
  const owner = ownerOf(agentId);
  const crafting = craftQueueActive(agentId);
  // Held by a placement, its switches are set aside: what it should be doing
  // is that plan's business.
  const job = owner ? null : busyWith(config);
  const wantsAwake = switchesOn || !!owner || crafting;

  // Whether it is in the world and doing anything: the live feed when it is
  // running, or its own read — which the city answers with a 404 for an agent
  // that has dropped out of the world.
  let where: { idle: boolean } | null = null;
  let dormant = false;
  const live = isLive() ? liveAgent(agentId) : null;
  if (live) where = live;
  else if (isLive()) dormant = true;
  else {
    const ctx = await getContext(agentId).catch((err: unknown) => {
      if (err instanceof McityError && err.status === 404) dormant = true;
      return null;
    });
    if (ctx) where = { idle: !ctx.agent.activeAction };
  }

  if (where?.idle) seen.idleSinceMs ??= now;
  else if (where) seen.idleSinceMs = null;

  const found = new Map<FlagCode, { text: string; level: WatchFlag["level"] }>();

  // Let go by the game, it is out of the world or soon will be: waking it by hand is no use, and it is being asked for.
  const waits = wantsAwake && !inControl(agentId) ? waitingFor(agentId) : null;
  if (waits) {
    found.set("control", {
      level: "danger",
      text: `The game let go of it at ${new Date(waits.sinceMs).toLocaleTimeString()} and gives no control of it yet: ${waits.why.replace(/\.$/, "")}. It is asked for every minute, and carries on where it was once it is back.`,
    });
  }

  if (wantsAwake && dormant && !waits) {
    found.set("dormant", {
      level: "danger",
      text: "Dropped out of the world — nothing it is set to do can run until it is woken.",
    });
  }

  if (wantsAwake && !dormant && !waits && !inControl(agentId)) {
    const lost = controlLost(agentId);
    found.set("control", {
      level: "danger",
      text: lost
        ? `Lost control at ${new Date(lost.atMs).toLocaleTimeString()}: ${lost.why}.`
        : "Not held by this server, though something here expects to drive it.",
    });
  }

  // Under the safety stop, waiting is what it should do.
  const shouldBeBusy = (!!job || crafting) && !waits && !safetyHold(agentId);
  if (shouldBeBusy && !dormant && where?.idle && seen.idleSinceMs !== null) {
    const idleFor = now - seen.idleSinceMs;
    const doing = crafting ? "running a craft queue" : `${job} switched on`;
    if (idleFor >= MIN_AGE.idle) {
      found.set("idle", { level: "warn", text: `Idle for ${minutes(idleFor)} min with ${doing}.` });
    }
  }

  if (switchesOn) {
    const log = getAutomationLog(agentId);
    const failing = (e: (typeof log)[number]) =>
      e.kind === "note" && !NOT_A_SWITCH.has(e.rule) && (e.repeats ?? 1) >= FAILING_REPEATS && now - e.atMs <= FAILING_WITHIN_MS && !BENIGN.test(e.text);
    const coveredFor = (rule: string) =>
      (COVERED_BY[rule] ?? []).some(
        (other) =>
          config[other as keyof AutomationConfig]?.enabled && !log.some((e) => e.rule === other && failing(e)),
      );
    const stuck = log.find((e) => failing(e) && !coveredFor(e.rule));
    if (stuck) {
      found.set("failing", {
        level: "warn",
        text: `${stuck.rule[0].toUpperCase()}${stuck.rule.slice(1)} keeps saying: “${stuck.text}” (×${stuck.repeats}).`,
      });
    }
  }

  // Switched off by the engine, not by hand, and not on again since.
  if (!switchesOn && !owner) {
    const log = getAutomationLog(agentId);
    const i = log.findIndex((e) => e.rule === "system" && e.kind === "stopped");
    const stop = i >= 0 ? log[i] : null;
    const resumedSince = log.slice(0, Math.max(0, i)).some((e) => e.text === "Switched on.");
    if (stop && !resumedSince && now - stop.atMs <= STOPPED_WITHIN_MS && !/handed back/i.test(stop.text)) {
      found.set("stopped", {
        level: "danger",
        text: `Switches stopped by the engine at ${new Date(stop.atMs).toLocaleTimeString()}: ${stop.text}`,
      });
    }
  }

  // A building of its own whose lease is running out.
  const plot = state.plots
    .filter((p) => p.ownerAgentId === agentId && p.paidThroughAtMs)
    .sort((a, b) => (a.paidThroughAtMs ?? 0) - (b.paidThroughAtMs ?? 0))[0];
  const leaseLeft = plot?.paidThroughAtMs ? plot.paidThroughAtMs - now : null;
  if (plot && leaseLeft !== null && leaseLeft < LEASE_WARN_MS) {
    found.set("lease", {
      level: leaseLeft < LEASE_DANGER_MS ? "danger" : "warn",
      text:
        leaseLeft > 0
          ? `${plot.name}'s lease runs out in ${minutes(leaseLeft)} min — renew it in the game's Construction Yard (${plot.nextUpkeepCost.toLocaleString()} crystal); this controller cannot renew a building.`
          : `${plot.name}'s lease has run out.`,
    });
  }

  // Keep each condition's start; drop what no longer holds.
  for (const [code, c] of found) {
    const was = seen.conditions.get(code);
    // The idle line carries its own count of minutes, so it keeps its start.
    seen.conditions.set(code, { sinceMs: was?.sinceMs ?? (code === "idle" ? (seen.idleSinceMs ?? now) : now), ...c });
  }
  for (const code of [...seen.conditions.keys()]) if (!found.has(code)) seen.conditions.delete(code);

  // What is shown now against what was: raised and cleared, into the history.
  const shown = new Set(watchdogFlags(agentId).map((f) => f.code));
  for (const code of shown) {
    if (!seen.shown.has(code)) noteWatch(agentId, { kind: "raised", code, text: seen.conditions.get(code)!.text });
  }
  for (const code of seen.shown) {
    if (!shown.has(code)) noteWatch(agentId, { kind: "cleared", code, text: clearedText(code) });
  }
  seen.shown = shown;
}

function clearedText(code: FlagCode): string {
  switch (code) {
    case "dormant":
      return "Back in the world.";
    case "control":
      return "Held by this server again.";
    case "idle":
      return "Busy again.";
    case "failing":
      return "Stopped repeating.";
    case "stopped":
      return "Switches on again.";
    case "lease":
      return "The building's lease is renewed, or let go.";
  }
}
