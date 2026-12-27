import "server-only";

import { readFile } from "node:fs/promises";

import { getContext, getInventory, getNearbyAgents, getProgression, getStaticWorld, McityError } from "./client";
import { arm, controlState, inControl, leaseLapsed, noteWaiting, release, submitAction, worthWaiting } from "./control";
import { getAutomation, noteCraftQueue, onTheWay, toBench } from "./automation";
import { itemIcons, type ItemIcon } from "./item-icons";
import { LIMIT_REACHED } from "./item-info";
import { heldAction } from "./safety-stop";
import { shared } from "./shared";
import { writeAtomic } from "./write-atomic";
import { dataPath } from "./data-dir";

/**
 * Crafting past the game's ceiling.
 *
 * The game takes at most a hundred batches in one order — "batches must be
 * between 1 and 100" is its own refusal — and a hundred Synthwood Boards is
 * about four minutes of work. Twelve thousand is a day of pressing a button.
 * So an order for more is kept here and fed to the game a hundred at a time:
 * each time the agent stops crafting, the next hundred goes in, until the
 * amount is made or the materials run out.
 *
 * Progress is counted from the bag, not from orders sent. An order can be cut
 * short — a heal, a hand-pressed action, a restart — and counting orders would
 * then claim boards nobody made. Each order notes the output count before it
 * starts, and whatever it adds is what it made.
 *
 * Kept on disk so a restart picks the job back up where it stood.
 *
 * Behind the job at work, a queue of more: when one finishes — made in full,
 * out of materials, or refused by the game — the next starts on its own, so
 * an evening's crafting can be lined up in one go. A stop by hand, or a plan
 * taking the agent, pauses the queue instead; it waits for a Resume.
 */

/** The game's own limit on one craft order. */
export const MAX_BATCHES_PER_ORDER = 100;

/** How often a running job looks at its agent. */
const POLL_MS = 5_000;

/**
 * After an order goes in, how long to wait for the craft to show up before
 * deciding it did not take. The first order walks to a workbench first, which
 * is still a craft action, so this only covers the game noticing the order.
 */
const START_GRACE_MS = 15_000;

/** Orders in a row that made nothing before the job gives up. */
const STALL_LIMIT = 3;

const FILE = dataPath("craft-queue.json");

export interface CraftJob {
  recipeId: string;
  name: string;
  outputItemId: string;
  outputName: string;
  outputPerBatch: number;
  /** Batches asked for in all. */
  target: number;
  /** Batches made so far, counted from the bag. */
  made: number;
  startedAtMs: number;
  status: "running" | "done" | "stopped";
  /** Why it stopped, or null while it runs. */
  reason: string | null;
  /** Seconds one batch takes, for an estimate of what is left. */
  secondsPerBatch: number;
  /**
   * The order in flight: when it went in, the output count before it, and how
   * many of its batches have landed so far — which is what lets the page count
   * up through an order instead of jumping a hundred at a time.
   */
  order: {
    sentAtMs: number;
    batches: number;
    before: number;
    seenCrafting: boolean;
    done?: number;
    /** When it was first seen at the bench, and when `done` last moved — the pace the page counts on at. */
    craftingSinceMs?: number;
    doneAtMs?: number;
    /** Taken by the game, but the agent is still on its way to the bench. */
    walking?: boolean;
    /**
     * When the batch at work ends by the game's clock — its craft's
     * `endsAtMs`, which moves on a recipe's length each batch (12.5 s steps
     * on a 12.5 s recipe, measured 2026-12-12) — and the count `done` it was
     * read alongside. The page fills the bar toward it, so one long batch is
     * seen going rather than landing all at once.
     */
    batchEndsAtMs?: number;
    batchEndsDone?: number;
  } | null;
  stalls: number;
  finishedAtMs: number | null;
  /**
   * The recipe a Skip left at work in the game. Its craft is this job's to
   * replace with its first order, not one to wait out: an order runs up to a
   * hundred batches, and on 2026-11-21 an agent went on cooking eels for minutes
   * after a Skip, the next job standing by until they ran out. Null once the
   * game is on to something else.
   */
  replaces?: string | null;
  /** Made for another of ours, who is sent it once it is made (a kept tool, see craftFirst): its id and name. */
  forAgentId?: string | null;
  forName?: string | null;
}

/**
 * Whether the game's craft is of this recipe. The live feed names a craft
 * "craft:<recipeId>" (seen 2026-11-21, "craft:refine_river_eel_stock"); any
 * other form reads as not, and the job waits the craft out as before.
 */
function isCraftOf(action: { kind: string; activity?: string | null } | null | undefined, recipeId: string): boolean {
  return action?.kind === "craft" && action.activity === `craft:${recipeId}`;
}

const jobs = shared("craft-queue-jobs", () => ({ loaded: false, map: new Map<string, CraftJob>() }));
const loops = shared("craft-queue-loops", () => new Map<string, ReturnType<typeof setInterval>>());
const ticking = shared("craft-queue-ticking", () => new Set<string>());

