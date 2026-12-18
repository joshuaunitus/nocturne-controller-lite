import "server-only";

import { readFile } from "node:fs/promises";

import { resolveAgentName } from "./agent-names";
import { getStaticWorld } from "./client";
import {
  CONDUCT,
  decide,
  mapLap,
  newConductor,
  observe,
  orderFailed,
  planCell,
  sent,
  stepsTo,
  stopOrder,
  type ConductOptions,
  type Conductor,
  type LapMap,
  type PlannedOrder,
  type SentOrder,
  type Sighting,
} from "./conductor";
import { lookAtEvents, markEvents, nextLookMs, submitAction } from "./control";
import { HELD_TEXT, lockedLastSeen } from "./event-lock";
import { cueHoldOf, dropCueHold, holdForCue } from "./cue-holds";
import { cueLine, nextAt, pathKey, pathName, type Cue, type CueThen } from "./cues";
import { holdLive, isLive, liveClock, liveLagMs, liveNpcList, liveSpaceView, liveWalk, onLiveTick } from "./livefeed";
import { ownerOf } from "./ownership";
import { cellAt, indexAt, indicesOf, lapThrough, onLap, stepsAlong, tickAt, timetableFrom, type Lap, type Timetable } from "./paths";
import { getPlacement, moveSlot, placementRuns, releasePlacement, retake, saveSolo, soloIdOf, startPlacement, takeBack } from "./placements";
import { gridOf, type Cell, type Grid } from "./routing";
import { getRoute, listRoutes, routeLap, type SavedRoute } from "./saved-routes";
import { heldAction } from "./safety-stop";
import { shared } from "./shared";
import {
  genOf,
  landingTick,
  lastTick,
  newTickClock,
  noteLanding,
  noteTick,
  periodMs,
  sendAtFor,
  tickAtTime,
  type TickClock,
} from "./tickclock";
import { takeWalkOrders, type WalkOrder } from "./walk-orders";
import { writeAtomic } from "./write-atomic";
import { dataPath } from "./data-dir";

/**
 * The stage: where movement is run to the tick.
 *
 * It keeps three things, all read off the live feed as each tick arrives:
 *
 * - The game's clock (tickclock.ts) — when each tick happened and, learned
 *   from every walk this server orders and sees land, when an order has to
 *   leave here to take effect on a chosen tick.
 * - The movers — every patrol the game publishes, the exact tiles of its lap
 *   (paths.ts), and where on the lap it is: a timetable, since a patrol moves
 *   a tile a tick and never stops.
 * - The cues under way — each an agent walked along a path (a patrol's lap, a
 *   route drawn on the map, or a one-off way) by a conductor (conductor.ts),
 *   from a tick its cue's start chose (cues.ts).
 *
 * A cue runs for real — orders sent to the game, the agent watched on the
 * feed — or as a rehearsal: the same walker and the same clock against a
 * stand-in agent that walks as the game was seen to, with nothing sent. A
 * rehearsal moves nobody; it shows what the cue would do.
 *
 * For real, a cue may be set going before its agent stands on its mark: its
 * placement walks it there, and the cue waits. Cues started by one press wait
 * for each other, and set off together on one tick.
 *
 * Orders to the game leave from one place here (`fire`), and only for a run
 * somebody started for real.
 */

/* ---------- What it keeps ---------- */

interface Ground {
  version: string;
  grid: Grid;
  loadedAtMs: number;
}

interface Mover {
  name: string;
  kind: string;
  spaceId: string;
  /** What its lap was worked out from: the ground's version and the waypoints. A change is a new path. */
  key: string;
  lap: Lap;
  /** The walking distances a conductor needs, worked out when a cue first walks it. */
  map: LapMap | null;
  /** Its last few sightings, oldest first. */
  seen: { tick: number; cell: Cell }[];
  /** Where on its lap it is, once enough sightings agree; null while that is not known. */
  table: Timetable | null;
  /** Ticks in a row it was where its timetable put it. */
  kept: number;
  strayed: number;
  cell: Cell;
}

interface Ghost {
  /** The last tick it was walked through. */
  tick: number;
  cell: Cell;
  path: Cell[];
  dest: Cell | null;
  actionId: string | null;
  seq: number;
  /** Orders on their way to it: when each arrives by the game's clock. */
  inbox: { arrives: number; cell: Cell }[];
  /** The timing taken as true for the rehearsal: what the stage's clock held when it began. */
  offsetMs: number;
  seed: number;
}

export type CueState = "arriving" | "waiting" | "tuning" | "walking" | "stopping" | "done" | "stopped" | "failed";

interface Run {
  id: string;
  cue: Cue;
  placementId: string;
  placementName: string;
  /** Its agent's own placement, made on its Map tab. */
  solo: boolean;
  spaceId: string;
  agentId: string;
  agentName: string;
  rehearsal: boolean;
  pathKey: string;
  pathName: string;
  /** The patrol whose lap it walks, when it walks one. */
  moverName: string | null;
  lap: Lap;
  map: LapMap;
  /** Its mark: the tile its placement holds it on, where the walk begins. */
  slot: Cell;
  conductor: Conductor;
  /** The stage's clock for a real run; a rehearsal learns on a copy, so nothing it sees is taken for the game's. */
  clock: TickClock;
  options: ConductOptions;
  startedAtMs: number;
  endedAtMs: number | null;
  /** When a timed cue is to start, by our clock. */
  atMs: number | null;
  /** On its mark, and held there for the cue: false while its placement still walks it there. */
  ready: boolean;
  /** Cues started by one press: they set off together, once every one is on its mark. */
  group: string | null;
  /** Whether its first tick is settled; a press's start waits for the whole group. */
  decided: boolean;
  pending: { order: PlannedOrder; timer: ReturnType<typeof setTimeout> } | null;
  seq: number;
  ghost: Ghost | null;
  hold: (() => void) | null;
  stopping: boolean;
  outcome: "done" | "stopped" | "failed" | null;
  note: string | null;
  unseen: number;
  refusals: number;
  stats: { orders: number; lessons: number; exact: number; exactHit: number; lost: number; on: number; late1: number; late2: number; early: number };
  /** Tiles behind the path's patrol at the last sight — less than nothing when ahead of it. */
  gap: number | null;
  log: { atMs: number; text: string }[];
  /** Why it takes no more steps aside to learn the timing before it sets off, once it has stopped taking them. */
  untuned?: string | null;
}

/**
 * Someone else where a step aside and back would meet them, before a walk
 * sets off: on its mark or the path's tile either side of it, or a row above
 * or below one of those, where the game shoves two agents in one column. Who,
 * or null. A real walk only: a rehearsal's stand-in meets nobody.
 */
function crowding(run: Run): string | null {
  if (run.rehearsal) return null;
  const from = run.conductor.plan.from;
  const near = new Set<string>();
  for (const d of [-1, 0, 1]) {
    const t = cellAt(run.lap, from + d);
    for (const dy of [-1, 0, 1]) near.add(`${t.x},${t.y + dy}`);
  }
  for (const a of liveSpaceView(run.spaceId).agents) if (a.id !== run.agentId && near.has(`${a.x},${a.y}`)) return a.name;
  return null;
}

