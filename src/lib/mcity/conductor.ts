import { cellAt, onLap, type Lap } from "./paths";
import { isOpen, type Cell, type Grid } from "./routing";
import { genOf, landingTick, probeTick, sendAtFor, type TickClock } from "./tickclock";

/**
 * Walking an agent along a lap on a timetable: on this tile at this tick, and
 * the next tile the tick after — which is how it keeps a tile behind a patrol,
 * walks a route at a set time, or arrives somewhere on a chosen tick.
 *
 * What it has to work with, all of it measured (see paths.ts, tickclock.ts):
 *
 * - An agent ordered to a tile walks there a tile a tick, by a shortest way,
 *   its first step on the tick the order takes effect. Which shortest way,
 *   where there are several, cannot be told ahead for a plain move.
 * - A new order replaces the walk under way, from the tile the agent is on.
 * - What is seen of the game is two seconds old, and an agent is as fast as
 *   a patrol: a tick lost is a tile of distance never won back by walking.
 *
 * So it never waits to see the agent arrive before sending it on. It orders
 * a tile ahead on the lap, and a further one before the first is reached.
 * Three kinds of stretch decide how far ahead, and how the order is timed:
 *
 * - Where the lap is the only shortest way to a tile from wherever the agent
 *   may be when the order lands, the order walks the lap's own tiles and can
 *   land a couple of ticks early or late. Most of a lap is like this.
 * - Where the game could round a corner two ways of equal length, either way
 *   it reaches the tile beyond on the lap's own tick. The order is sent just
 *   before the corner, so only the corner itself may be walked on the other
 *   side of the street.
 * - Where the lap goes the long way round — an order landing early would cut
 *   across and arrive too soon — the agent is sent to the last tile before,
 *   and the order onward is timed to land on the very tick after it gets
 *   there. Those few orders, and the first, must hit their half-second.
 *
 * The cut that must be avoided is also how lost ground is made up: behind by
 * as much as a cut saves, the order onward is let land early. Ahead of its
 * plan, it is held on a tile for the ticks it is ahead by.
 *
 * Plain functions over plain data: the server runs it against the game, and a
 * simulation against a model of it.
 */

/* ---------- The ground, as walking distances ---------- */

/**
 * Steps on foot from every tile of a space to one tile, -1 where there is no
 * way — and the tiles it reached, nearest first, which is the order to count
 * shortest ways in.
 */
function spread(g: Grid, to: Cell): { d: Int16Array; reached: Int32Array; count: number } {
  const { width, height } = g;
  const d = new Int16Array(width * height).fill(-1);
  const queue = new Int32Array(width * height);
  if (!isOpen(g, to.x, to.y)) return { d, reached: queue, count: 0 };
  let head = 0;
  let tail = 0;
  const start = to.y * width + to.x;
  d[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const c = queue[head++];
    const x = c % width;
    const y = (c - x) / width;
    const next = d[c] + 1;
    if (x + 1 < width && d[c + 1] < 0 && isOpen(g, x + 1, y)) (d[c + 1] = next), (queue[tail++] = c + 1);
    if (x > 0 && d[c - 1] < 0 && isOpen(g, x - 1, y)) (d[c - 1] = next), (queue[tail++] = c - 1);
    if (y + 1 < height && d[c + width] < 0 && isOpen(g, x, y + 1)) (d[c + width] = next), (queue[tail++] = c + width);
    if (y > 0 && d[c - width] < 0 && isOpen(g, x, y - 1)) (d[c - width] = next), (queue[tail++] = c - width);
  }
  return { d, reached: queue, count: tail };
}

/** Steps on foot from every tile of a space to one tile; -1 where there is no way. */
export const stepsTo = (g: Grid, to: Cell): Int16Array => spread(g, to).d;

/** A lap with the walking distance between every two of its tiles — what tells a shortest way from the long way round. */
export interface LapMap {
  lap: Lap;
  grid: Grid;
  n: number;
  /** Steps on foot from lap tile i to lap tile j, at [i * n + j]. */
  between: Int16Array;
  /** Whether only one shortest way leads from tile i to tile j, at [i * n + j]. */
  only: Uint8Array;
  /** Distances to a few lap tiles from everywhere, kept for placing an agent that is off the lap. */
  fields: Map<number, Int16Array>;
}