/** The one read of the jobs in flight: a second, landing later, would put fresh copies over jobs already handed out. */
const jobsLoading = shared("craft-queue-jobs-loading", () => ({ p: null as Promise<Map<string, CraftJob>> | null }));

async function load(): Promise<Map<string, CraftJob>> {
  if (jobs.loaded) return jobs.map;
  jobsLoading.p ??= (async () => {
    try {
      const raw = JSON.parse(await readFile(FILE, "utf8")) as Record<string, CraftJob>;
      // A job set while the file was being read is newer than the file's.
      for (const [id, job] of Object.entries(raw)) if (!jobs.map.has(id)) jobs.map.set(id, job);
    } catch {
      // No file yet, or a bad one: start empty.
    }
    jobs.loaded = true;
    return jobs.map;
  })();
  return jobsLoading.p;
}

async function save(): Promise<void> {
  await writeAtomic(FILE, JSON.stringify(Object.fromEntries(jobs.map), null, 2));
}

/** The job for this agent, running or last finished; null if there never was one. */
export async function craftJobFor(agentId: string): Promise<CraftJob | null> {
  return (await load()).get(agentId) ?? null;
}

/**
 * The job at the bench right now, read without waiting: one that runs. Null until the jobs are first read, which
 * happens behind this the first time.
 */
export function craftJobNow(agentId: string): CraftJob | null {
  if (!jobs.loaded) void load().catch(() => undefined);
  const j = jobs.map.get(agentId);
  return j?.status === "running" ? j : null;
}

/**
 * True while a job is feeding orders. Read synchronously by the automation
 * engine, so work and the other occupying switches stand aside for it rather
 * than restart a job in the gap between two orders.
 */
export function craftQueueActive(agentId: string): boolean {
  return jobs.map.get(agentId)?.status === "running" || handingOver.has(agentId);
}

/**
 * Agents between one queued craft and the next. The job just ended is no
 * longer running, so without this the switches took the gap: a Skip sent
 * an agent toward the salve vendor and then to the farm before the next craft
 * started. They wait it out now, as they do while a craft runs.
 */
const handingOver = shared("craft-queue-handing-over", () => new Set<string>());

/** Run a hand-over with the switches held off, however it ends. */
async function handOver<T>(agentId: string, run: () => Promise<T>): Promise<T> {
  handingOver.add(agentId);
  try {
    return await run();
  } finally {
    handingOver.delete(agentId);
  }
}

export async function startCraftJob(
  agentId: string,
  recipeId: string,
  batches: number,
  /** A craft a Skip left at work, for this job's first order to replace; and who it is made for, when another of ours. */
  { replaces, forAgentId, forName }: { replaces?: string; forAgentId?: string | null; forName?: string | null } = {},
): Promise<CraftJob> {
  const target = Math.floor(batches);
  if (!Number.isFinite(target) || target < 1) throw new Error("Ask for at least one batch.");

  // With the recipes the game will not take now, so a refusal says the game's reason: without them, one blocked —
  // a worn Alloy Cuirass counted against its carry limit — read "not open to this agent" (2026-12-12).
  const [{ index }, progression] = await Promise.all([
    getStaticWorld(),
    getProgression(agentId, { includeBlocked: true }),
  ]);
  const def = index.recipes.get(recipeId);
  if (!def) throw new Error("No such recipe.");
  const out = def.outputs[0];
  if (!out) throw new Error(`${def.name} makes nothing the bag can count.`);
  const cap = progression.capabilities.recipes.find((r) => r.recipeId === recipeId);
  if (!cap) throw new Error(`${def.name} is not open to this agent.`);
  if (cap.failureReason === LIMIT_REACHED) {
    const name = index.items.get(out.itemId)?.name ?? out.itemId;
    const limit = index.items.get(out.itemId)?.maxQuantity;
    throw new Error(
      `${name} is carried ${limit === 1 ? "one at a time" : `${limit ?? "so many"} at most`}, and the game counts one worn as well as the bag's — it makes no more until one goes.`,
    );
  }
  if (cap.failureReason) throw new Error(`${def.name}: ${cap.failureReason}.`);

  const existing = (await load()).get(agentId);
  if (existing?.status === "running") {
    throw new Error(`Already crafting ${existing.name} — stop that first.`);
  }

  const job: CraftJob = {
    recipeId,
    name: def.name,
    outputItemId: out.itemId,
    outputName: index.items.get(out.itemId)?.name ?? out.itemId,
    outputPerBatch: Math.max(1, out.quantity),
    target,
    made: 0,
    startedAtMs: Date.now(),
    status: "running",
    reason: null,
    secondsPerBatch: Math.max(0.5, (def.workTicks ?? 1) / 2),
    order: null,
    stalls: 0,
    finishedAtMs: null,
    // The same recipe again is not told apart from its own craft: that one
    // waits the left craft out, as every job did before.
    replaces: replaces && replaces !== recipeId ? replaces : null,
    ...(forAgentId ? { forAgentId, forName: forName ?? null } : {}),
  };
  jobs.map.set(agentId, job);
  // Its loop before the write: a job marked running always has something
  // sending its orders, whether or not the disk took it this time.
  ensureLoop(agentId);
  await save();
  noteCraftQueue(
    agentId,
    "acted",
    target > MAX_BATCHES_PER_ORDER
      ? `Queued ${target.toLocaleString()} × ${def.name} — ${Math.ceil(target / MAX_BATCHES_PER_ORDER)} orders of up to ${MAX_BATCHES_PER_ORDER}.`
      : `Queued ${target.toLocaleString()} × ${def.name}.`,
  );
  void tick(agentId);
  return job;
}