/**
 * The options a walk not yet set off is conducted by: its own, but with no
 * steps aside once its mark is crowded or two in a row have gone astray — the
 * stage's one clock is taught by every walk's orders, and a start a tick out
 * is made up on the way. Said once in its log.
 */
function optionsBeforeStart(run: Run): ConductOptions {
  if (run.conductor.target !== null) return run.options;
  if (!run.untuned) {
    const lessons = run.conductor.orders.filter((o) => o.why === "tune");
    const astray = lessons.length >= 2 && lessons.slice(-2).every((o) => o.fate === "lost");
    const who = astray ? null : crowding(run);
    if (astray || who) {
      run.untuned = astray ? "two steps aside in a row went astray" : `${who} is standing at its mark`;
      say(run, `No more timing steps: ${run.untuned}. It sets off from where it stands.`);
    }
  }
  return run.untuned ? { ...run.options, tuneToMs: undefined } : run.options;
}

interface Watched extends WalkOrder {
  /** What its agent was doing the tick before, once seen. */
  before?: { tick: number; actionId: string | null; cell: Cell; idle: boolean };
}

/**
 * What it holds. The name carries a number to raise when the shape of this
 * changes: a server that has been running keeps the old one in memory, and
 * code that expects the new must not be handed it.
 */
const stage = shared("stage-2", () => ({
  clock: newTickClock(),
  tick: 0,
  grounds: new Map<string, Ground>(),
  groundAsked: new Map<string, number>(),
  movers: new Map<string, Mover>(),
  /** Saved routes' laps and walking distances, by id and when each was last changed. */
  routeLaps: new Map<string, { lap: Lap; map: LapMap | null }>(),
  runs: new Map<string, Run>(),
  watched: [] as Watched[],
  clockLoaded: false,
  clockSaveAt: 0,
}));

/**
 * The way in from the feed and from the timers. Both are set once and call
 * through here, and each time this module loads it puts its own functions
 * here — so an edit to this file takes effect without a restart, which the
 * loops elsewhere on this server do not manage.
 */
const hook = shared("stage-hook", () => ({
  listening: false,
  tick: (() => {}) as () => void,
  timer: (() => {}) as (runId: string, seq: number) => void,
}));

/** A sighting must repeat this many ticks before a mover's place on its lap is taken as known. */
const SIGHTINGS = 3;
/** The ground of a space is asked for again this often, in case the world changed under it. */
const GROUND_AGAIN_MS = 5 * 60_000;
/** A walk order not seen to land in this long teaches nothing. */
const LEARN_MS = 6_000;
/** A press starts this far ahead, so its first order can be aimed at its tick… */
const HAND_LEAD_MS = 1_800;
/** …or this far, while the timing is still unsure: room for a lesson first. */
const HAND_LEAD_UNSURE_MS = 10_000;
/** How late a start can still be planned for the pass in hand: less than what is left of the order's window. */
const START_MARGIN_MS = 50;
/** An agent still walking to its mark this close to a timed start has missed it. */
const MARK_BY_MS = 1_500;
/** An order is armed on a timer only when it is due within this; anything later is planned again next tick. */
const ARM_AHEAD_MS = 4_000;
/** A start not yet settled: a tick no clock reaches. */
const UNDECIDED = Number.MAX_SAFE_INTEGER;
/** A run that has ended is kept this long, to be read. */
const KEEP_ENDED_MS = 15 * 60_000;
const CLOCK_FILE = dataPath("stage-clock.json");
/** What was learned of the clock is good for this long without a fresh lesson. */
const CLOCK_KEEP_MS = 24 * 60 * 60_000;

/* ---------- The ground ---------- */

function askGround(spaceId: string): void {
  const now = Date.now();
  const have = stage.grounds.get(spaceId);
  if (have && now - have.loadedAtMs < GROUND_AGAIN_MS) return;
  if (now - (stage.groundAsked.get(spaceId) ?? 0) < 10_000) return;
  stage.groundAsked.set(spaceId, now);
  void loadGround(spaceId).catch(() => null);
}

async function loadGround(spaceId: string): Promise<Ground | null> {
  const { world, version } = await getStaticWorld();
  const rows = world.terrain.get(spaceId);
  if (!rows?.length) return null;
  const have = stage.grounds.get(spaceId);
  if (have && have.version === version) {
    have.loadedAtMs = Date.now();
    return have;
  }
  const ground: Ground = { version, grid: gridOf(rows), loadedAtMs: Date.now() };
  stage.grounds.set(spaceId, ground);
  return ground;
}

/* ---------- The clock ---------- */

/** What was last learned of the clock, from the file: one span the offset lay in. Read once. */
async function loadClock(): Promise<void> {
  if (stage.clockLoaded) return;
  stage.clockLoaded = true;
  try {
    const saved = JSON.parse(await readFile(CLOCK_FILE, "utf8")) as { lo?: number; hi?: number; savedAtMs?: number };
    const { lo, hi, savedAtMs } = saved;
    if (typeof lo !== "number" || typeof hi !== "number" || typeof savedAtMs !== "number") return;
    if (!(hi > lo) || Date.now() - savedAtMs > CLOCK_KEEP_MS || stage.clock.landings.length) return;
    // One span, as if one order had said it: the first fresh landing either narrows it or, if
    // this machine's clock has been set since, stands apart from it and takes over.
    stage.clock.landings.push({ lo, hi });
    stage.clock.offsetMs = (lo + hi) / 2;
    stage.clock.spanMs = hi - lo;
  } catch {
    // Nothing learned yet.
  }
}

function saveClockSoon(): void {
  const now = Date.now();
  if (now - stage.clockSaveAt < 5_000) return;
  stage.clockSaveAt = now;
  const c = stage.clock;
  const body = { lo: c.offsetMs - c.spanMs / 2, hi: c.offsetMs + c.spanMs / 2, savedAtMs: now };
  void writeAtomic(CLOCK_FILE, JSON.stringify(body)).catch(() => null);
}

/**
 * Walks ordered by anything on this server, watched until each takes effect:
 * a new walk headed for the tile ordered, or — a walk of one tile never
 * showing as one — the agent standing, then standing on that tile. Each seen
 * to land is a lesson for the clock.
 */
function learn(tick: number, consecutive: boolean, now: number): void {
  for (const o of takeWalkOrders()) stage.watched.push(o);
  if (!stage.watched.length) return;
  const keep: Watched[] = [];
  for (const o of stage.watched) {
    if (now - o.sentAt > LEARN_MS) continue;
    // A cue's own orders are learned from by its walker.
    if (liveRunOf(o.agentId)?.ready) continue;
    const w = liveWalk(o.agentId);
    if (!w) continue;
    const was = o.before;
    if (was && consecutive && was.tick === tick - 1 && w.spaceId === o.spaceId) {
      const walk = !!w.actionId && w.actionId !== was.actionId && w.destination?.x === o.x && w.destination?.y === o.y;
      const step =
        w.idle && was.idle && w.x === o.x && w.y === o.y && Math.abs(was.cell.x - w.x) + Math.abs(was.cell.y - w.y) === 1;
      if (walk || step) {
        noteLanding(stage.clock, o.sentAt, tick);
        saveClockSoon();
        continue;
      }
    }
    o.before = { tick, actionId: w.actionId, cell: { x: w.x, y: w.y }, idle: w.idle };
    keep.push(o);
  }
  stage.watched = keep;
}