export function mapLap(g: Grid, lap: Lap): LapMap {
  const n = lap.cells.length;
  const between = new Int16Array(n * n);
  const only = new Uint8Array(n * n);
  const at = (c: Cell) => c.y * g.width + c.x;
  const ways = new Uint8Array(g.width * g.height);
  for (let j = 0; j < n; j++) {
    const { d, reached, count } = spread(g, lap.cells[j]);
    waysTo(g, d, reached, count, ways);
    for (let i = 0; i < n; i++) {
      between[i * n + j] = d[at(lap.cells[i])];
      only[i * n + j] = ways[at(lap.cells[i])] === 1 ? 1 : 0;
    }
  }
  return { lap, grid: g, n, between, only, fields: new Map() };
}

/**
 * For each tile reached, whether one shortest way leads on to the tile `d`
 * measures to, or more than one (1 or 2), written into `ways`. Counted
 * nearest first, so every tile a step nearer has been counted already.
 */
function waysTo(g: Grid, d: Int16Array, reached: Int32Array, count: number, ways: Uint8Array): void {
  const { width } = g;
  for (let k = 0; k < count; k++) {
    const c = reached[k];
    if (d[c] === 0) {
      ways[c] = 1;
      continue;
    }
    const x = c % width;
    const nearer = d[c] - 1;
    let sum = 0;
    if (x + 1 < width && d[c + 1] === nearer) sum += ways[c + 1];
    if (x > 0 && d[c - 1] === nearer) sum += ways[c - 1];
    if (c + width < d.length && d[c + width] === nearer) sum += ways[c + width];
    if (c >= width && d[c - width] === nearer) sum += ways[c - width];
    ways[c] = Math.min(2, sum);
  }
}

/** Steps on foot from any tile to lap tile `j`. */
function stepsToLapTile(m: LapMap, from: Cell, j: number): number {
  const k = onLap(m.lap, j);
  let field = m.fields.get(k);
  if (!field) {
    field = stepsTo(m.grid, m.lap.cells[k]);
    // A handful is enough: an agent heads for one destination at a time.
    if (m.fields.size >= 6) m.fields.delete(m.fields.keys().next().value as number);
    m.fields.set(k, field);
  }
  return field[from.y * m.grid.width + from.x];
}

/* ---------- The plan ---------- */

/** A walk along the lap on a timetable. Places on it are counted in steps from where it starts. */
export interface WalkPlan {
  /** The lap index it stands on before its first step. */
  from: number;
  /** The tick its first step lands on. */
  startTick: number;
  /** How many steps it walks in all; null to walk on until told to stop. */
  steps: number | null;
  /**
   * A path's stands, one a lap tile (paths.ts `Lap.holds`) — a drawn route's
   * waits and paces: ticks it stands on a tile before stepping on. The stand
   * on its starting tile is in `startTick` already. Missing: a tile a tick,
   * never standing.
   */
  holds?: readonly number[];
}

/** Ticks it stands on the tile `s` steps along before stepping on; none on its starting tile, whose stand its start counts. */
export function holdOnStep(p: WalkPlan, s: number): number {
  if (!p.holds?.length || s < 1) return 0;
  const n = p.holds.length;
  return p.holds[(((p.from + s) % n) + n) % n] ?? 0;
}

/** The tick step `s` of a plan lands on: a tick a step, and the stands of the tiles stood on before it. */
export function landsAt(p: WalkPlan, s: number): number {
  let t = p.startTick + s - 1;
  if (p.holds?.length) for (let k = 1; k < s; k++) t += holdOnStep(p, k);
  return t;
}

/** The first step at or after `s` that ends on a tile it must stand on; Infinity when none is within `within` steps. */
export function nextStand(p: WalkPlan, s: number, within = 400): number {
  if (!p.holds?.length) return Infinity;
  for (let k = Math.max(1, s); k < s + within; k++) if (holdOnStep(p, k) > 0) return k;
  return Infinity;
}

/** How many steps along the plan has it on a tick. */
export function planSteps(p: WalkPlan, tick: number): number {
  const total = p.steps ?? Infinity;
  if (!p.holds?.length) return Math.min(total, Math.max(0, tick - p.startTick + 1));
  // Step by step: each step takes a tick, and the tile it lands on keeps it for its stand.
  const e = tick - p.startTick + 1;
  let s = 0;
  let need = 1;
  while (s < total && e >= need) {
    s += 1;
    need += 1 + holdOnStep(p, s);
  }
  return s;
}