export async function stopCraftJob(
  agentId: string,
  reason = "Stopped by hand.",
  /** False to let the queue carry on with the next — a skip. */
  { pause = true, halt = true }: { pause?: boolean; halt?: boolean } = {},
): Promise<CraftJob | null> {
  const job = (await load()).get(agentId);
  if (pause) await pauseQueue(agentId, reason);
  if (!job || job.status !== "running") return job ?? null;
  await finish(agentId, job, "stopped", reason);
  // Ending the job here stops the next order, not the one the game is
  // already working through — up to a hundred batches, minutes of crafting.
  // Wait out a look that may be sending an order this instant, then end the
  // craft in the game too — unless another craft is about to replace it,
  // which ends it just the same without the step aside.
  const until = Date.now() + 25_000;
  while (ticking.has(agentId) && Date.now() < until) await new Promise((r) => setTimeout(r, 250));
  if (halt) await haltCraft(agentId).catch(() => undefined);
  return job;
}

/**
 * Release was pressed: the job at work and everything waiting behind it are
 * dropped for good, and the log says what went. A job left running takes the
 * agent back for its next order — right after a restart or a lapsed lease, but
 * not once the operator has let the agent go: two agents released in the main
 * controller to be driven from Lite were taken back by theirs, each app ending
 * the other's session (2026-12-15). Only for the button: control lost or lapsed
 * any other way leaves the queue to carry on.
 *
 * The order the game already has is left to it: ending it takes a step, on
 * control that is being handed back. Resolves once no look is under way that
 * could still take the agent, so the release after it holds. How many crafts went.
 */
export async function dropCraftQueue(agentId: string): Promise<number> {
  const gone: string[] = [];
  const until = Date.now() + 25_000;
  for (;;) {
    // A look or a hand-over under way may yet start the next craft: gone round again until neither is.
    const quiet = !ticking.has(agentId) && !handingOver.has(agentId);
    const had = gone.length;
    const job = (await load()).get(agentId);
    if (job?.status === "running") {
      gone.push(`${job.name}, ${job.made.toLocaleString()} of ${job.target.toLocaleString()} made`);
      Object.assign(job, { status: "stopped", reason: "Released by hand.", order: null, finishedAtMs: Date.now() });
      jobs.map.delete(agentId);
      const t = loops.get(agentId);
      if (t) clearInterval(t);
      loops.delete(agentId);
      await save();
    }
    const q = await queueOf(agentId);
    if (q.items.length) {
      gone.push(...q.items.map((i) => `${i.batches.toLocaleString()} × ${i.name}`));
      await clearQueue(agentId);
    }
    if ((quiet && gone.length === had) || Date.now() > until) break;
    if (!quiet) await new Promise((r) => setTimeout(r, 250));
  }
  if (gone.length) noteCraftQueue(agentId, "stopped", `Released by hand, so its craft queue was dropped: ${gone.join("; ")}.`);
  return gone.length;
}

/**
 * End a craft the game is running. It has no cancel: an action ends only when
 * another replaces it. So the agent is sent to where it stands, and failing
 * that, one step aside — beside rather than above or below anyone, which
 * would shove them.
 */
async function haltCraft(agentId: string): Promise<void> {
  const crafting = async () => (await getContext(agentId)).agent.activeAction?.kind === "craft";
  const { agent } = await getContext(agentId);
  if (agent.activeAction?.kind !== "craft") return;
  // A live event's lock: no step is taken then, and the event's own runtime has the agent.
  if (agent.activeModule?.locksCommonActions) return;
  const here = agent.position;
  if (!(await controlState(agentId)).armed) await arm(agentId);

  const go = (x: number, y: number) =>
    submitAction(agentId, { kind: "move_to", destination: { spaceId: here.spaceId, x, y } }, { confirm: false, byHand: true });
  await go(here.x, here.y);
  await new Promise((r) => setTimeout(r, 2_500));
  if (!(await crafting())) return;

  const [{ world }, others] = await Promise.all([
    getStaticWorld(),
    getNearbyAgents(agentId)
      .then((r) => r.agents.filter((a) => a.isOnSameMap && a.id !== agentId).map((a) => a.position))
      .catch(() => [] as { x: number; y: number }[]),
  ]);
  const rows = world.terrain.get(here.spaceId) ?? [];
  const walkable = (x: number, y: number) => {
    if (!rows.length) return true;
    const c = rows[y]?.[x];
    return c !== undefined && c === c.toLowerCase();
  };
  const taken = (x: number, y: number) => others.some((o) => o.x === x && Math.abs(o.y - y) <= 1);
  const step = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ].find(([dx, dy]) => walkable(here.x + dx, here.y + dy) && !taken(here.x + dx, here.y + dy));
  if (step) await go(here.x + step[0], here.y + step[1]);
}

