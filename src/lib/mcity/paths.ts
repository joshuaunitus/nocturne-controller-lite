import { isOpen, type Cell, type Grid } from "./routing";

/**
 * Paths: the exact tiles something walks, in order — and where on them it is
 * at any tick.
 *
 * The game publishes a patrolling NPC's waypoints (its `behavior`) and not the
 * steps between them. The steps were worked out by watching: on 2026-11-17
 * both of the city's patrols were tracked on the live feed (the directory
 * first, over 640 tiles; then here for 651 ticks each), and the search below
 * gave every tile of every lap. A patrol moves one tile every game tick and
 * never stops — not at a waypoint, and not for an agent standing in its way,
 * which it walks straight through. So a patrol's place on its lap is a matter
 * of counting ticks: where it is now says where it will be at any tick to
 * come.
 *
 * Plain functions over plain data, usable on the server or in the page.
 */

/**
 * The way the game walks from one tile to another, both ends included; null
 * when there is none on foot. An A* search as the game's own must be, to
 * have matched it step for step: it opens next the tile with the lowest
 * steps-so-far plus steps-to-go in a straight count, the earliest found of
 * equals, and looks down, up, right, then left.
 *
 * Unverified beyond what was watched: the game's pathfinder is not published.
 */
export function gameWay(g: Grid, from: Cell, to: Cell): Cell[] | null {
  const { width, height } = g;
  const size = width * height;
  if (!isOpen(g, from.x, from.y) || !isOpen(g, to.x, to.y)) return null;
  const start = from.y * width + from.x;
  const goal = to.y * width + to.x;
  const togo = (i: number) => Math.abs((i % width) - to.x) + Math.abs(Math.floor(i / width) - to.y);
  const steps = new Int32Array(size).fill(-1);
  const parent = new Int32Array(size).fill(-1);
  const closed = new Uint8Array(size);
  // Found tiles in the order found, so the first of equals is the earliest.
  const open: number[] = [start];
  steps[start] = 0;
  while (open.length) {
    let best = 0;
    let bestF = steps[open[0]] + togo(open[0]);
    for (let i = 1; i < open.length; i++) {
      const f = steps[open[i]] + togo(open[i]);
      if (f < bestF) {
        best = i;
        bestF = f;
      }
    }
    const c = open[best];
    open.splice(best, 1);
    if (c === goal) {
      const way: Cell[] = [];
      for (let i = c; i !== -1; i = parent[i]) way.push({ x: i % width, y: Math.floor(i / width) });
      return way.reverse();
    }
    closed[c] = 1;
    const x = c % width;
    const y = Math.floor(c / width);
    const around = [y + 1 < height ? c + width : -1, y > 0 ? c - width : -1, x + 1 < width ? c + 1 : -1, x > 0 ? c - 1 : -1];
    for (const n of around) {
      if (n < 0 || closed[n] || !isOpen(g, n % width, Math.floor(n / width))) continue;
      if (steps[n] < 0) {
        steps[n] = steps[c] + 1;
        parent[n] = c;
        open.push(n);
      } else if (steps[c] + 1 < steps[n]) {
        steps[n] = steps[c] + 1;
        parent[n] = c;
      }
    }
  }
  return null;
}

/** A path as walked: every tile in order. A loop's last tile leads back to its first. */
export interface Lap {
  cells: Cell[];
  loop: boolean;
  /** Where each waypoint it was made from falls on it: an index into `cells`. */
  stops: number[];
  /**
   * A path's stands — a drawn route's waits and paces (saved-routes.ts):
   * ticks spent on each tile before the next step, one a tile (0 or missing:
   * straight on). A wait is a stand; a slower pace is a run of them, a tile
   * every second or third tick.
   */
  holds?: number[];
}

/** Ticks a whole lap takes, its stands included. */
export const lapTicks = (lap: Lap): number => lap.cells.length + (lap.holds?.reduce((a, b) => a + b, 0) ?? 0);

/**
 * The lap a patrol walks through its waypoints, each leg the game's own way
 * from one to the next (and from the last back to the first, when it loops).
 * Null when a leg has no way on foot.
 */
