import "server-only";

import { readFile } from "node:fs/promises";

import { resolveAgentName } from "./agent-names";
import { getAreas, getContext, getNavigationOptions, getStaticWorld, lookAtPlace } from "./client";
import { HELD_TEXT, lockedByEvent } from "./event-lock";
import { arm, controllableAgentIds, controlState, leaseLapsed, setAutomated, submitAction, WAITING_TEXT } from "./control";
import {
  getAutomation,
  notePlan,
  pauseEverything,
  PLAN_SAFE,
  rememberPaused,
  setAutomation,
  STAY_PUT,
  type AutomationConfig,
} from "./automation";
import { stopCraftJob } from "./craft-queue";
import { cueHoldOf, dropHoldsOf } from "./cue-holds";
import { cleanCues, type Cue } from "./cues";
import { facingProblem, isFacing, routeIn, type Facing } from "./facing";
import { holdLive, isLive, liveAgent, liveSpaceView, wantLive } from "./livefeed";
import { claimAgent, ownerOf, releaseAgent } from "./ownership";
import { noteStep, placeStep, turnPending, type RunAgent } from "./placement-step";
import { gridOf, reachableFrom, slotProblem, waypoints, type Cell, type Grid } from "./routing";
import { heldAction } from "./safety-stop";
import { shared } from "./shared";
import { goAnywhere } from "./travel";
import { writeAtomic } from "./write-atomic";
import { dataPath } from "./data-dir";

/**
 * Placements: a named layout — a space, and an exact tile for each agent —
 * and the run that puts the agents on those tiles and keeps them there.
 *
 * A run takes its agents from their switches (paused, the way All Off does,
 * and given back on release), gets each into the space — district travel, or
 * the district a building's door is in and then in by that door
 * (enter_building), since a tile inside can only be asked for once the agent
 * is in — then routes it to
 * its tile with our own pathing, around everyone standing there, as a few
 * waypoints. It watches every tick through the live feed: a waypoint reached
 * sends the next, a shove off the tile or a walk gone nowhere is routed
 * again, and an agent on its tile is held there until the run is released.
 * Once everyone is on their tiles it lets the feed go and looks every few
 * seconds instead — a run can last all night.
 *
 * A tile can carry a way to face. The city's map turns an agent toward its
 * last step, so the agent is walked to the tile behind its own and steps in;
 * found facing some other way, it steps out and in again (placement-step.ts).
 *
 * A placement can also carry cues (cues.ts): what its agents do from their
 * tiles, and what sets each off. The stage runs those (stage.ts); while a cue
 * has an agent walking, the run here leaves it be, and has it again — walked
 * back to its tile — when the cue ends.
 */

export interface Slot {
  agentId: string;
  x: number;
  y: number;
  /**
   * The way it faces on its tile, as the city's map shows it: it takes its
   * last step onto the tile that way (facing.ts). None: any way will do.
   */
  facing?: Facing;
}

export interface Placement {
  id: string;
  name: string;
  spaceId: string;
  slots: Slot[];
  /** What its agents do from their tiles; none on a placement that only holds them. */
  cues?: Cue[];
  /**
   * One agent's own, made on its Map tab — "hold it here", "walk this route"
   * — rather than a layout of several. Kept with the rest, listed apart.
   */
  solo?: boolean;
  updatedAtMs: number;
}

/** The id of an agent's own placement, the one its Map tab makes and changes. */
export const soloIdOf = (agentId: string) => `solo-${agentId}`;

/** What an agent's own placement is called, wherever it is named: "Held by the Map". */
const SOLO_NAME = "the Map";

const FILE = dataPath("placements.json");
const store = shared("placements", () => ({ cache: null as Record<string, Placement> | null }));

async function readAll(): Promise<Record<string, Placement>> {
  if (store.cache) return store.cache;
  try {
    store.cache = JSON.parse(await readFile(FILE, "utf8")) as Record<string, Placement>;
  } catch {
    // None saved yet.
    store.cache = {};
  }
  return store.cache;
}

async function writeAll(next: Record<string, Placement>): Promise<void> {
  store.cache = next;
  await writeAtomic(FILE, JSON.stringify(next, null, 2));
}

export async function listPlacements(): Promise<Placement[]> {
  return Object.values(await readAll()).sort((a, b) => a.name.localeCompare(b.name));
}