/** The tile `steps` along a plan. */
export const planCell = (m: LapMap, p: WalkPlan, steps: number): Cell => cellAt(m.lap, p.from + steps);

/**
 * How much shorter than the lap the walk on foot is, between two places on a
 * plan: nothing where the lap is a shortest way, and what a cut would save
 * where it is not. Past the end of an open path there is nothing to go to.
 */
function saves(m: LapMap, p: WalkPlan, a: number, b: number): number {
  const lap = m.lap;
  if (!lap.loop && (p.from + b >= m.n || p.from + a < 0)) return Infinity;
  const short = m.between[onLap(lap, p.from + a) * m.n + onLap(lap, p.from + b)];
  return short < 0 ? Infinity : b - a - short;
}

const onlyWay = (m: LapMap, p: WalkPlan, a: number, b: number): boolean => m.only[onLap(m.lap, p.from + a) * m.n + onLap(m.lap, p.from + b)] === 1;

export interface ConductOptions {
  /**
   * How closely it keeps to the lap's own tiles where the game could take
   * another way as short:
   * - "prefer": its own tiles wherever that is certain; a corner the game
   *   may round either way is rounded either way, on time.
   * - "exact": such a corner is handed over on its exact tick instead — its
   *   own tiles if the order lands right, a tick lost if it lands late.
   */
  tiles: "prefer" | "exact";
  /** Tiles the agent may be off from where it is thought to be when an order lands, either way. */
  slack: number;
  /** A further tile is ordered once this few steps are left to the one in hand. */
  refreshAt: number;
  /** The furthest ahead a tile is ever ordered. */
  horizon: number;
  /** An order that must hit its tick is planned once the tile it waits at is this near. */
  handoverWithin: number;
  /** How far into its half-second window an order that must hit its tick is aimed; half a tick when not set. */
  aimMs?: number;
  /**
   * While waiting to start, step aside and back to learn the timing, until
   * the clock's offset is known within this many ms. Nothing when not set.
   */
  tuneToMs?: number;
}

export const CONDUCT: ConductOptions = { tiles: "prefer", slack: 2, refreshAt: 8, horizon: 60, handoverWithin: 16, tuneToMs: 130 };

/** A step aside and the wait to see it land, at the feed's two seconds behind: what one lesson costs in time. */
const TUNE_STEP_MS = 3_600;

/**
 * Whether a tile `to` steps along is right to order from anywhere between
 * `lo` and `hi`: the lap a shortest way there (or shorter by no more than
 * `allow`, with ground to make up) and, when `sure`, the only one.
 */
function rightFrom(m: LapMap, p: WalkPlan, lo: number, hi: number, to: number, allow: number, sure: boolean): boolean {
  for (let i = lo; i <= hi; i++) {
    const s = saves(m, p, i, to);
    if (s < 0 || s > allow) return false;
    // A way that is shorter is a cut taken on purpose; one as long must be the only one to be sure of its tiles.
    if (sure && s === 0 && !onlyWay(m, p, i, to)) return false;
  }
  return true;
}

/**
 * The furthest tile ahead that is right to order from wherever the agent may
 * be when the order lands — anywhere from `early` steps short of `at` to
 * `late` past it. Null when nothing ahead is.
 */
function furthest(m: LapMap, p: WalkPlan, at: number, early: number, late: number, allow: number, sure: boolean, o: ConductOptions, cap = Infinity): number | null {
  // Never past a tile it must stand on: the walk ends there, and goes on at its tick.
  const total = Math.min(p.steps ?? Infinity, cap);
  const lo = Math.max(0, at - early);
  const hi = at + late;
  // No further than half a lap: beyond that "ahead" and "behind" on a loop are the same tiles.
  const reach = Math.min(o.horizon, Math.floor(m.n / 2) - late - 1);
  for (let j = Math.min(total, hi + reach); j > hi; j--) if (rightFrom(m, p, lo, hi, j, allow, sure)) return j;
  return null;
}

/* ---------- The conductor ---------- */