/* ---------- The movers ---------- */

function trackMovers(tick: number): void {
  const here = new Set<string>();
  for (const n of liveNpcList()) {
    const b = n.behavior;
    if (!b || b.type !== "patrol" || b.waypoints.length < 2) continue;
    // A patrol that changes space mid-lap is not one path on one ground.
    if (b.waypoints.some((w) => w.spaceId !== n.spaceId)) continue;
    const ground = stage.grounds.get(n.spaceId);
    askGround(n.spaceId);
    if (!ground) continue;
    const key = `${ground.version}|${b.loop ? "loop" : "open"}|${b.waypoints.map((w) => `${w.x},${w.y}`).join(" ")}`;
    let m = stage.movers.get(n.name);
    if (!m || m.key !== key) {
      const lap = lapThrough(ground.grid, b.waypoints.map((w) => ({ x: w.x, y: w.y })), b.loop);
      if (!lap) continue;
      m = { name: n.name, kind: n.kind, spaceId: n.spaceId, key, lap, map: null, seen: [], table: null, kept: 0, strayed: 0, cell: { x: n.x, y: n.y } };
      stage.movers.set(n.name, m);
    }
    here.add(n.name);
    const cell = { x: n.x, y: n.y };
    m.cell = cell;
    if (m.table) {
      const index = indexAt(m.lap, m.table, tick);
      const due = cellAt(m.lap, index);
      if (due.x === cell.x && due.y === cell.y) {
        m.table = { tick, index };
        m.kept += 1;
        m.strayed = 0;
        continue;
      }
      // Off its timetable: once could be a tick the feed doubled up; twice, it is somewhere else on its lap.
      if (++m.strayed < 2) continue;
      m.table = null;
      m.kept = 0;
      m.seen = [];
    }
    m.seen.push({ tick, cell });
    if (m.seen.length > 8) m.seen.shift();
    if (m.seen.length < SIGHTINGS) continue;
    m.table = timetableFrom(m.lap, m.seen);
    if (m.table) {
      m.kept = m.seen.length;
      m.strayed = 0;
    } else if (m.seen.length >= 8) {
      // Eight sightings that fit nowhere: it is not keeping to this lap just now. Start over.
      m.seen = [];
    }
  }
  for (const name of [...stage.movers.keys()]) if (!here.has(name)) stage.movers.delete(name);
}

/* ---------- Every tick ---------- */

function onTick(): void {
  const lc = liveClock();
  if (!lc) return;
  // Ticks counting from far back again: the game began anew. The ticks seen and where the
  // movers were went with it; what was learned of the two clocks against each other holds,
  // since both tell the time of day.
  if (lc.tick < stage.tick - 1_000) {
    stage.clock.ticks.length = 0;
    stage.movers.clear();
    stage.tick = 0;
  }
  // A snapshot, or a tick already seen: nothing new to go by.
  if (lc.tick <= stage.tick) return;
  const consecutive = lc.tick === stage.tick + 1;
  stage.tick = lc.tick;
  const now = Date.now();
  noteTick(stage.clock, { tick: lc.tick, gen: lc.generatedAt, at: lc.receivedAt });
  // Each part on its own: trouble reading the movers, or learning from a walk, must not leave
  // a cue under way without its tick.
  try {
    trackMovers(lc.tick);
  } catch {
    // The next tick reads them again.
  }
  try {
    learn(lc.tick, consecutive, now);
  } catch {
    stage.watched = [];
  }
  for (const run of stage.runs.values()) {
    if (run.endedAtMs === null) {
      try {
        stepRun(run, lc.tick, consecutive, now);
      } catch (err) {
        end(run, "failed", err instanceof Error ? err.message : "Something went wrong running it.");
      }
    } else if (now - run.endedAtMs > KEEP_ENDED_MS) {
      stage.runs.delete(run.id);
    }
  }
  settleGroups(now);
}

/** Start reading the feed's ticks. It listens from then on, at no cost while the feed is closed. */
function listen(): void {
  void loadClock();
  if (hook.listening) return;
  hook.listening = true;
  onLiveTick(() => hook.tick());
}

/**
 * Have the stage read the feed from now on. For a stream that tells of the
 * stage each tick: asked before the stream starts listening itself, the stage
 * hears of every tick first, and what the stream then says of it is current.
 */
export function watchStage(): void {
  listen();
}

const liveRunOf = (agentId: string): Run | null => {
  for (const r of stage.runs.values()) if (r.agentId === agentId && !r.rehearsal && r.endedAtMs === null) return r;
  return null;
};

/* ---------- Paths ---------- */

interface ResolvedPath {
  key: string;
  name: string;
  moverName: string | null;
  lap: Lap;
  map: LapMap;
}

/** The lap a cue's path walks, and its walking distances, on the ground of its space. Throws, in words, when it has none. */
async function resolvePath(cue: Cue, spaceId: string, ground: Ground): Promise<ResolvedPath> {
  const p = cue.path;
  if (p.kind === "patrol") {
    const mover = stage.movers.get(p.name);
    if (!mover || mover.spaceId !== spaceId) throw new Error(`No patrol called ${p.name} is on the live map in this space.`);
    mover.map ??= mapLap(ground.grid, mover.lap);
    return { key: pathKey(p), name: p.name, moverName: mover.name, lap: mover.lap, map: mover.map };
  }
  if (p.kind === "route") {
    const r = await getRoute(p.id);
    if (!r) throw new Error(`The route “${p.name}” is no longer saved.`);
    if (r.spaceId !== spaceId) throw new Error(`The route “${r.name}” is in another space.`);
    const got = routeLapOf(r, ground);
    if (!got) throw new Error(`There is no way on foot along the route “${r.name}” any more.`);
    got.map ??= mapLap(ground.grid, got.lap);
    return { key: pathKey(p), name: r.name, moverName: null, lap: got.lap, map: got.map };
  }
  const lap = lapThrough(ground.grid, p.waypoints, false);
  if (!lap) throw new Error("There is no way on foot along that way.");
  return { key: pathKey(p), name: pathName(p), moverName: null, lap, map: mapLap(ground.grid, lap) };
}

/** A saved route's lap, worked out once for each version of it. */
function routeLapOf(r: SavedRoute, ground: Ground): { lap: Lap; map: LapMap | null } | null {
  const key = `${r.id}@${r.updatedAtMs}@${ground.version}`;
  const have = stage.routeLaps.get(key);
  if (have) return have;
  const lap = routeLap(ground.grid, r);
  if (!lap) return null;
  for (const k of stage.routeLaps.keys()) if (k.startsWith(`${r.id}@`)) stage.routeLaps.delete(k);
  const got = { lap, map: null };
  stage.routeLaps.set(key, got);
  return got;
}

/* ---------- A cue under way ---------- */

function say(run: Run, text: string): void {
  run.log.push({ atMs: Date.now(), text });
  if (run.log.length > 60) run.log.splice(0, run.log.length - 60);
}