/** Pick up every job that was running when the server last stopped. */
export async function resumeCraftJobs(): Promise<void> {
  for (const [agentId, job] of await load()) {
    if (job.status === "running") ensureLoop(agentId);
  }
  for (const [agentId, q] of await loadQueues()) {
    if (q.items.length && (!q.paused || q.items[0].firstUp) && (await load()).get(agentId)?.status !== "running") void startNext(agentId);
  }
}

function ensureLoop(agentId: string): void {
  if (loops.has(agentId)) return;
  loops.set(
    agentId,
    setInterval(() => void tick(agentId), POLL_MS),
  );
}

async function finish(
  agentId: string,
  job: CraftJob,
  status: "done" | "stopped",
  reason: string | null,
): Promise<void> {
  job.status = status;
  job.reason = reason;
  job.order = null;
  job.finishedAtMs = Date.now();
  const t = loops.get(agentId);
  if (t) clearInterval(t);
  loops.delete(agentId);
  await save();
  noteCraftQueue(
    agentId,
    status === "done" ? "acted" : "stopped",
    status === "done"
      ? `Finished: ${job.made.toLocaleString()} × ${job.name} made.`
      : `Stopped at ${job.made.toLocaleString()} of ${job.target.toLocaleString()} × ${job.name}. ${reason ?? ""}`.trim(),
  );
}