export interface PlannedOrder {
  /** Steps along the plan of the tile ordered. */
  steps: number;
  cell: Cell;
  /** When to send it, by our clock; now, when that has passed. */
  sendAt: number;
  /** The tick it is meant to take effect on. */
  tick: number;
  /** It must land on that tick, not merely about then. */
  exact: boolean;
  why: "start" | "on" | "corner" | "turn" | "catch-up" | "again" | "stop" | "tune";
}

export interface SentOrder extends PlannedOrder {
  sentAt: number;
  /** What became of it: on its way, seen to take effect, or never seen to. */
  fate: "sent" | "landed" | "lost";
  /** The tick it was seen to take effect on — known only when the tick before was seen too. */
  landed: number | null;
}

/** An order not seen to land in this long is taken as lost. */
const ORDER_LOST_MS = 6_000;
/**
 * …or once the feed is this many ticks past the tick it was meant for. Not a
 * lesson, though: that is sent while the timing is still unknown, and may
 * land a second or two from where it was aimed.
 */
const ORDER_LOST_TICKS = 3;
/** Orders that need not hit a tick are kept this far apart: more than a tick, so they cannot land out of turn. */
const ORDER_APART_MS = 650;

export interface Sighting {
  tick: number;
  cell: Cell;
  /** Doing nothing: no walk under way. */
  idle: boolean;
  /** The game's own id for what it is doing, to tell a new walk from the last. */
  actionId: string | null;
  /** Where that walk is headed, when it is one. */
  destination: Cell | null;
}

export interface Conductor {
  plan: WalkPlan;
  /** Steps along of the tile last ordered; null before the first order. */
  target: number | null;
  /** The orders sent, the latest last. */
  orders: SentOrder[];
  /** The last sight of it, and how many steps along it then was. */
  seen: { tick: number; steps: number; idle: boolean } | null;
  /** The tile it was last seen on. */
  cell: Cell | null;
  /** Ticks behind its plan at the last sight; less than nothing when ahead. */
  behind: number;
  /** Sights in a row of it standing short of its tile with no walk under way. */
  stalls: number;
  /** The game's id for the walk it was last seen on, to tell when a new one begins. */
  actionId: string | null;
  /** While learning the timing before the start: it was last sent a step aside from its starting tile. */
  aside: boolean;
  /**
   * The tile in hand it was last seen standing on, in steps along — so a
   * shove off it (another agent onto its tile, or one a row above or below)
   * is told from an order gone astray, and answered at once. Absent on a
   * conductor from before.
   */
  reached?: number | null;
  /** The tick the next lesson is aimed at the very moment of, once one is planned. */
  probe: number | null;
  state: "waiting" | "walking" | "arrived" | "lost";
  note: string | null;
}

export function newConductor(plan: WalkPlan): Conductor {
  return { plan, target: null, orders: [], seen: null, cell: null, behind: 0, stalls: 0, actionId: null, aside: false, probe: null, state: "waiting", note: null };
}

const sameCell = (a: Cell, b: Cell): boolean => a.x === b.x && a.y === b.y;

/** The tile a step aside goes to: the one before the start on the lap, or the one after on an open path that starts there. */
const asideSteps = (m: LapMap, p: WalkPlan): number => (m.lap.loop || p.from > 0 ? -1 : 1);

/** How many steps along it should be by a tick, going by its plan and how far behind it was last seen. */
function expectedSteps(c: Conductor, tick: number): number {
  if (c.target === null) return 0;
  return Math.max(0, Math.min(c.target, planSteps(c.plan, tick) - c.behind));
}

/**
 * Take in a sight of the agent from the feed, at `now` by our clock. Returns
 * the order this sight shows landing, if it shows one — for the clock to
 * learn from. `consecutive` says the tick before was seen too: only then is
 * the tick a walk first shows on the tick its order took effect.
 */