/** For what holds on every tick: one line, not one a tick. */
function sayOnce(run: Run, text: string): void {
  if (run.log[run.log.length - 1]?.text !== text) say(run, text);
}

function clearPending(run: Run): void {
  if (run.pending) clearTimeout(run.pending.timer);
  run.pending = null;
}

/**
 * The run is over. Its placement has the agent again — walking it back to its
 * mark, or, as the cue says, holding it where it ended or giving it back.
 * `settle: false` leaves all that to whoever ended it.
 */
function end(run: Run, outcome: "done" | "stopped" | "failed", note: string | null, { settle = true }: { settle?: boolean } = {}): void {
  if (run.endedAtMs !== null) return;
  clearPending(run);
  run.endedAtMs = Date.now();
  run.outcome = outcome;
  run.note = note;
  run.hold?.();
  run.hold = null;
  say(run, outcome === "done" ? "Done." : outcome === "stopped" ? `Stopped. ${note ?? ""}`.trim() : `Failed — ${note ?? "no reason known"}`);
  if (run.rehearsal || !run.ready) return;
  const walked = run.conductor.target !== null;
  const then: CueThen = settle && walked && outcome !== "failed" ? run.cue.then : "mark";
  if (then === "end" && run.conductor.cell) {
    // Moved first, so the placement never walks it back to the old mark in between.
    moveSlot(run.placementId, run.agentId, run.conductor.cell);
    say(run, `Held at ${run.conductor.cell.x},${run.conductor.cell.y}, where it ended.`);
  }
  dropCueHold(run.agentId, run.id);
  if (then === "free") {
    say(run, "Given back: its switches as they were.");
    void (run.solo ? releasePlacement(run.placementId) : takeBack(run.agentId)).catch(() => null);
  }
}

/** The tick a cue's first step is to land on, as things stand now. Null when that cannot be said yet. */
function startTickFor(run: Run, now: number): number | null {
  const start = run.cue.start;
  if (start.kind === "hand") return run.decided ? run.conductor.plan.startTick : UNDECIDED;
  if (start.kind === "time") {
    if (run.atMs === null) return null;
    return Math.ceil(tickAtTime(run.clock, run.atMs));
  }
  const mover = run.moverName ? stage.movers.get(run.moverName) : null;
  if (!mover?.table) return null;
  // The next pass of its tile it can still be sent off behind: the mover on the tile at one
  // tick, `gap` tiles on `gap` ticks later, and the agent's first step the tick after that.
  const earliest = landingTick(run.clock, now + START_MARGIN_MS);
  const pass = tickAt(mover.lap, mover.table, run.conductor.plan.from, earliest - start.gap - 1);
  return pass === null ? null : pass + start.gap + 1;
}

/**
 * Keep the plan to what sets it: before the first order is out, the tick it
 * starts on is worked out afresh — a pass missed is the next one taken, and a
 * time of day comes nearer the tick it will fall on. Once walking behind a
 * patrol, the plan moves only if the patrol's own timetable has.
 */
function retime(run: Run, now: number): void {
  const c = run.conductor;
  const started = c.target !== null || c.orders.some((o) => o.why === "start");
  if (!started) {
    const tick = startTickFor(run, now);
    if (tick !== null && tick !== c.plan.startTick) c.plan = { ...c.plan, startTick: tick };
    return;
  }
  const start = run.cue.start;
  const mover = run.moverName ? stage.movers.get(run.moverName) : null;
  if (start.kind !== "pass" || !mover?.table) return;
  const n = mover.lap.cells.length;
  let shift = c.plan.from + 1 + start.gap + mover.table.tick - mover.table.index - c.plan.startTick;
  if (mover.lap.loop) {
    shift = ((shift % n) + n) % n;
    if (shift > n / 2) shift -= n;
  }
  if (!shift) return;
  c.plan = { ...c.plan, startTick: c.plan.startTick + shift };
  say(run, `${mover.name} is ${Math.abs(shift)} tick${Math.abs(shift) === 1 ? "" : "s"} ${shift > 0 ? "later" : "earlier"} than it was: the plan moved with it.`);
}

function realSight(run: Run, tick: number): Sighting | "gone" | null {
  const w = liveWalk(run.agentId);
  if (!w) return null;
  if (w.spaceId !== run.spaceId) return "gone";
  return { tick, cell: { x: w.x, y: w.y }, idle: w.idle, actionId: w.actionId, destination: w.destination ? { x: w.destination.x, y: w.destination.y } : null };
}

/**
 * Whether a real run's agent stands on its mark under its placement yet. Its
 * placement walks it there; until then the cue only waits.
 */
function arrival(run: Run): "ready" | "waiting" | { failed: string } {
  const pr = placementRuns().find((r) => r.id === run.placementId);
  if (!pr) return { failed: "Its placement was released." };
  const row = pr.agents.find((a) => a.agentId === run.agentId);
  if (!row) return { failed: "It has no tile in its placement." };
  if (row.state === "failed" || row.state === "left") return { failed: row.note ?? "It left its placement." };
  if (row.state === "placed" && row.slot.x === run.slot.x && row.slot.y === run.slot.y) return "ready";
  // What holds it up, as its placement says — or only that it is on its way. A hold is written in the
  // run's log once, as it begins: agents once stood minutes short of their marks with nothing to say
  // why, the panel saying "Walking to its mark" all the while.
  const why = pr.held ?? row.note ?? null;
  const note = why ?? (row.state === "travelling" ? "Travelling to its mark." : "Walking to its mark.");
  if (why && why !== run.note) say(run, why);
  run.note = note;
  return "waiting";
}

/* ---------- The stand-in agent of a rehearsal ---------- */

const draw = (g: Ghost): number => ((g.seed = (g.seed * 1664525 + 1013904223) >>> 0) / 4294967296);

/**
 * A shortest way from one tile to another, any one of them: at each tile, a
 * step to any neighbour one nearer. Every walk watched took a shortest way,
 * and which of several a plain move takes was never found — so the stand-in
 * takes them at random, which is the worst the game could do.
 */
function someShortestWay(g: Grid, from: Cell, to: Cell, ghost: Ghost): Cell[] {
  const d = stepsTo(g, to);
  const way: Cell[] = [];
  let c = from;
  for (let guard = 0; guard < 4_000 && (c.x !== to.x || c.y !== to.y); guard++) {
    const left = d[c.y * g.width + c.x];
    if (left <= 0) break;
    const nearer: Cell[] = [];
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const x = c.x + dx;
      const y = c.y + dy;
      if (x >= 0 && y >= 0 && x < g.width && y < g.height && d[y * g.width + x] === left - 1) nearer.push({ x, y });
    }
    if (!nearer.length) break;
    c = nearer[Math.floor(draw(ghost) * nearer.length)];
    way.push(c);
  }
  return way;
}