export async function getPlacement(id: string): Promise<Placement | null> {
  return (await readAll())[id] ?? null;
}

/** A space's ground and every tile reachable on foot from its way in. */
async function groundOf(spaceId: string): Promise<{ grid: Grid; reachable: Set<string> } | null> {
  const { world } = await getStaticWorld();
  const rows = world.terrain.get(spaceId);
  const space = world.spaces.get(spaceId);
  if (!rows?.length || !space) return null;
  const grid = gridOf(rows);
  return { grid, reachable: reachableFrom(grid, { x: space.entry.x, y: space.entry.y }) };
}

/** Check a layout tile by tile; the first problem found is thrown, in words. */
export async function savePlacement(input: {
  id?: string;
  name: string;
  spaceId: string;
  slots: Slot[];
  /** As the page sent them: checked here. */
  cues?: unknown;
}): Promise<Placement> {
  const name = input.name.trim().slice(0, 60);
  if (!name) throw new Error("Give the placement a name.");
  const ground = await groundOf(input.spaceId);
  if (!ground) throw new Error("That space has no map to place agents on.");
  const slots: Slot[] = [];
  for (const s of input.slots) {
    if (slots.some((o) => o.agentId === s.agentId)) throw new Error("An agent can only have one tile in a placement.");
    const problem = slotProblem(ground.grid, s, slots, ground.reachable);
    if (problem) throw new Error(`${s.x},${s.y}: ${problem}`);
    slots.push({ agentId: s.agentId, x: Math.round(s.x), y: Math.round(s.y), ...(isFacing(s.facing) ? { facing: s.facing } : {}) });
  }
  // The ways they face, once every tile is known: one agent steps in through another's tile, or cannot.
  if (slots.some((s) => s.facing)) {
    const names = new Map(
      await Promise.all(slots.map(async (s) => [s.agentId, (await resolveAgentName(s.agentId).catch(() => ({ name: s.agentId }))).name] as const)),
    );
    const nameOf = (id: string) => names.get(id) ?? id;
    for (const s of slots) {
      const problem = facingProblem(ground.grid, s, slots, ground.reachable, nameOf);
      if (problem) throw new Error(`${nameOf(s.agentId)}: ${problem}`);
    }
  }
  const id =
    input.id ??
    `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "placement"}-${Date.now().toString(36)}`;
  if (runs.has(id)) throw new Error("Release the placement before changing it.");
  // A cue's tile being on its path is checked when it is set going: paths come from the live feed.
  const cues = cleanCues(input.cues, slots.map((s) => s.agentId));
  const placement: Placement = { id, name, spaceId: input.spaceId, slots, ...(cues.length ? { cues } : {}), updatedAtMs: Date.now() };
  await writeAll({ ...(await readAll()), [id]: placement });
  return placement;
}

/**
 * An agent's own placement, as its Map tab asks for it: one tile, and a cue
 * or none. Saved over whatever it had; while it runs, the run goes on with the
 * new tile — the agent is walked there, into another space if need be — so
 * its switches are not handed back and taken again on every change.
 */
export async function saveSolo(input: { agentId: string; spaceId: string; slot: Cell; cue?: unknown }): Promise<Placement> {
  const ground = await groundOf(input.spaceId);
  if (!ground) throw new Error("That space has no map to place agents on.");
  const slot = { x: Math.round(input.slot.x), y: Math.round(input.slot.y) };
  const problem = slotProblem(ground.grid, slot, [], ground.reachable);
  if (problem) throw new Error(`${slot.x},${slot.y}: ${problem}`);
  const id = soloIdOf(input.agentId);
  const cues = cleanCues(input.cue ? [input.cue] : [], [input.agentId]);
  const placement: Placement = {
    id,
    name: SOLO_NAME,
    spaceId: input.spaceId,
    slots: [{ agentId: input.agentId, ...slot }],
    ...(cues.length ? { cues } : {}),
    solo: true,
    updatedAtMs: Date.now(),
  };
  await writeAll({ ...(await readAll()), [id]: placement });
  if (runs.has(id)) moveSlot(id, input.agentId, slot, input.spaceId);
  return placement;
}

/**
 * A running placement's tile for one agent, moved — for this run only; the
 * saved layout is not changed. The run walks it to the new tile, travelling
 * first when the tile is in another space, and holds it there.
 */