export function observe(c: Conductor, m: LapMap, s: Sighting, now: number, consecutive = true): SentOrder | null {
  const p = c.plan;
  let landed: SentOrder | null = null;
  const waiting = c.orders.filter((o) => o.fate === "sent");
  const was = c.cell;
  const stood = c.seen?.idle === true;
  let match: SentOrder | undefined;
  if (s.actionId && s.actionId !== c.actionId && s.destination) {
    // A walk not seen before, headed where an order sent it: that order took effect on this tick.
    match = waiting.find((o) => sameCell(o.cell, s.destination!));
  } else if (s.idle && stood && was && Math.abs(was.x - s.cell.x) + Math.abs(was.y - s.cell.y) === 1) {
    // A walk of one tile never shows as a walk: the step and the arrival are one tick, and the
    // feed has only the agent on its new tile with nothing under way (61 plain moves watched
    // 2026-11-17 — each showed as a walk for one tick fewer than it had tiles). So an order
    // for the tile next to where it stood is seen to land by the step alone: standing, then
    // standing a tile over.
    match = waiting.find((o) => sameCell(o.cell, s.cell));
  }
  if (match) {
    match.fate = "landed";
    match.landed = consecutive ? s.tick : null;
    // Any sent before it that never showed were overtaken by it.
    for (const o of waiting) if (o !== match && o.sentAt < match.sentAt) o.fate = "lost";
    if (consecutive) landed = match;
  }
  c.actionId = s.actionId;
  c.cell = s.cell;
  // An order the feed should have shown by now, and has not, never arrived. The walk is then
  // toward whatever the last order that did arrive said.
  let lost = false;
  for (const o of c.orders) {
    if (o.fate !== "sent") continue;
    if (now - o.sentAt > ORDER_LOST_MS || (o.why !== "tune" && s.tick >= o.tick + ORDER_LOST_TICKS)) {
      o.fate = "lost";
      lost = true;
    }
  }
  if (lost) standOn(c);

  if (c.target === null) {
    // Not started: it should be standing on its first tile — or a step aside, between lessons.
    // With no lesson on its way, where it stands is what is seen, whatever became of the last.
    const first = planCell(m, p, 0);
    c.seen = { tick: s.tick, steps: 0, idle: s.idle };
    const lessons = c.orders.filter((o) => o.why === "tune");
    if (!lessons.some((o) => o.fate === "sent")) c.aside = !sameCell(s.cell, first);
    c.note = c.aside && !lessons.length ? "Not on its starting tile — walking it there." : null;
    return landed;
  }

  // Which order it is walking on at this sight — two seconds old, so not always the last sent:
  // the one its walk is headed for, or, standing, the last seen to take effect. Measured against
  // an order not yet in force, an agent short of a turn would count as having cut it.
  const walk = c.orders.filter((x) => x.why !== "tune" && x.fate !== "lost");
  let active: SentOrder | null = null;
  if (s.destination) {
    for (const x of walk) if (sameCell(x.cell, s.destination)) active = x;
  }
  if (!active) for (const x of walk) if (x.fate === "landed") active = x;
  if (!active) {
    // The first order has not shown yet: it stands where it started.
    c.seen = { tick: s.tick, steps: 0, idle: s.idle };
    c.behind = planSteps(p, s.tick);
    c.note = null;
    return landed;
  }

  // How far along it is, in effect: by how far it still has to walk to that order's tile. On the
  // lap or a lane beside it, that many steps short of the tile is where it counts as being.
  const togo = stepsToLapTile(m, s.cell, p.from + active.steps);
  if (togo < 0) {
    c.state = "lost";
    c.note = "No way from where it is to the lap.";
    return landed;
  }
  const steps = active.steps - togo;
  c.seen = { tick: s.tick, steps, idle: s.idle };
  c.behind = planSteps(p, s.tick) - steps;
  c.state = p.steps !== null && steps >= p.steps ? "arrived" : "walking";
  // Standing short of the last tile ordered with nothing on its way: an order went astray.
  c.stalls = s.idle && steps < c.target && c.orders.every((x) => x.fate !== "sent") ? c.stalls + 1 : 0;
  if (s.idle && steps === c.target) c.reached = c.target;
  c.note = null;
  return landed;
}

/** With an order lost, the walk is toward whatever the last order that stands said. */
function standOn(c: Conductor): void {
  if (c.target === null) return;
  const stands = c.orders.filter((x) => x.why !== "tune" && x.fate !== "lost");
  c.target = stands.length ? stands[stands.length - 1].steps : null;
}

/** An order that never left — the game refused it, or the line was down: not waited for. */
export function orderFailed(c: Conductor, order: SentOrder): void {
  if (order.fate !== "sent") return;
  order.fate = "lost";
  if (order.why === "tune") {
    // The step aside or back was not taken: it stands where it stood.
    c.aside = !c.aside;
    return;
  }
  standOn(c);
}