/** Walk the stand-in through every tick up to this one, as the game would have: orders that had arrived, then a step. */
function ghostSight(run: Run, tick: number): Sighting {
  const g = run.ghost!;
  for (let t = Math.max(g.tick + 1, tick - 20); t <= tick; t++) {
    const when = genOf(stage.clock, t);
    g.inbox.sort((a, b) => a.arrives - b.arrives);
    while (g.inbox.length && g.inbox[0].arrives <= when) {
      // In the order they arrived: the last to arrive is the one that stands.
      const o = g.inbox.shift()!;
      g.path = someShortestWay(run.map.grid, g.cell, o.cell, g);
      g.dest = o.cell;
      g.actionId = `rehearsal-${++g.seq}`;
    }
    if (g.path.length) g.cell = g.path.shift()!;
  }
  g.tick = tick;
  // As the feed shows a walk: there from its first step to the tile short of its last.
  const idle = g.path.length === 0;
  return { tick, cell: g.cell, idle, actionId: idle ? null : g.actionId, destination: idle ? null : g.dest };
}

/** An order to the stand-in: it arrives as one to the game would, give or take what the trip varies by. */
function ghostTake(run: Run, order: SentOrder): void {
  const g = run.ghost!;
  const trip = draw(g) < 0.05 ? 150 + draw(g) * 250 : (draw(g) - 0.5) * 100;
  g.inbox.push({ arrives: order.sentAt - g.offsetMs + trip, cell: order.cell });
}

/* ---------- Sending ---------- */

/** Whether a real run still has its agent: under its placement, and on this cue. */
const ours = (run: Run): boolean => ownerOf(run.agentId)?.id === run.placementId && cueHoldOf(run.agentId)?.cueId === run.id;

/** Why a real run's agent is no longer its placement's, when nothing holds it now. */
const TAKEN_BACK = "Taken out of its placement — by the Take back button, a switch turned on, or a move by hand.";

const ORDER_WORDS: Record<PlannedOrder["why"], string> = {
  start: "Start",
  on: "On",
  corner: "Round the corner",
  turn: "Turn",
  "catch-up": "Cut across",
  again: "Sent on again",
  stop: "Stop",
  tune: "Lesson",
};

/**
 * Send an order: to the game for a real run, to the stand-in for a rehearsal.
 * The one place an order leaves from.
 */
function fire(run: Run, order: PlannedOrder): void {
  clearPending(run);
  if (run.endedAtMs !== null) return;
  // Taken from its placement since the order was planned: the next tick ends the run.
  if (!run.rehearsal && !ours(run)) return;
  // The feed has stopped or fallen behind since: what the order was planned on is no longer
  // the present. Nothing is sent blind — the next tick plans afresh.
  if (!run.rehearsal && !isLive()) {
    say(run, `${ORDER_WORDS[order.why]} held back: the live feed is behind.`);
    return;
  }
  // A live event's lock: the game takes no walk then. Held back like the above, and the next tick plans afresh.
  // From the last look, kept fresh beside the run: no read may stand between the order and the game, or orders
  // fired 650 ms apart could land out of turn, and the clock would learn the wait as the game's lag.
  if (!run.rehearsal && !run.ghost && lockedLastSeen(run.agentId, 3_000)) {
    sayOnce(run, `Orders held back. ${HELD_TEXT}`);
    return;
  }
  const unsafe = run.rehearsal || run.ghost ? null : heldAction(run.agentId, "move_to");
  if (unsafe) {
    sayOnce(run, `Orders held back. ${unsafe}`);
    return;
  }
  const so = sent(run.conductor, order, Date.now());
  run.stats.orders += 1;
  if (order.why === "tune") run.stats.lessons += 1;
  say(run, `${ORDER_WORDS[order.why]} → ${order.cell.x},${order.cell.y}${order.exact ? `, for tick ${order.tick}` : ""}`);
  if (run.ghost) {
    ghostTake(run, so);
    return;
  }
  const refused = (why: string) => {
    orderFailed(run.conductor, so);
    run.stats.lost += 1;
    say(run, `Refused: ${why}`);
    if (++run.refusals >= 3) end(run, "failed", `Its orders are being refused — ${why}`);
  };
  void submitAction(
    run.agentId,
    { kind: "move_to", destination: { spaceId: run.spaceId, x: order.cell.x, y: order.cell.y } },
    { confirm: false },
  ).catch((err) => refused(err instanceof Error ? err.message : "The order did not go."));
  watchRefusals(run);
}

/** Each run's watch on its agent's events: until when it keeps looking, a few seconds past the latest order. */
const refusalWatch = shared("stage-refusal-watch", () => new Map<string, { untilMs: number }>());
const WATCH_PAST_ORDER_MS = 4_000;

/**
 * The game's refusals of a run's walks, from the agent's event log. Sent unconfirmed, a refused order only ever
 * looked lost, and the run sent it again forever (before 2026-12-01). The game keeps a refusal for about half a
 * second, so the events are looked at four or five times a second while orders go and for a few seconds after
 * (nextLookMs); one look 2.5 s after an order, as before 2026-12-17, saw almost none. Lines from before the run's
 * watch began are told apart by the game's tick, never this PC's clock. A refusal names no order, so it is counted
 * against the run, not one order: three end it, with the game's reason.
 */
function watchRefusals(run: Run): void {
  const watch = refusalWatch.get(run.id);
  const untilMs = Date.now() + WATCH_PAST_ORDER_MS;
  if (watch) {
    watch.untilMs = untilMs;
    return;
  }
  const mine = { untilMs };
  refusalWatch.set(run.id, mine);
  void (async () => {
    try {
      // Read as the first order leaves: its refusal cannot be in the game's events yet.
      const mark = await markEvents(run.agentId);
      const startedAt = Date.now();
      while (run.endedAtMs === null && Date.now() < mine.untilMs) {
        await new Promise((r) => setTimeout(r, nextLookMs(Date.now() - startedAt)));
        for (const e of (await lookAtEvents(run.agentId, mark)) ?? []) {
          const p = e.payload ?? {};
          if (p.kind !== "action_failed" || p.actionKind !== "move_to") continue;
          if (typeof p.agentId === "string" && p.agentId !== run.agentId) continue;
          const why = String(p.reason ?? "refused, with no reason given");
          run.stats.lost += 1;
          say(run, `Refused: ${why}`);
          if (++run.refusals >= 3 && run.endedAtMs === null) end(run, "failed", `Its orders are being refused — ${why}`);
        }
      }
    } finally {
      refusalWatch.delete(run.id);
    }
  })();
}

function onTimer(runId: string, seq: number): void {
  const run = stage.runs.get(runId);
  if (!run || run.seq !== seq || !run.pending) return;
  fire(run, run.pending.order);
}

/**
 * An order due now is sent; one due within a few seconds waits for its moment,
 * in place of any that waited before. One further off is planned again at a
 * later tick, when the clock knows more.
 */
function schedule(run: Run, order: PlannedOrder, now: number): void {
  if (order.sendAt <= now + 2) return fire(run, order);
  if (order.sendAt - now > ARM_AHEAD_MS) return;
  clearPending(run);
  const seq = ++run.seq;
  const id = run.id;
  const timer = setTimeout(() => hook.timer(id, seq), Math.max(0, order.sendAt - Date.now()));
  timer.unref?.();
  run.pending = { order, timer };
}