async function tick(agentId: string): Promise<void> {
  if (ticking.has(agentId)) return;
  ticking.add(agentId);
  try {
    const job = (await load()).get(agentId);
    if (!job || job.status !== "running") {
      const t = loops.get(agentId);
      if (t) clearInterval(t);
      loops.delete(agentId);
      return;
    }

    const [context, inventory, progression] = await Promise.all([
      getContext(agentId),
      getInventory(agentId),
      getProgression(agentId),
    ]);
    // Under a live event's lock the game takes no craft: the job waits, its stall count untouched, and carries on
    // once the event is over. (Before 2026-12-01 its orders went on, counted as stalls, and ended the job.)
    if (context.agent.activeModule?.locksCommonActions) return;
    // So it does under the safety stop.
    if (heldAction(agentId, "craft")) return;
    const have = inventory.inventory[job.outputItemId] ?? 0;
    const action = context.agent.activeAction;
    // The craft a Skip left behind is neither this job's work nor a thing to
    // wait for: the job's first order replaces it.
    const leftOver = !!job.replaces && isCraftOf(action, job.replaces);
    if (job.replaces && !leftOver) {
      job.replaces = null;
      await save();
    }
    const crafting = action?.kind === "craft" && !leftOver;
    // The game names the craft the moment it takes the order, while the agent
    // is still walking to the bench — and the page counted batches that were
    // not being made. It is at work once it stands on the tile the craft is
    // headed for, or, with no tile named, once the game calls it active.
    const dest = action?.destination as { spaceId?: string; x?: number; y?: number } | null | undefined;
    const here = context.agent.position;
    const atBench =
      crafting &&
      (dest && typeof dest.x === "number"
        ? dest.spaceId === here.spaceId && dest.x === here.x && dest.y === here.y
        : action?.phase === "active");

    // Settle the order in flight: while it is still crafting, count what it
    // has made so far; once it is not, close it out.
    if (job.order) {
      const soFar = Math.max(0, Math.floor((have - job.order.before) / job.outputPerBatch));
      if (crafting) {
        // Nothing to send while it works. Every order asks for no more than
        // is left, so a job never overshoots its amount.
        const done = Math.min(soFar, job.order.batches);
        // A batch landed means it is at the bench, whatever the tile says.
        const walking = !atBench && done === 0;
        const now = Date.now();
        // The game's end of the batch at work, kept with the count it goes with. One already past is a read running
        // behind, and one further off than a batch is not a batch's end: neither is kept. Saved with what else
        // changes rather than by itself; the page reads it from memory.
        const ends = action?.endsAtMs;
        if (
          !walking &&
          action?.phase === "active" &&
          typeof ends === "number" &&
          ends > now - 250 &&
          ends < now + job.secondsPerBatch * 1000 + 2_000
        ) {
          job.order.batchEndsAtMs = ends;
          job.order.batchEndsDone = done;
        }
        if (!job.order.seenCrafting || job.order.done !== done || (job.order.walking ?? false) !== walking) {
          if (!walking && !job.order.craftingSinceMs) job.order.craftingSinceMs = now;
          if (done > 0 && job.order.done !== done) job.order.doneAtMs = now;
          job.order.seenCrafting = true;
          job.order.walking = walking;
          job.order.done = done;
          await save();
        }
        return;
      }
      // The game has not picked it up yet — unless the bag already holds all of it: a single quick craft can start
      // and finish between two looks, and waited out the whole grace before it was called done.
      if (!job.order.seenCrafting && soFar < job.order.batches && Date.now() - job.order.sentAtMs < START_GRACE_MS) {
        return;
      }
      const made = Math.min(soFar, job.order.batches);
      job.made += made;
      job.stalls = made > 0 ? 0 : job.stalls + 1;
      job.order = null;
      await save();
      if (made > 0) {
        noteCraftQueue(
          agentId,
          "acted",
          `${made} × ${job.name} done — ${job.made.toLocaleString()} of ${job.target.toLocaleString()}.`,
        );
      }
    }

    // Each of these ends the job of itself, and the queue moves on.
    const end = async (status: "done" | "stopped", reason: string | null) => {
      // Held through to the next craft, so no switch takes the gap.
      handingOver.add(agentId);
      await finish(agentId, job, status, reason);
      void handOver(agentId, () => startNext(agentId));
    };
    if (job.made >= job.target) {
      await end("done", null);
      return;
    }
    if (job.stalls >= STALL_LIMIT) {
      await end("stopped", `${STALL_LIMIT} orders in a row made nothing.`);
      return;
    }

    const cap = progression.capabilities.recipes.find((r) => r.recipeId === job.recipeId);
    if (!cap || cap.craftableBatches < 1) {
      await end("stopped", "Out of materials.");
      return;
    }
    if (cap.failureReason) {
      await end("stopped", `The game says: ${cap.failureReason}.`);
      return;
    }

    // Busy with something else — a heal, a walk sent by hand. Wait for it
    // rather than cut it off; the next look is five seconds away. The one
    // exception is the game's own continuing work loop, which never ends by
    // itself and which a craft order simply replaces. Nor is the craft a Skip
    // left behind.
    if (action && action.kind !== "engage" && !leftOver) return;

    const control = await controlState(agentId);
    if (!control.armed) await arm(agentId);
    if (job.status !== "running") return; // Stopped while this look was reading.

    // Its bench in another district — the Construction Yard, from out in
    // Central — is reached by district travel, not the game's walk. The look
    // after it lands sends the order.
    if (onTheWay(agentId)) return;
    const away = await toBench(agentId, job.recipeId, { rule: "queue" });
    if (away) {
      noteCraftQueue(agentId, "acted", `Off to ${away} by district travel for ${job.name}.`);
      return;
    }
    if (job.status !== "running") return; // Stopped, or dropped by a release, meanwhile.

    const batches = Math.min(MAX_BATCHES_PER_ORDER, job.target - job.made, cap.craftableBatches);
    job.order = { sentAtMs: Date.now(), batches, before: have, seenCrafting: false };
    await save();
    try {
      const outcome = await submitAction(
        agentId,
        { kind: "craft", recipeId: job.recipeId, batches },
        { confirm: false },
      );
      if (outcome.status === "failed") {
        job.order = null;
        await end("stopped", outcome.detail);
      }
    } catch (err) {
      job.order = null;
      // Held in the moment between the look and the order, or let go by the game: it waits like any.
      if (heldAction(agentId, "craft") || leaseLapsed(agentId)) {
        await save();
        return;
      }
      await end("stopped", err instanceof Error ? err.message : "Could not send the order.");
    }
  } catch (err) {
    // A read failed — the observer has its moments. Look again next time.
    if (err instanceof McityError && err.status === 404) void bringBack(agentId);
  } finally {
    ticking.delete(agentId);
  }
}

/** When each agent out of the world was last asked for, for its craft queue. */
const askedFor = shared("craft-queue-asked-for", () => new Map<string, number>());
const ASK_EVERY_MS = 60_000;

/**
 * An agent with a craft job at work, out of the world: only taking control brings it back, and nothing else may be
 * asking. The game left every agent so on 2026-12-15, and a queue with no switch on beside it would have waited for
 * a Wake by hand. Once a minute, for as long as the job runs.
 */
async function bringBack(agentId: string): Promise<void> {
  if (inControl(agentId) || leaseLapsed(agentId)) return;
  if (Date.now() - (askedFor.get(agentId) ?? 0) < ASK_EVERY_MS) return;
  askedFor.set(agentId, Date.now());
  // Released by hand while the claim was on its way, its queue went with it, and the agent is wanted for nothing here.
  const wanted = async () => craftQueueActive(agentId) || Object.values(await getAutomation(agentId)).some((r) => r.enabled);
  try {
    await arm(agentId);
    if (!(await wanted())) await release(agentId, "let go while control was being taken");
  } catch (err) {
    if ((await worthWaiting(agentId, err)) && (await wanted())) noteWaiting(agentId, err instanceof Error ? err.message : "refused");
  }
}

/* ---------- What waits behind the job at work ---------- */