/**
 * The next order, if one is due: to send now, or at a moment to come. Asked
 * again at every tick — the moment for an order that must hit its tick is
 * worked out afresh from the clock each time, which only gets better as the
 * tick comes near.
 */
export function decide(c: Conductor, m: LapMap, clock: TickClock, now: number, o: ConductOptions = CONDUCT): PlannedOrder | null {
  const p = c.plan;
  if (c.state === "arrived" || c.state === "lost") return null;
  const total = p.steps ?? Infinity;
  // Its own tiles are asked for wherever they can be had; where they cannot, on time comes first.
  const sure = true;
  const order = (steps: number, tick: number, exact: boolean, why: PlannedOrder["why"]): PlannedOrder => ({
    steps,
    cell: planCell(m, p, steps),
    sendAt: exact ? sendAtFor(clock, tick, o.aimMs) : now,
    tick,
    exact,
    why,
  });

  // The first order: from the tile it stands on, on the plan's own tick.
  if (c.target === null) {
    const startAt = sendAtFor(clock, p.startTick, o.aimMs);
    // One lesson at a time: the last must have shown, or been given up on, before the next.
    const settled = c.orders.every((x) => x.fate !== "sent");
    // A lesson is aimed at one tick's own moment, and kept to that tick from one asking to the
    // next: asked every tick, a moment worked out afresh each time could be put off for good.
    const lesson = (steps: number): PlannedOrder => {
      if (c.probe === null || genOf(clock, c.probe) + clock.offsetMs < now) c.probe = probeTick(clock, now + 300);
      return { steps, cell: planCell(m, p, steps), sendAt: genOf(clock, c.probe) + clock.offsetMs, tick: c.probe, exact: true, why: "tune" };
    };
    if (c.aside) {
      // Stepped aside, or shoved off its tile: back onto it, and that step is a lesson too — while there is time for
      // it to show. With the start nearer than that it sets off from where it stands, a tick off its plan and made up
      // on the way: on 2026-11-22 an agent, shoved off its tile again and again by a crowd at the crypto terminals, kept
      // being sent back onto it and set off a lap late.
      if (startAt - now > TUNE_STEP_MS) return settled ? lesson(0) : null;
    } else if (o.tuneToMs !== undefined && clock.spanMs > o.tuneToMs && settled && startAt - now > 2 * TUNE_STEP_MS + 1_500) {
      // Time to spare and the clock not yet sure of itself: a step aside, timed to teach it the most.
      return lesson(asideSteps(m, p));
    }
    const firstStand = nextStand(p, 1);
    const to = furthest(m, p, 0, 0, 0, 0, sure, o, firstStand) ?? furthest(m, p, 0, 0, 0, 0, false, o, firstStand);
    return to === null ? null : order(to, p.startTick, true, "start");
  }

  // The tick an order sent now would take effect on, and where that finds the agent.
  const lands = landingTick(clock, now);
  const at = expectedSteps(c, lands - 1);
  const left = c.target - at;
  if (at >= total) return null;
  // Two orders a moment apart can reach the game the wrong way round, and the earlier would stand.
  const lastSent = c.orders.length ? c.orders[c.orders.length - 1].sentAt : -Infinity;
  const tooSoon = now - lastSent < ORDER_APART_MS;

  // Shoved off the tile in hand after it got there — not an order astray, which takes three looks to be sure of:
  // back onto it at once, before the ticks it costs add up. Its onward order is then timed again from there.
  if (c.reached === c.target && c.seen?.idle && c.seen.steps < c.target && c.stalls >= 1 && !tooSoon) {
    c.reached = null;
    return order(c.target, lands, false, "again");
  }

  // It stopped short and nothing is on its way: send it on from where it stands.
  if (c.stalls >= 3 && c.seen && !tooSoon) {
    const to = furthest(m, p, c.seen.steps, 0, 0, Math.max(0, c.behind), false, o);
    return to === null ? null : order(to, lands, false, "again");
  }

  // Ground to make up is made up by a shorter way. A way round a block and the way across it
  // differ by an even count of tiles, always — so one tick behind is never made up by itself:
  // the cut that saves two is taken, which puts it one ahead, and it is held a tick at the
  // next tile it waits on. Never by more than that — and keeping to the path's own tiles, not
  // even that: a cut is only taken for the two whole ticks it saves.
  const whole = Math.max(0, Math.floor(c.behind));
  const allow = o.tiles === "exact" ? whole : 2 * Math.ceil(whole / 2);
  // Ahead of its plan: it is stopped a little way on, and sent on a tick or two late from there.
  const ahead = c.behind < 0;
  // …unless it is ahead by a cut it was sent to take, which counts from the moment the order is
  // in force though the corner cut is still some way off. That walk is left to finish: it is
  // held where it ends. Cut short here, the cut would never be taken.
  let inHand: SentOrder | null = null;
  for (const x of c.orders) if (x.why !== "tune" && x.fate !== "lost") inHand = x;
  const cutting = ahead && inHand?.why === "catch-up";
  const lo = Math.max(0, at - o.slack);
  const hi = at + o.slack;
  // A stand on the tile in hand: nothing further until it is time to leave it.
  const standing = holdOnStep(p, c.target) > 0;
  const capInHand = standing ? c.target : nextStand(p, c.target + 1);

  if (!ahead) {
    // More of the lap that is certain from here: order it, once the order in hand is nearly walked.
    const far = furthest(m, p, at, o.slack, o.slack, allow, sure, o, capInHand);
    if (far !== null && far > c.target) {
      if (left > o.refreshAt || tooSoon) return null;
      return order(far, lands, false, saves(m, p, at, far) > 0 ? "catch-up" : "on");
    }
  } else if (!cutting && left > o.slack + 4) {
    // Shorten the walk in hand to a tile just ahead; the order onward is then timed from there.
    const stopAt = at + o.slack + 3;
    if (stopAt < c.target && !tooSoon && rightFrom(m, p, lo, hi, stopAt, 0, false)) return order(stopAt, lands, false, "on");
  }

  // Nothing further is certain from where it may be. What it would be sent, standing on the tile in hand:
  if (left > o.handoverWithin || c.target >= total) return null;
  const capOn = nextStand(p, c.target + 1);
  const next = furthest(m, p, c.target, 0, 0, allow, sure, o, capOn) ?? furthest(m, p, c.target, 0, 0, allow, false, o, capOn);
  if (next === null || next <= c.target) return null;

  // A corner the game may round either way, but on time whichever: sent just short of it, so
  // only the corner itself may be walked off the lap's own tiles. Never off a stand: that has
  // to wait for its tick.
  if (!ahead && !standing && o.tiles !== "exact" && rightFrom(m, p, lo, hi, next, allow, false)) {
    if (left > o.slack + 3 || tooSoon) return null;
    return order(next, lands, false, "corner");
  }

  // The lap goes the long way round past this tile, or the plan stands on it (or it is ahead,
  // and held): the order onward has to find it standing there — sent to land on the tick its
  // plan has it leave that tile, however early it got there, or, running late, the tick after
  // it arrives. Counted from the plan and not from the last sight of it: a hold reckoned as
  // "so many ticks from now" is put off again at every asking, and the agent stands until it
  // is seen to be late.
  const arrives = lands - 1 + left;
  return order(next, Math.max(arrives + 1, landsAt(p, c.target + 1)), true, "turn");
}