function stepRun(run: Run, tick: number, consecutive: boolean, now: number): void {
  const c = run.conductor;
  if (!run.rehearsal) {
    const owner = ownerOf(run.agentId);
    if (owner?.id !== run.placementId) return end(run, "stopped", owner ? `Taken by “${owner.name}”.` : TAKEN_BACK);
    if (!run.ready) {
      // On the way to its mark: nothing is sent; the plan keeps to what sets it off.
      retime(run, now);
      const got = arrival(run);
      if (typeof got === "object") return end(run, "failed", got.failed);
      if (got === "waiting") {
        if (run.cue.start.kind === "time" && run.decided && sendAtFor(run.clock, c.plan.startTick) - now < MARK_BY_MS) {
          return end(run, "failed", `It was not on its mark by ${run.cue.start.at}.`);
        }
        return;
      }
      run.ready = true;
      run.note = null;
      holdForCue(run.agentId, { cueId: run.id, placementId: run.placementId, doing: cueLine(run.cue) });
      say(run, `On its mark at ${run.slot.x},${run.slot.y}.`);
      return;
    }
    if (!ours(run)) {
      const owner = ownerOf(run.agentId);
      return end(run, "stopped", !owner ? TAKEN_BACK : owner.id !== run.placementId ? `Taken by “${owner.name}”.` : "Its placement let it go.");
    }
  }
  retime(run, now);

  const sight = run.ghost ? ghostSight(run, tick) : realSight(run, tick);
  if (sight === "gone") return end(run, "failed", "It left the space.");
  if (!sight) {
    if (++run.unseen > 20) end(run, "failed", "It is not on the live map.");
    return;
  }
  run.unseen = 0;

  const landed = observe(c, run.map, sight, now, consecutive);
  if (landed && landed.landed !== null) {
    noteLanding(run.clock, landed.sentAt, landed.landed);
    if (!run.rehearsal) saveClockSoon();
    run.refusals = 0;
    if (landed.exact && landed.why !== "tune") {
      run.stats.exact += 1;
      if (landed.landed === landed.tick) run.stats.exactHit += 1;
      else say(run, `${ORDER_WORDS[landed.why]} meant for tick ${landed.tick} landed on ${landed.landed}.`);
    }
  }
  run.stats.lost = c.orders.filter((o) => o.fate === "lost").length;

  // How it is keeping to its plan, counted once it is walking.
  if (c.state === "walking" && c.target !== null && tick >= c.plan.startTick) {
    if (c.behind <= -1) run.stats.early += 1;
    else if (c.behind < 1) run.stats.on += 1;
    else if (c.behind < 2) run.stats.late1 += 1;
    else run.stats.late2 += 1;
  }
  // …and to the patrol it follows: tiles along its lap behind it.
  const mover = run.moverName ? stage.movers.get(run.moverName) : null;
  if (run.cue.start.kind === "pass" && mover?.table && c.seen) {
    const n = mover.lap.cells.length;
    let gap = stepsAlong(mover.lap, onLap(mover.lap, c.plan.from + c.seen.steps), indexAt(mover.lap, mover.table, sight.tick));
    if (mover.lap.loop && gap > n / 2) gap -= n;
    run.gap = gap;
  }

  if (c.state === "arrived") return end(run, run.stopping ? "stopped" : "done", run.stopping ? "Stopped where it was." : null);
  if (c.state === "lost") return end(run, "failed", c.note ?? "It lost its way.");
  run.note = c.note;
  // A pass not yet in reach, or a press's group not all on their marks: lessons only, nothing more.
  const options = optionsBeforeStart(run);
  if (c.target === null && (!run.decided || startTickFor(run, now) === null)) {
    const next = decide(c, run.map, run.clock, now, options);
    if (next?.why === "tune") schedule(run, next, now);
    return;
  }
  const next = decide(c, run.map, run.clock, now, options);
  if (next) schedule(run, next, now);
}

/**
 * Cues started by one press set off together: once every one still going is
 * on its mark, they are all given the same first tick — a little way ahead,
 * further while the timing is unsure, so there is room for a lesson.
 */
function settleGroups(now: number): void {
  const groups = new Map<string, Run[]>();
  for (const r of stage.runs.values()) {
    if (!r.group || r.decided || r.endedAtMs !== null) continue;
    groups.set(r.group, [...(groups.get(r.group) ?? []), r]);
  }
  for (const members of groups.values()) {
    if (!members.every((r) => r.ready)) continue;
    const clock = members[0].clock;
    const unsure = clock.spanMs > (CONDUCT.tuneToMs ?? Infinity);
    const tick = landingTick(clock, now + (unsure ? HAND_LEAD_UNSURE_MS : HAND_LEAD_MS));
    for (const r of members) {
      r.decided = true;
      r.conductor.plan = { ...r.conductor.plan, startTick: tick };
      say(r, members.length > 1 ? `All ${members.length} on their marks: first step on tick ${tick}.` : `First step on tick ${tick}.`);
    }
  }
}

/* ---------- Starting and stopping ---------- */

/**
 * Set a placement's cues going — all of them, or the ones named. For real, the
 * placement is sent first if it is not already running, and each cue waits for
 * its agent to stand on its mark; as a rehearsal, a stand-in starts from the
 * mark and nobody is moved. Cues set off by a press start on one tick, once
 * all of them are on their marks.
 */