/** One craft waiting its turn. */
export interface QueuedCraft {
  id: string;
  recipeId: string;
  /** The recipe's name, and what it makes. */
  name: string;
  outputItemId: string;
  outputName: string;
  outputPerBatch: number;
  batches: number;
  secondsPerBatch: number;
  addedAtMs: number;
  /** Made for another of ours (craftFirst): who it goes to once made. */
  forAgentId?: string | null;
  forName?: string | null;
  /**
   * Put in front by craftFirst — a tool, and the job it set aside — and so started even while the queue is paused:
   * that job was at work, and a pause holds only what waited behind it.
   */
  firstUp?: boolean;
}

export interface CraftQueue {
  items: QueuedCraft[];
  /** Stopped by hand or by a plan: nothing more starts until it is resumed. */
  paused: boolean;
  pausedWhy: string | null;
}

/** As the page draws it: each waiting craft with its picture. */
export interface CraftQueueView extends CraftQueue {
  items: (QueuedCraft & { icon: ItemIcon | null; xpPerBatch: number })[];
  /** Seconds for everything waiting, at a batch's own pace. */
  secondsLeft: number;
  /** Experience for everything waiting. */
  xpLeft: number;
  /** The picture of what the job at work is making, and its experience a batch. */
  jobIcon: ItemIcon | null;
  jobXpPerBatch: number;
}

const NEXT_FILE = dataPath("craft-queue-next.json");
const queues = shared("craft-queue-next", () => ({ loaded: false, map: new Map<string, CraftQueue>() }));
const QUEUE_MAX = 30;

async function loadQueues(): Promise<Map<string, CraftQueue>> {
  if (queues.loaded) return queues.map;
  try {
    const raw = JSON.parse(await readFile(NEXT_FILE, "utf8")) as Record<string, CraftQueue>;
    for (const [id, q] of Object.entries(raw)) queues.map.set(id, { items: q.items ?? [], paused: !!q.paused, pausedWhy: q.pausedWhy ?? null });
  } catch {
    // Nothing queued yet.
  }
  queues.loaded = true;
  return queues.map;
}

async function saveQueues(): Promise<void> {
  await writeAtomic(NEXT_FILE, JSON.stringify(Object.fromEntries(queues.map), null, 2));
}

async function queueOf(agentId: string): Promise<CraftQueue> {
  const map = await loadQueues();
  let q = map.get(agentId);
  if (!q) map.set(agentId, (q = { items: [], paused: false, pausedWhy: null }));
  return q;
}

async function craftQueueFor(agentId: string): Promise<CraftQueue> {
  const q = await queueOf(agentId);
  return { items: [...q.items], paused: q.paused, pausedWhy: q.pausedWhy };
}

export async function craftQueueView(agentId: string): Promise<CraftQueueView> {
  const [q, { content, index }, job] = await Promise.all([craftQueueFor(agentId), getStaticWorld(), craftJobFor(agentId)]);
  const icons = itemIcons(content.items);
  // From the recipe rather than kept on each item, so crafts queued before
  // this was counted have it too.
  const xpOf = (recipeId: string) => index.recipes.get(recipeId)?.xp ?? 0;
  return {
    ...q,
    jobIcon: job ? (icons.get(job.outputItemId) ?? null) : null,
    jobXpPerBatch: job ? xpOf(job.recipeId) : 0,
    items: q.items.map((i) => ({ ...i, icon: icons.get(i.outputItemId) ?? null, xpPerBatch: xpOf(i.recipeId) })),
    secondsLeft: q.items.reduce((n, i) => n + i.batches * i.secondsPerBatch, 0),
    xpLeft: q.items.reduce((n, i) => n + i.batches * xpOf(i.recipeId), 0),
  };
}

/** Stopped by hand or by a plan: what waits does not start until resumed. */
async function pauseQueue(agentId: string, why: string): Promise<void> {
  const q = await queueOf(agentId);
  if (!q.items.length) return;
  q.paused = true;
  q.pausedWhy = why;
  await saveQueues();
}

/**
 * A craft for the queue, checked as far as it can be now: the recipe exists
 * and the agent has the level. Materials are not — an earlier job in the
 * queue may well be making them.
 */