/** Note an order as sent. */
export function sent(c: Conductor, order: PlannedOrder, sentAt: number): SentOrder {
  const s: SentOrder = { ...order, sentAt, fate: "sent", landed: null };
  c.orders.push(s);
  if (c.orders.length > 40) c.orders.splice(0, c.orders.length - 40);
  if (order.why === "tune") {
    // A lesson, not part of the walk: it only moves it off its tile, or back on.
    c.aside = order.steps !== 0;
    c.probe = null;
    return s;
  }
  c.target = order.steps;
  c.stalls = 0;
  if (c.state === "waiting") c.state = "walking";
  return s;
}

/**
 * An order that ends the walk a few tiles on from wherever it is: the nearest
 * tile ahead it cannot have passed by the time the order lands.
 */
export function stopOrder(c: Conductor, m: LapMap, clock: TickClock, now: number, o: ConductOptions = CONDUCT): PlannedOrder | null {
  if (c.target === null) return null;
  const lands = landingTick(clock, now);
  const at = expectedSteps(c, lands - 1);
  const to = Math.min(c.target, at + o.slack + 1);
  c.plan = { ...c.plan, steps: to };
  return { steps: to, cell: planCell(m, c.plan, to), sendAt: now, tick: lands, exact: false, why: "stop" };
}