export async function startCues(placementId: string, { cueIds, rehearse = false }: { cueIds?: string[]; rehearse?: boolean } = {}): Promise<RunView[]> {
  listen();
  const placement = await getPlacement(placementId);
  if (!placement) throw new Error("No such placement.");
  const cues = (placement.cues ?? []).filter((c) => !cueIds || cueIds.includes(c.id));
  if (!cues.length) throw new Error("There is no cue to run. Give an agent one, and save.");
  const ground = await loadGround(placement.spaceId);
  if (!ground) throw new Error("That space has no map.");
  if (!isLive() || stage.clock.ticks.length < 6) {
    // Asked for with nothing watching: start the feed, so the next press finds it.
    holdLive()();
    throw new Error("The live feed is still connecting — try again in a few seconds.");
  }

  // Every cue checked before any is started, so a press starts all of them or none.
  const now = Date.now();
  const made: Run[] = [];
  const group = cues.some((c) => c.start.kind === "hand") ? `group-${now.toString(36)}` : null;
  for (const cue of cues) {
    const slot = placement.slots.find((sl) => sl.agentId === cue.agentId);
    const name = (await resolveAgentName(cue.agentId).catch(() => ({ name: cue.agentId }))).name;
    if (!slot) throw new Error(`${name} has no tile in this placement.`);
    const was = stage.runs.get(cue.id);
    if (was && was.endedAtMs === null) throw new Error(`${name}'s cue is already running${was.rehearsal ? " as a rehearsal" : ""}. Stop it first.`);
    if (!rehearse) {
      const other = liveRunOf(cue.agentId);
      if (other) throw new Error(`${name} is already on a cue: ${cueLine(other.cue)}. Stop it first.`);
    }
    const path = await resolvePath(cue, placement.spaceId, ground);
    const places = indicesOf(path.lap, { x: slot.x, y: slot.y });
    if (!places.length) throw new Error(`${name}'s tile is not on ${path.name}'s path. Move it onto the path, and save.`);
    const from = places[Math.min(cue.pass, places.length - 1)];
    const n = path.lap.cells.length;
    const steps = path.lap.loop ? (cue.laps === null ? null : cue.laps * n) : n - 1 - from;
    if (steps !== null && steps < 1) throw new Error(`${name}'s tile is the end of ${path.name}: there is nowhere to walk.`);
    if (cue.start.kind === "pass") {
      const mover = stage.movers.get(path.moverName ?? "");
      if (!mover?.table) throw new Error(`Still finding where ${path.name} is on its path — try again in a few seconds.`);
    }

    // A rehearsal learns the timing on a copy of the clock, against a stand-in that takes the
    // clock's present reckoning as true: nothing it sees is mistaken for the game's.
    const clock: TickClock = rehearse
      ? { ticks: stage.clock.ticks, landings: [...stage.clock.landings], offsetMs: stage.clock.offsetMs, spanMs: stage.clock.spanMs }
      : stage.clock;
    const run: Run = {
      id: cue.id,
      cue,
      placementId,
      placementName: placement.name,
      solo: placement.solo === true,
      spaceId: placement.spaceId,
      agentId: cue.agentId,
      agentName: name,
      rehearsal: rehearse,
      pathKey: path.key,
      pathName: path.name,
      moverName: path.moverName,
      lap: path.lap,
      map: path.map,
      slot: { x: slot.x, y: slot.y },
      conductor: newConductor({ from, startTick: UNDECIDED, steps, ...(path.lap.holds?.some((h) => h > 0) ? { holds: path.lap.holds } : {}) }),
      clock,
      options: { ...CONDUCT, tiles: cue.tiles },
      startedAtMs: now,
      endedAtMs: null,
      atMs: cue.start.kind === "time" ? nextAt(cue.start.at, now) : null,
      ready: rehearse,
      group: cue.start.kind === "hand" ? group : null,
      decided: cue.start.kind !== "hand",
      pending: null,
      seq: 0,
      ghost: rehearse
        ? { tick: stage.tick, cell: { x: slot.x, y: slot.y }, path: [], dest: null, actionId: null, seq: 0, inbox: [], offsetMs: stage.clock.offsetMs, seed: (now ^ (made.length * 2654435761)) >>> 0 }
        : null,
      hold: null,
      stopping: false,
      outcome: null,
      note: null,
      unseen: 0,
      refusals: 0,
      stats: { orders: 0, lessons: 0, exact: 0, exactHit: 0, lost: 0, on: 0, late1: 0, late2: 0, early: 0 },
      gap: null,
      log: [],
    };
    if (cue.start.kind !== "hand") {
      const tick = startTickFor(run, now);
      if (tick === null) throw new Error(`${name}'s cue has nothing to start it just now — ${path.name} has already passed the end of its path.`);
      run.conductor.plan = { ...run.conductor.plan, startTick: tick };
    }
    made.push(run);
  }

  // For real: the placement holds them on their marks, and walks them there first if need be.
  if (!rehearse && !placementRuns().some((r) => r.id === placementId)) await startPlacement(placementId);
  if (!rehearse) {
    const live = placementRuns().find((r) => r.id === placementId);
    if (!live?.cueAware) throw new Error("This placement was sent before cues existed. Release it and send it again.");
    // Already running, it may no longer hold an agent of these cues — taken back by hand since, or
    // its way to its tile failed. Taken into it again, as a fresh start would take it.
    for (const run of made) await retake(placementId, run.agentId);
  }
  for (const run of made) {
    // The feed is held for as long as the run lasts.
    run.hold = holdLive();
    stage.runs.set(run.id, run);
    say(run, `${run.rehearsal ? "Rehearsal" : "Cue"} set: ${cueLine(run.cue)}.`);
  }
  // A rehearsal's group is on its marks at once.
  settleGroups(now);
  return made.map(viewOf);
}

/**
 * Stop a cue: walking, it is sent to a tile a few on and ends there; not yet
 * started, it simply ends. Its placement then has it again.
 */
export function stopCue(runId: string): RunView | null {
  const run = stage.runs.get(runId);
  if (!run) return null;
  if (run.endedAtMs !== null) return viewOf(run);
  const c = run.conductor;
  const order = c.target === null ? null : stopOrder(c, run.map, run.clock, Date.now(), run.options);
  if (!order) {
    end(run, "stopped", !run.ready ? "Stopped before it reached its mark." : c.aside ? "Stopped before it began, a step off its mark." : "Stopped before it began.");
    return viewOf(run);
  }
  run.stopping = true;
  fire(run, order);
  return viewOf(run);
}

/** Stop every cue of a placement. */
export function stopCuesOf(placementId: string): void {
  for (const run of stage.runs.values()) if (run.placementId === placementId && run.endedAtMs === null) stopCue(run.id);
}

/** Put an ended run away. */
export function clearCue(runId: string): void {
  const run = stage.runs.get(runId);
  if (run && run.endedAtMs !== null) stage.runs.delete(runId);
}

/* ---------- One agent, from its own Map tab ---------- */

/**
 * An agent's own plan, from its Map tab: held on a tile, and — given a cue —
 * walked from there along a path when the cue says. One press does it all:
 * the plan is saved, sent if it is not running (or its tile moved if it is),
 * and the cue set going. A walk already under way for this agent ends first.
 */
export async function soloGo(input: { agentId: string; spaceId: string; slot: Cell; cue?: unknown; rehearse?: boolean }): Promise<RunView[]> {
  listen();
  if (!input.rehearse) {
    for (const r of stage.runs.values()) {
      if (r.agentId === input.agentId && !r.rehearsal && r.endedAtMs === null) end(r, "stopped", "Replaced by a new plan from the Map.", { settle: false });
    }
  }
  const placement = await saveSolo({ agentId: input.agentId, spaceId: input.spaceId, slot: input.slot, cue: input.cue ?? null });
  const cue = placement.cues?.[0];
  if (!cue) {
    if (!input.rehearse) {
      if (!placementRuns().some((r) => r.id === placement.id)) await startPlacement(placement.id);
      else await retake(placement.id, input.agentId);
    }
    return [];
  }
  const old = stage.runs.get(cue.id);
  if (old && old.endedAtMs !== null) stage.runs.delete(cue.id);
  return startCues(placement.id, { cueIds: [cue.id], rehearse: input.rehearse === true });
}

/** Let an agent's own plan go: given back as it was, or to stay where it stands. */
export async function soloRelease(agentId: string, { here = false }: { here?: boolean } = {}): Promise<string | null> {
  for (const r of stage.runs.values()) {
    if (r.agentId === agentId && !r.rehearsal && r.endedAtMs === null && r.solo) end(r, "stopped", "Let go from the Map.", { settle: false });
  }
  return releasePlacement(soloIdOf(agentId), { here });
}

/* ---------- What the page is told ---------- */