export function moveSlot(placementId: string, agentId: string, cell: Cell, spaceId?: string): boolean {
  const run = runs.get(placementId);
  const a = run?.agents.find((x) => x.agentId === agentId);
  if (!run || !a || a.state === "failed" || a.state === "left") return false;
  if (spaceId && spaceId !== run.spaceId) {
    // Only an agent's own placement holds one agent, so its space can go with its tile.
    if (run.agents.length > 1) return false;
    run.spaceId = spaceId;
    a.state = "travelling";
    a.startedAtMs = Date.now();
    a.sentAtMs = 0;
  } else {
    // Routed afresh at the next look — which replaces any walk still under way, a cue's last
    // order among them. While a cue still has it, the look leaves it be.
    a.state = "walking";
    a.sentAtMs = 0;
  }
  a.slot = { x: cell.x, y: cell.y };
  a.path = [];
  a.waypoint = 0;
  a.reroutes = 0;
  a.turns = 0;
  a.note = null;
  // Look now, not at a settled run's next look a quarter of a minute away.
  run.settledSinceMs = null;
  run.lookedAtMs = 0;
  void step(run);
  return true;
}

/**
 * Change a saved placement's cues and nothing else. Allowed while it runs —
 * no tile moves, and a cue already under way keeps the terms it began on.
 */
export async function saveCues(id: string, input: unknown): Promise<Placement> {
  const all = await readAll();
  const was = all[id];
  if (!was) throw new Error("No such placement.");
  const cues = cleanCues(input, was.slots.map((s) => s.agentId));
  const placement: Placement = { id: was.id, name: was.name, spaceId: was.spaceId, slots: was.slots, ...(cues.length ? { cues } : {}), updatedAtMs: Date.now() };
  await writeAll({ ...all, [id]: placement });
  return placement;
}

/**
 * A placement from where ours stand now in one space: each on the tile it is
 * on, saved as a new layout. A tile the rules would refuse — another agent's,
 * or right above or below one — is left out and said, rather than refusing
 * the lot; the rest are kept.
 */
export async function placementAsTheyStand(
  spaceId: string,
): Promise<{ placement: Placement; left: { agentId: string; reason: string }[] }> {
  const { world } = await getStaticWorld();
  const ground = await groundOf(spaceId);
  if (!ground) throw new Error("That space has no map to place agents on.");
  const ids = await controllableAgentIds();
  const slots: Slot[] = [];
  const left: { agentId: string; reason: string }[] = [];
  for (const agentId of ids) {
    const at = liveAgent(agentId);
    if (!at || at.spaceId !== spaceId) continue;
    const cell = { x: Math.round(at.x), y: Math.round(at.y) };
    const problem = slotProblem(ground.grid, cell, slots, ground.reachable);
    if (problem) left.push({ agentId, reason: problem });
    else slots.push({ agentId, ...cell });
  }
  if (!slots.length) {
    throw new Error(left.length ? `No tile there can be kept — ${left[0].reason}` : "None of ours stands there now.");
  }
  const when = new Date().toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const placement = await savePlacement({
    name: `${world.spaces.get(spaceId)?.name ?? spaceId} as they stood, ${when}`,
    spaceId,
    slots,
  });
  return { placement, left };
}

export async function deletePlacement(id: string): Promise<void> {
  if (runs.has(id)) throw new Error("Release the placement before deleting it.");
  const all = { ...(await readAll()) };
  delete all[id];
  await writeAll(all);
}

/* ---------- Running one ---------- */

// An agent's row in a run, and what one look at it does once it is in the space: placement-step.ts.
export type { RunAgent, RunState } from "./placement-step";

export interface PlacementRun {
  id: string;
  name: string;
  spaceId: string;
  startedAtMs: number;
  agents: RunAgent[];
  /**
   * Its loop knows to leave an agent on a cue alone. False for a run begun by
   * code from before cues, still going on a server not restarted since: a cue
   * started under it would be walked straight back to its tile.
   */
  cueAware: boolean;
  /**
   * Why nobody in it is being moved just now, when something holds it: a
   * look still waiting on the city's answer, or the last look failing. Null
   * when its looks go as they should.
   */
  held: string | null;
}