export function lapThrough(g: Grid, waypoints: Cell[], loop: boolean): Lap | null {
  const n = waypoints.length;
  if (n < 2) return null;
  const cells: Cell[] = [];
  const stops: number[] = [];
  for (let i = 0; i < (loop ? n : n - 1); i++) {
    const leg = gameWay(g, waypoints[i], waypoints[(i + 1) % n]);
    if (!leg) return null;
    stops.push(cells.length);
    // The leg's last tile is the next leg's first.
    for (let k = 0; k < leg.length - 1; k++) cells.push(leg[k]);
  }
  if (!loop) {
    stops.push(cells.length);
    cells.push(waypoints[n - 1]);
  }
  return { cells, loop, stops };
}

const same = (a: Cell, b: Cell) => a.x === b.x && a.y === b.y;

/** An index brought onto the lap: wrapped round a loop, held at the ends of an open path. */
export function onLap(lap: Lap, i: number): number {
  const n = lap.cells.length;
  if (!n) return 0;
  if (lap.loop) return ((i % n) + n) % n;
  return Math.min(n - 1, Math.max(0, i));
}

export const cellAt = (lap: Lap, i: number): Cell => lap.cells[onLap(lap, i)];

/** Steps forward along the lap from index `from` to index `to`; on an open path, negative when `to` lies behind. */
export function stepsAlong(lap: Lap, from: number, to: number): number {
  const n = lap.cells.length;
  if (!lap.loop) return to - from;
  return (((to - from) % n) + n) % n;
}

/** Every place a tile falls on the lap — a lap can cross itself, or run back along the same road. */
export function indicesOf(lap: Lap, c: Cell): number[] {
  const out: number[] = [];
  lap.cells.forEach((p, i) => {
    if (same(p, c)) out.push(i);
  });
  return out;
}

/**
 * Where on the lap a tile is, for something last known at index `near`: the
 * place it falls that is the fewest steps on from there. With no `near`, the
 * first. Null when the tile is not on the lap.
 */
export function indexOn(lap: Lap, c: Cell, near?: number): number | null {
  const all = indicesOf(lap, c);
  if (!all.length) return null;
  if (near === undefined || all.length === 1) return all[0];
  let best = all[0];
  let bestSteps = Infinity;
  for (const i of all) {
    const s = lap.loop ? stepsAlong(lap, near, i) : Math.abs(i - near);
    if (s < bestSteps) {
      best = i;
      bestSteps = s;
    }
  }
  return best;
}

/**
 * When something keeps to a lap at a tile a tick: the index it was at on one
 * tick. Where it is on any other tick follows.
 */
export interface Timetable {
  tick: number;
  index: number;
}

export const indexAt = (lap: Lap, t: Timetable, tick: number): number => onLap(lap, t.index + (tick - t.tick));

/** The next tick, at or after `from`, on which it is at index `i`. Null on an open path it has already passed. */
export function tickAt(lap: Lap, t: Timetable, i: number, from: number): number | null {
  const now = indexAt(lap, t, from);
  if (lap.loop) return from + stepsAlong(lap, now, i);
  // Past the end of an open path it stands on its last tile.
  const raw = t.index + (from - t.tick);
  return i >= raw ? from + (i - raw) : null;
}

/**
 * A timetable from sightings: the tiles it was on at a run of ticks, oldest
 * first. Null until the sightings fit the lap at a tile a tick — it takes two
 * or three to tell which pass of a tile the lap makes twice, and a mover that
 * has stopped keeping to the lap fits nowhere.
 */
export function timetableFrom(lap: Lap, seen: { tick: number; cell: Cell }[]): Timetable | null {
  if (!seen.length) return null;
  const last = seen[seen.length - 1];
  const fits = indicesOf(lap, last.cell).filter((i) =>
    seen.every((s) => {
      const at = lap.loop ? onLap(lap, i - (last.tick - s.tick)) : i - (last.tick - s.tick);
      return at >= 0 && at < lap.cells.length && same(lap.cells[at], s.cell);
    }),
  );
  // One place on the lap explains every sighting: that is where it is.
  return fits.length === 1 ? { tick: last.tick, index: fits[0] } : null;
}

/** The corners of a stretch of the lap: where its heading changes, as indices into the lap, the last tile included. */
export function cornersBetween(lap: Lap, from: number, steps: number): number[] {
  const out: number[] = [];
  for (let k = 1; k <= steps; k++) {
    const a = cellAt(lap, from + k - 1);
    const b = cellAt(lap, from + k);
    const c = cellAt(lap, from + k + 1);
    const turn = k === steps || b.x - a.x !== c.x - b.x || b.y - a.y !== c.y - b.y;
    if (turn) out.push(lap.loop ? onLap(lap, from + k) : from + k);
  }
  return out;
}