export interface RunView {
  id: string;
  placementId: string;
  solo: boolean;
  agentId: string;
  agentName: string;
  pathKey: string;
  pathName: string;
  rehearsal: boolean;
  state: CueState;
  note: string | null;
  then: CueThen;
  /** Its mark, the lap index it starts from, the tick its first step lands on, and how many steps it walks (null: until stopped). */
  slot: Cell;
  from: number;
  startTick: number | null;
  steps: number | null;
  /** About when that tick is, by this machine's clock; null while it waits for others to reach their marks. */
  startsAtMs: number | null;
  /** Where it was last seen: its tile, how far along, and on which tick. */
  at: { x: number; y: number; steps: number; tick: number } | null;
  /** The tile it was last sent to. */
  to: Cell | null;
  /** Ticks behind its plan at the last sight; less than nothing when ahead. */
  behind: number;
  /** Tiles behind the path's patrol at the last sight. */
  gap: number | null;
  orders: number;
  lessons: number;
  /** Orders that had to land on one tick, and how many did. */
  exact: number;
  exactHit: number;
  lost: number;
  /** Ticks walked: on its plan, one late, later still, and ahead. */
  ticks: { on: number; late1: number; late2: number; early: number };
  startedAtMs: number;
  endedAtMs: number | null;
  log: { atMs: number; text: string }[];
}

function viewOf(run: Run): RunView {
  const c = run.conductor;
  const tuning = c.target === null && (c.aside || c.orders.some((o) => o.why === "tune" && o.fate === "sent"));
  const state: CueState =
    run.outcome ?? (run.stopping ? "stopping" : !run.ready ? "arriving" : c.target === null ? (tuning ? "tuning" : "waiting") : "walking");
  const decided = run.decided && c.plan.startTick !== UNDECIDED;
  return {
    id: run.id,
    placementId: run.placementId,
    solo: run.solo,
    agentId: run.agentId,
    agentName: run.agentName,
    pathKey: run.pathKey,
    pathName: run.pathName,
    rehearsal: run.rehearsal,
    state,
    note: run.note,
    then: run.cue.then,
    slot: run.slot,
    from: c.plan.from,
    startTick: decided ? c.plan.startTick : null,
    steps: c.plan.steps,
    startsAtMs: decided ? Math.round(sendAtFor(run.clock, c.plan.startTick + 1, 0)) : null,
    at: c.cell && c.seen ? { x: c.cell.x, y: c.cell.y, steps: c.seen.steps, tick: c.seen.tick } : null,
    to: c.target === null ? null : planCell(run.map, c.plan, c.target),
    behind: c.target === null ? 0 : Math.round(c.behind),
    gap: run.cue.start.kind === "pass" && c.target !== null ? run.gap : null,
    orders: run.stats.orders,
    lessons: run.stats.lessons,
    exact: run.stats.exact,
    exactHit: run.stats.exactHit,
    lost: run.stats.lost,
    ticks: { on: run.stats.on, late1: run.stats.late1, late2: run.stats.late2, early: run.stats.early },
    startedAtMs: run.startedAtMs,
    endedAtMs: run.endedAtMs,
    log: run.log.slice(-14),
  };
}

export interface PathView {
  /** "patrol:guinea-pig", "route:<id>": what a cue names it by. */
  key: string;
  kind: "patrol" | "route";
  /** The patrol's name, or the route's id. */
  id: string;
  name: string;
  /** The game's word for the patrol's NPC — animal — or null for a route. */
  npcKind: string | null;
  loop: boolean;
  /** Every tile of the lap in order, as x,y pairs run together. */
  cells: number[];
  /** Where each waypoint falls on it. */
  stops: number[];
  /** A route's points as drawn, for changing it. */
  waypoints: Cell[] | null;
  updatedAtMs: number | null;
  /** Its stands, one a tile, where it has any: ticks held on a tile before the next step. */
  holds: number[] | null;
  /** A drawn route's waits at its points and paces of its legs, as drawn. */
  waits: number[] | null;
  paces: number[] | null;
}

/** The paths of a space: each patrol's lap, then each route drawn on it, tile by tile. */
export async function stagePaths(spaceId: string): Promise<PathView[]> {
  listen();
  const ground = await loadGround(spaceId).catch(() => null);
  const patrols: PathView[] = [...stage.movers.values()]
    .filter((m) => m.spaceId === spaceId)
    .map((m) => ({
      key: `patrol:${m.name}`,
      kind: "patrol" as const,
      id: m.name,
      name: m.name,
      npcKind: m.kind,
      loop: m.lap.loop,
      cells: m.lap.cells.flatMap((c) => [c.x, c.y]),
      stops: m.lap.stops,
      waypoints: null,
      updatedAtMs: null,
      holds: null,
      waits: null,
      paces: null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const routes: PathView[] = [];
  if (ground) {
    for (const r of await listRoutes(spaceId)) {
      const got = routeLapOf(r, ground);
      if (!got) continue;
      routes.push({
        key: `route:${r.id}`,
        kind: "route",
        id: r.id,
        name: r.name,
        npcKind: null,
        loop: got.lap.loop,
        cells: got.lap.cells.flatMap((c) => [c.x, c.y]),
        stops: got.lap.stops,
        waypoints: r.waypoints,
        updatedAtMs: r.updatedAtMs,
        holds: got.lap.holds?.some((h) => h > 0) ? got.lap.holds : null,
        waits: r.waits ?? null,
        paces: r.paces ?? null,
      });
    }
  }
  return [...patrols, ...routes];
}

export interface StageView {
  clock: {
    /** The feed's latest tick and the game's time for it. */
    tick: number;
    generatedAt: number;
    /** A tick's length lately. */
    periodMs: number;
    /** How far behind the game the feed lands. */
    lagMs: number;
    /** The game's tick now, as near as it can be reckoned, and this machine's time for "now". */
    nowTick: number;
    nowMs: number;
    /** How closely the timing of an order is known, and from how many orders seen to land. */
    spanMs: number;
    lessons: number;
    live: boolean;
  };
  /** Each patrol: the lap index it was at on the feed's latest tick; null while that is not known. */
  movers: { name: string; index: number | null; x: number; y: number; paths: number }[];
  runs: RunView[];
}

/** The stage as it stands this tick, for one space — and any cue of one agent, wherever it is. */
export function stageView(spaceId: string, agentId?: string): StageView {
  listen();
  const c = stage.clock;
  const last = lastTick(c);
  const now = Date.now();
  return {
    clock: {
      tick: last?.tick ?? 0,
      generatedAt: last?.gen ?? 0,
      periodMs: Math.round(periodMs(c) * 10) / 10,
      lagMs: Math.round(liveLagMs()),
      nowTick: last ? Math.round(tickAtTime(c, now) * 100) / 100 : 0,
      nowMs: now,
      spanMs: Math.round(c.spanMs),
      lessons: c.landings.length,
      live: isLive(),
    },
    movers: [...stage.movers.values()]
      .filter((m) => m.spaceId === spaceId)
      .map((m) => ({
        name: m.name,
        index: m.table && last ? indexAt(m.lap, m.table, last.tick) : null,
        x: m.cell.x,
        y: m.cell.y,
        paths: m.lap.cells.length,
      })),
    runs: [...stage.runs.values()].filter((r) => r.spaceId === spaceId || (agentId && r.agentId === agentId)).map(viewOf),
  };
}

hook.tick = onTick;
hook.timer = onTimer;