interface LiveRun extends Omit<PlacementRun, "held"> {
  timer: ReturnType<typeof setInterval>;
  /** The live feed, held while anyone is on the move. */
  hold: (() => void) | null;
  /** Since when nobody has been on the move. */
  settledSinceMs: number | null;
  lookedAtMs: number;
  busy: boolean;
  /** When the look under way began (absent on a run from before 2026-11-22). */
  lookingSinceMs?: number | null;
  /** What made the last look fail, until one goes through. */
  trouble?: string | null;
}

/** A look this long under way is said to be holding the run up. */
const HELD_AFTER_MS = 5_000;

function heldOf(r: LiveRun, now: number): string | null {
  if (r.busy && r.lookingSinceMs && now - r.lookingSinceMs >= HELD_AFTER_MS) {
    const since = new Date(r.lookingSinceMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
    return `Held up since ${since}: waiting on the city's answer before it moves anyone.`;
  }
  return r.trouble ?? null;
}

const runs = shared("placement-runs", () => new Map<string, LiveRun>());

/** Look again this often — a game tick. */
const STEP_MS = 500;
/** Nobody on the move for this long: let the feed go and look less often. */
const SETTLE_MS = 5_000;
/** How often a settled run looks for anyone shoved off a tile. */
const SETTLED_LOOK_MS = 15_000;
/** Asking to travel again, if the last request has not got it there. */
const TRAVEL_AGAIN_MS = 15_000;
/** Give up on reaching the space after this long. */
const TRAVEL_LIMIT_MS = 6 * 60_000;

export function placementRuns(): PlacementRun[] {
  const now = Date.now();
  return [...runs.values()].map((r) => ({
    id: r.id,
    name: r.name,
    spaceId: r.spaceId,
    startedAtMs: r.startedAtMs,
    agents: r.agents,
    cueAware: r.cueAware === true,
    held: heldOf(r, now),
  }));
}

export async function startPlacement(id: string): Promise<PlacementRun> {
  const placement = await getPlacement(id);
  if (!placement) throw new Error("No such placement.");
  if (runs.has(id)) throw new Error("It is already running.");
  const mine = new Set(await controllableAgentIds());
  const now = Date.now();
  const agents: RunAgent[] = [];

  for (const s of placement.slots) {
    const name = (await resolveAgentName(s.agentId).catch(() => ({ name: s.agentId }))).name;
    const a: RunAgent = {
      agentId: s.agentId,
      name,
      slot: { x: s.x, y: s.y },
      facing: s.facing ?? null,
      faced: null,
      seen: null,
      turns: 0,
      state: "travelling",
      note: null,
      path: [],
      waypoint: 0,
      sentAtMs: 0,
      startedAtMs: now,
      reroutes: 0,
      switches: [],
    };
    agents.push(a);
    if (!mine.has(s.agentId)) {
      a.state = "failed";
      a.note = "This server holds no key for it.";
      continue;
    }
    await takeInto(id, placement.name, a);
  }

  const run: LiveRun = {
    id,
    name: placement.name,
    spaceId: placement.spaceId,
    startedAtMs: now,
    agents,
    cueAware: true,
    hold: holdLive(),
    settledSinceMs: null,
    lookedAtMs: 0,
    busy: false,
    timer: setInterval(() => void step(run), STEP_MS),
  };
  run.timer.unref?.();
  runs.set(id, run);
  void step(run);
  return placementRuns().find((r) => r.id === id)!;
}

/**
 * One agent taken for a placement's run: from any other plan holding it —
 * which sees it gone at its next look — with the switches it had before that
 * one, which are the real ones; what is on now is what that plan turned off.
 * When it cannot be had, its row is marked failed and it is given back.
 * Whether it was had.
 */
async function takeInto(id: string, name: string, a: RunAgent): Promise<boolean> {
  try {
    const prior = ownerOf(a.agentId);
    const config = await getAutomation(a.agentId);
    const on = (Object.keys(config) as (keyof AutomationConfig)[]).filter((r) => config[r].enabled);
    a.switches = prior?.switches ?? on;
    claimAgent(a.agentId, { kind: "placement", id, name, switches: a.switches });
    // Switches off, so no pass restarts work over the walk — through All
    // Off, so All On on the agent puts the same ones back. A running craft
    // queue stops, and control is kept for as long as the run lasts.
    if (on.length) await pauseEverything(a.agentId, { keep: PLAN_SAFE });
    await stopCraftJob(a.agentId, `Stopped for the placement “${name}”.`).catch(() => null);
    if (!(await controlState(a.agentId)).armed) await arm(a.agentId);
    setAutomated(a.agentId, true);
    return true;
  } catch (err) {
    a.state = "failed";
    a.note = err instanceof Error ? err.message : "Could not take it over.";
    if (releaseAgent(a.agentId, id)) await giveBack(a.agentId, a.switches);
    return false;
  }
}

/**
 * An agent taken into a running placement again: after it was taken out —
 * the Take back button, a switch turned on, a move by hand, another plan —
 * or after its way to its tile failed. The run goes on without it until
 * then, and a cue pressed later found the run going and took the agent for
 * granted: every cue pressed for it stopped at once, "Its placement let it
 * go". Taken as a fresh start takes it, to its tile as saved now. Nothing to
 * do when the run still holds it, or is not running; throws when it cannot be
 * had.
 */
export async function retake(id: string, agentId: string): Promise<void> {
  const run = runs.get(id);
  const a = run?.agents.find((x) => x.agentId === agentId);
  if (!run || !a) return;
  const held = ownerOf(agentId)?.id === id;
  if (held && a.state !== "failed" && a.state !== "left") return;
  const placement = await getPlacement(id);
  const s = placement?.slots.find((x) => x.agentId === agentId);
  if (!placement || !s) throw new Error(`${a.name} has no tile in “${run.name}” any more.`);
  if (!(await controllableAgentIds()).includes(agentId)) throw new Error(`This server holds no key for ${a.name}.`);
  a.slot = { x: s.x, y: s.y };
  a.facing = s.facing ?? null;
  a.faced = null;
  a.seen = null;
  a.turns = 0;
  // Only an agent's own placement holds one agent, so its space can go with its tile.
  if (run.agents.length === 1) run.spaceId = placement.spaceId;
  a.state = "travelling";
  a.note = null;
  a.path = [];
  a.waypoint = 0;
  a.sentAtMs = 0;
  a.startedAtMs = Date.now();
  a.reroutes = 0;
  if (!held && !(await takeInto(id, run.name, a))) throw new Error(`${a.name}: ${a.note ?? "could not be taken over."}`);
  run.settledSinceMs = null;
  run.hold ??= holdLive();
  void step(run);
}

/**
 * End a run. Its agents are given back — exactly the switches they had on
 * before, nothing more — and stand where they are.
 *
 * Or given back here, to stay where they are: anyone still on the way stops
 * on the spot, and only the switches that act in place come back on. Work,
 * crafting and every other that would walk it off stay off, kept as what All
 * On on the agent puts back. Says what was kept off, in words.
 */
export async function releasePlacement(id: string, { here = false }: { here?: boolean } = {}): Promise<string | null> {
  const run = runs.get(id);
  if (!run) return null;
  clearInterval(run.timer);
  run.hold?.();
  run.hold = null;
  runs.delete(id);
  const keptOff: string[] = [];
  for (const a of run.agents) {
    if (!releaseAgent(a.agentId, id)) continue;
    // Off any cue it was on: the cue finds it gone, and ends.
    dropHoldsOf(a.agentId);
    notePlan(a.agentId, `Let go by “${run.name}”${here ? ", where it stands" : ""}.`);
    if (!here) {
      await giveBack(a.agentId, a.switches);
      continue;
    }
    if (a.state === "travelling" || a.state === "walking" || a.state === "cued") await standStill(a.agentId);
    const stays = (r: string) => STAY_PUT.includes(r as keyof AutomationConfig);
    const off = a.switches.filter((r) => !stays(r));
    if (off.length) {
      await rememberPaused(a.agentId, a.switches).catch(() => null);
      keptOff.push(`${a.name}: ${off.join(", ")}`);
    }
    await giveBack(a.agentId, a.switches.filter(stays));
  }
  if (!here) return null;
  return keptOff.length
    ? `Kept off — ${keptOff.join("; ")}. All On on an agent puts them back.`
    : "Nothing that would walk them off was on.";
}

/** Stop a walk where it is: a walk to the tile it stands on replaces it. */
async function standStill(agentId: string): Promise<void> {
  // Under a live event's lock the event's own runtime has it, and a walk would only be refused.
  if (await lockedByEvent(agentId)) return;
  const pos = await whereIs(agentId);
  if (!pos || pos.idle) return;
  await submitAction(
    agentId,
    { kind: "move_to", destination: { spaceId: pos.spaceId, x: pos.x, y: pos.y } },
    { confirm: false, byHand: true },
  ).catch(() => null);
}

/** Take one agent out of whatever run has it, its switches put back. */
export async function takeBack(agentId: string, { byHand = false }: { byHand?: boolean } = {}): Promise<void> {
  const owner = ownerOf(agentId);
  if (!owner) return;
  const row = runs.get(owner.id)?.agents.find((a) => a.agentId === agentId);
  if (!releaseAgent(agentId, owner.id)) return;
  dropHoldsOf(agentId);
  if (row) {
    row.state = "left";
    row.note = byHand ? "Taken back by hand." : "Given back when its cue ended.";
    row.path = [];
  }
  notePlan(agentId, byHand ? `Taken back from “${owner.name}” by hand.` : `Given back by “${owner.name}” as its cue ended.`);
  await giveBack(agentId, row?.switches ?? []);
}

/** The switches a run took, back on; with none, control goes back the usual way once idle. */
async function giveBack(agentId: string, switches: string[]): Promise<void> {
  const config = await getAutomation(agentId).catch(() => null);
  const rules = config ? switches.filter((r): r is keyof AutomationConfig => r in config) : [];
  if (!rules.length) {
    setAutomated(agentId, false);
    return;
  }
  await setAutomation(agentId, Object.fromEntries(rules.map((r) => [r, { enabled: true }]))).catch(() => null);
}

/** Where an agent is, from the live feed this tick — or its own read when the feed is down. */
async function whereIs(agentId: string) {
  if (isLive()) {
    const p = liveAgent(agentId);
    if (p) return p;
  }
  const ctx = await getContext(agentId).catch(() => null);
  if (!ctx) return null;
  const a = ctx.agent.activeAction;
  return {
    spaceId: ctx.agent.position.spaceId,
    x: ctx.agent.position.x,
    y: ctx.agent.position.y,
    idle: !a,
    activity: a ? (a.activity ?? a.kind ?? null) : null,
  };
}

async function step(run: LiveRun): Promise<void> {
  if (run.busy || !runs.has(run.id)) return;
  const now = Date.now();
  // Settled: the feed goes, and a look every few seconds is enough to walk
  // back anyone shoved off a tile.
  if (run.settledSinceMs !== null && now - run.settledSinceMs >= SETTLE_MS) {
    run.hold?.();
    run.hold = null;
    if (now - run.lookedAtMs < SETTLED_LOOK_MS) return;
  }
  run.busy = true;
  run.lookedAtMs = now;
  run.lookingSinceMs = now;
  try {
    const { world } = await getStaticWorld();
    const grid = gridOf(world.terrain.get(run.spaceId) ?? []);
    // Everyone standing in the space this tick: their tiles are not walked
    // through. Nobody, when the feed is down — what it last had is stale.
    const standing = isLive() ? liveSpaceView(run.spaceId).agents : [];
    await Promise.all(
      run.agents
        .filter((a) => a.state !== "failed" && a.state !== "left")
        .map((a) => stepAgent(run, a, grid, standing, world)),
    );
    // On the move — or out on a cue, to be had back the moment it ends.
    if (run.agents.some((a) => a.state === "travelling" || a.state === "walking" || a.state === "cued")) {
      run.settledSinceMs = null;
      run.hold ??= holdLive();
    } else {
      run.settledSinceMs ??= Date.now();
    }
    // One on its tile still to be turned: the next look needs the feed, to see the tile behind it is clear.
    if (run.agents.some(turnPending)) wantLive();
    run.trouble = null;
  } catch (err) {
    // A read failed; the next tick tries again — and says so, for a walk held up by it.
    run.trouble = `A read from the city failed (${err instanceof Error ? err.message : "no reason given"}); trying again.`;
  } finally {
    run.busy = false;
    run.lookingSinceMs = null;
  }
}

async function stepAgent(
  run: LiveRun,
  a: RunAgent,
  grid: Grid,
  standing: { id: string; name: string; x: number; y: number }[],
  world: Awaited<ReturnType<typeof getStaticWorld>>["world"],
): Promise<void> {
  // Taken out of the run since the last look.
  const owner = ownerOf(a.agentId);
  if (owner?.id !== run.id) {
    a.state = "left";
    a.note = owner ? `Taken by “${owner.name}”.` : "Taken back by hand.";
    a.path = [];
    return;
  }
  // Out on a cue of this placement: the stage has it walking, and nothing here sends it anywhere.
  // When the cue ends its hold goes, and the agent is walked back to its tile like any that strayed.
  const cue = cueHoldOf(a.agentId);
  if (cue && cue.placementId === run.id) {
    a.state = "cued";
    a.note = cue.doing;
    a.path = [];
    // Walked about by the cue, unseen here: the way it faces is reckoned afresh once it is back.
    a.seen = null;
    a.faced = null;
    return;
  }
  // A live event's lock: the game takes no walk then, so none is sent; the run picks up once it is over. The same
  // under the safety stop, and while the game has let the agent go and control.ts is asking for it again.
  const at = isLive() ? liveAgent(a.agentId) : null;
  if (at) lookAtPlace(a.agentId, at);
  const unsafe = leaseLapsed(a.agentId) ? WAITING_TEXT : heldAction(a.agentId, "move_to");
  if (unsafe || (await lockedByEvent(a.agentId, { maxAgeMs: 3_000 }))) {
    a.heldSinceMs ??= Date.now();
    a.note = a.heldNote = unsafe ?? HELD_TEXT;
    return;
  }
  // Free again: the hold's time is not the run's, so the travel limit is moved on by it.
  if (a.heldSinceMs !== undefined) {
    a.startedAtMs += Date.now() - a.heldSinceMs;
    a.heldSinceMs = undefined;
    if (a.note === a.heldNote) a.note = null;
  }
  const now = Date.now();
  const pos = await whereIs(a.agentId);
  if (!pos) return;
  noteStep(a, pos);
  const send = async (c: Cell) => {
    a.sentAtMs = now;
    await submitAction(
      a.agentId,
      { kind: "move_to", destination: { spaceId: run.spaceId, x: c.x, y: c.y } },
      { confirm: false },
    ).catch((err) => {
      a.note = err instanceof Error ? err.message : "A step was refused.";
    });
  };

  // Not in the space yet: get it there.
  if (pos.spaceId !== run.spaceId) {
    a.state = "travelling";
    if (now - a.startedAtMs > TRAVEL_LIMIT_MS) {
      a.state = "failed";
      a.note = `Never reached ${world.spaces.get(run.spaceId)?.name ?? run.spaceId}.`;
      return;
    }
    if (now - a.sentAtMs < TRAVEL_AGAIN_MS) return;
    a.sentAtMs = now;
    a.note = await travelInto(a.agentId, run.spaceId, pos.spaceId, world).catch((err) =>
      err instanceof Error ? err.message : "Could not set off.",
    );
    return;
  }

  // In the space: on to its tile, facing its way — routed round everyone standing there, walked back
  // after a shove, turned on the tile if it came in facing some other way (placement-step.ts).
  const to = placeStep(a, pos, { grid, standing, live: isLive(), run: run.agents, now });
  if (to) await send(to);
}

/**
 * One step toward getting an agent into a space. A district by district
 * travel (stepping out of any building first); a building by its district
 * and then in by its door — the game picks where inside the agent lands.
 * Returns what it is doing, in words.
 */
async function travelInto(
  agentId: string,
  spaceId: string,
  fromSpace: string,
  world: Awaited<ReturnType<typeof getStaticWorld>>["world"],
): Promise<string> {
  const space = world.spaces.get(spaceId);
  const name = space?.name ?? spaceId;
  if (space?.kind === "district") {
    const outcome = await goAnywhere(agentId, { districtId: spaceId }, { byHand: false });
    return outcome.detail;
  }
  const door = [...world.teleportsBySpace.values()].flat().find((t) => t.targetSpaceId === spaceId);
  const outer = door?.spaceId;
  if (outer && fromSpace !== outer && world.spaces.get(outer)?.kind === "district") {
    const outcome = await goAnywhere(agentId, { districtId: outer }, { byHand: false });
    return `On the way to ${name}: first to ${world.spaces.get(outer)?.name ?? outer}. ${outcome.detail}`;
  }
  // Outside it: in by the game's own way into a building, `enter_building` (navigation-options'
  // enterableBuildings, as the skill says), which puts it down just inside the door. "Walk to the space"
  // (`move_to {areaId}`) walked it on to the room's anchor first, so a group crossed the room twice; and
  // a walk onto the doorway tile, tried the same day, does not take an agent in at all (2026-12-01).
  const nav = await getNavigationOptions(agentId).catch(() => null);
  const building = nav?.enterableBuildings?.find((e) => e.interiorSpaceId === spaceId);
  if (building) {
    const outcome = await submitAction(agentId, { kind: "enter_building", buildingId: building.buildingId }, { confirm: false });
    if (outcome.status === "failed") throw new Error(outcome.detail);
    return `Going into ${name} by its door.`;
  }
  // No door the game offers from here: a walk to an area of the room, only one the game says can be walked to
  // from where the agent stands (`moveAreaAvailable`, the movement gate). Before 2026-12-01 it took the room's
  // first area unasked, and a run sent that walk every 15 s for six minutes before failing.
  const areas = await getAreas(agentId).catch(() => null);
  const area = areas?.areas.find((x) => x.spaceId === spaceId && x.moveAreaAvailable);
  if (!area) throw new Error(`No way into ${name} from here: the game offers no door to it and no walk.`);
  const outcome = await submitAction(agentId, { kind: "move_to", destination: { areaId: area.id } }, { confirm: false });
  if (outcome.status === "failed") throw new Error(outcome.detail);
  return `Walking into ${name}.`;
}

/**
 * The routes a run would take, without moving anyone: from where each agent
 * stands if it is in the space, else from the way in. For the map's preview.
 */
export async function planPlacement(id: string): Promise<{ agentId: string; from: Cell; waypoints: Cell[] }[]> {
  const placement = await getPlacement(id);
  if (!placement) return [];
  const { world } = await getStaticWorld();
  const space = world.spaces.get(placement.spaceId);
  const grid = gridOf(world.terrain.get(placement.spaceId) ?? []);
  if (!space || !grid.height) return [];
  const standing = isLive() ? liveSpaceView(placement.spaceId).agents : [];
  // Coming into a building, it lands just inside the door nearest its tile (travelInto); a district, at its entry.
  const landings = [...world.teleportsBySpace.values()]
    .flat()
    .filter((t) => t.targetSpaceId === placement.spaceId)
    .map((d) => (world.teleportsBySpace.get(placement.spaceId) ?? []).find((t) => t.id === d.targetTpId)?.arrival)
    .filter((p): p is NonNullable<typeof p> => !!p);
  const landingFor = (s: Cell): Cell => {
    if (space.kind === "district" || !landings.length) return { x: space.entry.x, y: space.entry.y };
    const best = [...landings].sort((a, b) => Math.hypot(a.x - s.x, a.y - s.y) - Math.hypot(b.x - s.x, b.y - s.y))[0];
    return { x: best.x, y: best.y };
  };
  return placement.slots.map((s) => {
    const here = standing.find((a) => a.id === s.agentId);
    const from = here ? { x: here.x, y: here.y } : landingFor(s);
    const taken = new Set(standing.filter((a) => a.id !== s.agentId).map((a) => `${a.x},${a.y}`));
    // In from behind its tile, when it has a way to face.
    const path = routeIn(grid, from, s, s.facing, taken)?.path ?? routeIn(grid, from, s, s.facing)?.path ?? [];
    return { agentId: s.agentId, from, waypoints: waypoints(from, path) };
  });
}

/**
 * Everyone in a running placement with a way to face, turned to it again:
 * each steps out behind its tile and back in. For whoever has opened the
 * city since they arrived — it shows an agent it has not seen move facing
 * down — and after a talk, which turns the two talking to each other. How
 * many it turns.
 */
export function turnAgain(id: string): number {
  const run = runs.get(id);
  if (!run) throw new Error("It is not running.");
  let n = 0;
  for (const a of run.agents) {
    if (!a.facing || a.state === "failed" || a.state === "left" || a.state === "cued") continue;
    a.faced = null;
    a.turns = 0;
    n++;
  }
  if (!n) return 0;
  run.settledSinceMs = null;
  run.lookedAtMs = 0;
  run.hold ??= holdLive();
  void step(run);
  return n;
}