export async function enqueueCraft(agentId: string, recipeId: string, batches: number): Promise<QueuedCraft> {
  const amount = Math.floor(batches);
  if (!Number.isFinite(amount) || amount < 1) throw new Error("Ask for at least one batch.");
  const [{ index }, progression] = await Promise.all([getStaticWorld(), getProgression(agentId)]);
  const def = index.recipes.get(recipeId);
  if (!def) throw new Error("No such recipe.");
  const level = progression.skills[def.skill]?.level ?? 0;
  if (level < def.requiredLevel) throw new Error(`${def.name} needs ${def.skill.replace(/_/g, " ")} ${def.requiredLevel} — this agent is ${level}.`);
  const out = def.outputs[0];
  if (!out) throw new Error(`${def.name} makes nothing the bag can count.`);
  const q = await queueOf(agentId);
  if (q.items.length >= QUEUE_MAX) throw new Error(`The queue holds ${QUEUE_MAX} at most.`);
  const item: QueuedCraft = {
    id: `cq_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    recipeId,
    name: def.name,
    outputItemId: out.itemId,
    outputName: index.items.get(out.itemId)?.name ?? out.itemId,
    outputPerBatch: Math.max(1, out.quantity),
    batches: amount,
    secondsPerBatch: Math.max(0.5, (def.workTicks ?? 1) / 2),
    addedAtMs: Date.now(),
  };
  q.items.push(item);
  await saveQueues();
  noteCraftQueue(agentId, "note", `Added to the queue: ${amount.toLocaleString()} × ${def.name} (${q.items.length} waiting).`);
  return item;
}

/**
 * Craft now, or after what is already at work: with a job running, this
 * goes to the back of the queue; with none, it starts.
 */
export async function craftOrQueue(agentId: string, recipeId: string, batches: number): Promise<{ job: CraftJob | null; queued: QueuedCraft | null }> {
  if (craftQueueActive(agentId) || (await load()).get(agentId)?.status === "running") {
    return { job: null, queued: await enqueueCraft(agentId, recipeId, batches) };
  }
  return { job: await startCraftJob(agentId, recipeId, batches), queued: null };
}

const later = shared("craft-queue-later", () => new Set<string>());
/**
 * Under the safety stop, or with no world read yet, nothing starts: true, and the queue is looked at again in half a
 * minute. Tried anyway, every craft waiting was set aside as one the game would not take.
 */
async function startsLater(agentId: string): Promise<boolean> {
  if (!heldAction(agentId, "craft") && (await getStaticWorld().catch(() => null))) return false;
  if (!later.has(agentId)) {
    later.add(agentId);
    setTimeout(() => {
      later.delete(agentId);
      void startNext(agentId);
    }, 30_000).unref?.();
  }
  return true;
}

/**
 * Start the next craft in the queue: the first that the game will take now.
 * Any it will not — out of materials, a level since lost — is set aside with
 * a line in the log saying why, and the one after is tried.
 */
async function startNext(agentId: string, { replaces }: { replaces?: string } = {}): Promise<void> {
  const q = await queueOf(agentId);
  while (q.items.length) {
    // Paused, only what craftFirst put in front still starts: it was at work when the pause came.
    if (q.paused && !q.items[0].firstUp) return;
    if (await startsLater(agentId)) return;
    if ((await load()).get(agentId)?.status === "running") return;
    const item = q.items.shift()!;
    await saveQueues();
    try {
      await startCraftJob(agentId, item.recipeId, item.batches, { replaces, forAgentId: item.forAgentId, forName: item.forName });
      noteCraftQueue(agentId, "acted", `Next in the queue: ${item.batches.toLocaleString()} × ${item.name}${q.items.length ? ` — ${q.items.length} more after it` : ""}.`);
      return;
    } catch (err) {
      // What the read for it found may be the reason: then it waits, first in line as it was.
      if (heldAction(agentId, "craft")) {
        q.items.unshift(item);
        await saveQueues();
        await startsLater(agentId);
        return;
      }
      noteCraftQueue(agentId, "stopped", `Set aside from the queue — ${item.batches.toLocaleString()} × ${item.name}: ${err instanceof Error ? err.message : "the game would not take it"}`);
    }
  }
}

export async function removeQueued(agentId: string, id: string): Promise<void> {
  const q = await queueOf(agentId);
  const i = q.items.findIndex((x) => x.id === id);
  if (i < 0) throw new Error("That is no longer in the queue.");
  q.items.splice(i, 1);
  if (!q.items.length) Object.assign(q, { paused: false, pausedWhy: null });
  await saveQueues();
}

/** One place up or down. */
export async function moveQueued(agentId: string, id: string, by: -1 | 1): Promise<void> {
  const q = await queueOf(agentId);
  const i = q.items.findIndex((x) => x.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= q.items.length) return;
  [q.items[i], q.items[j]] = [q.items[j], q.items[i]];
  await saveQueues();
}

export async function clearQueue(agentId: string): Promise<void> {
  const q = await queueOf(agentId);
  q.items = [];
  Object.assign(q, { paused: false, pausedWhy: null });
  await saveQueues();
}

/** Carry on after a pause: the next starts at once when nothing is at work. */
export async function resumeQueue(agentId: string): Promise<void> {
  const q = await queueOf(agentId);
  Object.assign(q, { paused: false, pausedWhy: null });
  await saveQueues();
  await startNext(agentId);
}

/** Leave the job at work where it stands and go on to the next in the queue. */
export async function skipCraftJob(agentId: string): Promise<void> {
  const q = await queueOf(agentId);
  Object.assign(q, { paused: false, pausedWhy: null });
  await saveQueues();
  const left = (await load()).get(agentId);
  const replaces = left?.status === "running" ? left.recipeId : undefined;
  // Straight from one craft to the next: the next job's first order replaces
  // the craft at work in the game, rather than waiting the order out. Only
  // when nothing could start is the old one halted.
  await handOver(agentId, async () => {
    await stopCraftJob(agentId, "Skipped — on to the next in the queue.", { pause: false, halt: false });
    await startNext(agentId, { replaces });
    if ((await load()).get(agentId)?.status !== "running") await haltCraft(agentId).catch(() => undefined);
  });
}

/* ---------- A craft before everything else ---------- */

const queuedId = () => `cq_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * A craft put before everything else: a kept tool another of ours is waiting on (Keep tool's helpers, automation.ts).
 * A helper by the benches may have a long queue, and a tool for an agent deep in a hacker house should go in front
 * of it without losing anything queued.
 *
 * The job at work is set aside where it stands, with what its order in flight has made already counted from the bag,
 * and what it has left goes in straight behind this one: the job carries on as soon as this is made. This one's first
 * order replaces the craft at work in the game, as a Skip's does, so no order of up to a hundred batches is waited
 * out first. With no job at work, this goes first in line and starts. What was done, in words, for the log.
 */
export async function craftFirst(
  agentId: string,
  recipeId: string,
  batches: number,
  { forAgentId = null, forName = null }: { forAgentId?: string | null; forName?: string | null } = {},
): Promise<string> {
  const { index } = await getStaticWorld();
  const def = index.recipes.get(recipeId);
  if (!def) throw new Error("No such recipe.");
  const out = def.outputs[0];
  if (!out) throw new Error(`${def.name} makes nothing the bag can count.`);
  const outputName = index.items.get(out.itemId)?.name ?? out.itemId;
  const item: QueuedCraft = {
    id: queuedId(),
    recipeId,
    name: def.name,
    outputItemId: out.itemId,
    outputName,
    outputPerBatch: Math.max(1, out.quantity),
    batches: Math.max(1, Math.floor(batches)),
    secondsPerBatch: Math.max(0.5, (def.workTicks ?? 1) / 2),
    addedAtMs: Date.now(),
    forAgentId,
    forName,
    firstUp: true,
  };
  const what = `${item.batches > 1 ? `${item.batches} × ` : ""}${outputName}${forName ? ` for ${forName}` : ""}`;

  // A look under way is waited out and the next held off while the job is set aside: neither may send an order meanwhile.
  const until = Date.now() + 25_000;
  while (ticking.has(agentId) && Date.now() < until) await new Promise((r) => setTimeout(r, 250));
  ticking.add(agentId);
  let replaces: string | undefined;
  let said: string;
  try {
    const job = (await load()).get(agentId);
    const q = await queueOf(agentId);
    if (job?.status !== "running") {
      q.items.unshift(item);
      await saveQueues();
      said = `${what} — first in the queue.`;
    } else {
      // What the order in flight has made so far is the job's: counted now, as the order ends here.
      let made = job.made;
      if (job.order) {
        const have = (await getInventory(agentId)).inventory[job.outputItemId] ?? 0;
        made += Math.min(job.order.batches, Math.max(0, Math.floor((have - job.order.before) / job.outputPerBatch)));
      }
      job.made = Math.min(job.target, made);
      const left = job.target - job.made;
      const rest: QueuedCraft[] =
        left > 0
          ? [
              {
                id: queuedId(),
                recipeId: job.recipeId,
                name: job.name,
                outputItemId: job.outputItemId,
                outputName: job.outputName,
                outputPerBatch: job.outputPerBatch,
                batches: left,
                secondsPerBatch: job.secondsPerBatch,
                addedAtMs: Date.now(),
                forAgentId: job.forAgentId ?? null,
                forName: job.forName ?? null,
                firstUp: true,
              },
            ]
          : [];
      q.items.unshift(item, ...rest);
      await saveQueues();
      replaces = job.recipeId;
      // Held through to the next craft, so no switch takes the gap.
      handingOver.add(agentId);
      await finish(
        agentId,
        job,
        "stopped",
        `Set aside for ${what}${left > 0 ? `; the other ${left.toLocaleString()} go on right after it` : ""}.`,
      );
      said = `${what} — put before ${job.name}${left > 0 ? `, whose other ${left.toLocaleString()} go on right after it` : ""}.`;
    }
  } finally {
    ticking.delete(agentId);
  }
  void handOver(agentId, () => startNext(agentId, { replaces })).catch(() => undefined);
  return said;
}

/**
 * Where a craft for another of ours stands: "making" while it is the job at work, "waiting" in the queue (or in the
 * moment between two jobs, which tells nothing yet), "made" for a minute after its job finished, and null once it is
 * none of these — set aside, stopped, or never there.
 */
export async function craftFor(agentId: string, forAgentId: string, recipeId: string): Promise<"making" | "waiting" | "made" | null> {
  const job = (await load()).get(agentId);
  const ours = job?.recipeId === recipeId && job.forAgentId === forAgentId;
  if (ours && job.status === "running") return "making";
  if (ours && job.status === "done" && Date.now() - (job.finishedAtMs ?? 0) < 60_000) return "made";
  if (handingOver.has(agentId)) return "waiting";
  const q = await queueOf(agentId);
  return q.items.some((i) => i.recipeId === recipeId && i.forAgentId === forAgentId) ? "waiting" : null;
}
