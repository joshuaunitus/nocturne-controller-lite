/**
 * Our own way across a space, so a walk goes where we planned and not
 * wherever the game's pathing prefers.
 *
 * The grid is the space's terrain: one char a cell, lowercase open, uppercase
 * blocked. The game walks in four directions only — never a diagonal, one
 * tile a tick — and between two tiles not in one line it picks a way of its
 * own, by no rule we could find in watching over a thousand walks. A straight
 * line over open ground it always walks straight. So a route here is
 * four-way too, and goes as straight legs: each waypoint a corner, or a stop
 * on a long straight run. A corner is only walked on from once it is reached
 * — sent on a tile short, the game could cut it either way.
 *
 * On top of the walls, a route avoids the tiles it is told are taken —
 * others standing still — and can be told what else costs more: the tiles a
 * group formation's other agents stand on, or step in from. Walking onto
 * someone's tile shoves them off it.
 *
 * Plain functions over plain data, usable on the server or in the page.
 */

export interface Cell {
  x: number;
  y: number;
}

export interface Grid {
  rows: string[];
  width: number;
  height: number;
}

export const gridOf = (rows: string[]): Grid => ({
  rows,
  width: Math.max(0, ...rows.map((r) => r.length)),
  height: rows.length,
});

export const isOpen = (g: Grid, x: number, y: number): boolean => {
  const c = g.rows[y]?.[x];
  return c !== undefined && c !== "" && c === c.toLowerCase();
};

const key = (x: number, y: number) => `${x},${y}`;

/** Tiles a walk between two takes over open ground: the game steps four ways. */
export const steps = (a: Cell, b: Cell): number => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

/**
 * Two agents in one column a row apart shove each other in turn — found by
 * watching, it is in no rule the game publishes. Side by side is fine.
 */
const stacked = (a: Cell, b: Cell): boolean => a.x === b.x && Math.abs(a.y - b.y) === 1;

const DIRS: readonly [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** Every cell reachable on foot from `from`, ignoring other agents. */
export function reachableFrom(g: Grid, from: Cell): Set<string> {
  const seen = new Set<string>();
  if (!isOpen(g, from.x, from.y)) return seen;
  const queue: Cell[] = [from];
  seen.add(key(from.x, from.y));
  while (queue.length) {
    const c = queue.pop()!;
    for (const [dx, dy] of DIRS) {
      const x = c.x + dx;
      const y = c.y + dy;
      const k = key(x, y);
      if (!isOpen(g, x, y) || seen.has(k)) continue;
      seen.add(k);
      queue.push({ x, y });
    }
  }
  return seen;
}

/**
 * Steps to walk from a tile to any other, four ways, round rivers and woods:
 * Infinity where no walk leads. To something standing on a tile nothing walks
 * on, the steps to the nearest tile beside it.
 */
export function walkFrom(g: Grid, from: Cell): (to: Cell) => number {
  const { width: w, height: h } = g;
  const far = new Int32Array(w * h).fill(-1);
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? -1 : far[y * w + x]);
  if (from.x >= 0 && from.y >= 0 && from.x < w && from.y < h) {
    const queue = new Int32Array(w * h);
    let head = 0;
    let tail = 0;
    const start = from.y * w + from.x;
    far[start] = 0;
    queue[tail++] = start;
    while (head < tail) {
      const i = queue[head++];
      const x = i % w;
      const y = (i - x) / w;
      for (const [dx, dy] of DIRS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || far[ny * w + nx] >= 0 || !isOpen(g, nx, ny)) continue;
        far[ny * w + nx] = far[i] + 1;
        queue[tail++] = ny * w + nx;
      }
    }
  }
  return (to) => {
    if (at(to.x, to.y) >= 0) return at(to.x, to.y);
    let best = Infinity;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (at(to.x + dx, to.y + dy) >= 0) best = Math.min(best, at(to.x + dx, to.y + dy));
    return best;
  };
}

export interface RouteOptions {
  /** What stepping onto a cell costs on top — another agent's tile in a formation, say: dearer, not closed. */
  avoid?: Map<string, number>;
  /** What a corner costs, so the straighter of two routes wins. */
  turnCost?: number;
}

/** About what a corner loses in time, standing there to be sent on. */
const TURN_COST = 2;

interface Node {
  x: number;
  y: number;
  /** The way it came in: an index into DIRS, or -1 at the start. */
  d: number;
  g: number;
  f: number;
  key: string;
  parent: Node | null;
}

/** A small binary heap on f, ties to the node further along. */
class Heap {
  private a: Node[] = [];
  get size(): number {
    return this.a.length;
  }
  private less(i: number, j: number): boolean {
    const p = this.a[i];
    const q = this.a[j];
    return p.f < q.f || (p.f === q.f && p.g > q.g);
  }
  push(n: Node): void {
    const a = this.a;
    a.push(n);
    let i = a.length - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (!this.less(i, up)) break;
      [a[i], a[up]] = [a[up], a[i]];
      i = up;
    }
  }
  pop(): Node | undefined {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length && last) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && this.less(l, m)) m = l;
        if (r < a.length && this.less(r, m)) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]];
        i = m;
      }
    }
    return top;
  }
}

/**
 * The cheapest four-way route from `from` to `to` over open ground, around
 * `taken` tiles, as every cell along the way (the start excluded). Null when
 * there is none. A* over tile and heading, so a corner can cost something
 * and a route takes as few as it can.
 */
export function route(
  g: Grid,
  from: Cell,
  to: Cell,
  taken: Set<string> = new Set(),
  opts: RouteOptions = {},
): Cell[] | null {
  if (!isOpen(g, to.x, to.y)) return null;
  if (from.x === to.x && from.y === to.y) return [];
  const { avoid, turnCost = TURN_COST } = opts;
  const blocked = new Set(taken);
  blocked.delete(key(to.x, to.y));
  blocked.delete(key(from.x, from.y));

  const open = new Heap();
  const best = new Map<string, number>();
  const start: Node = {
    x: from.x,
    y: from.y,
    d: -1,
    g: 0,
    f: steps(from, to),
    key: `${from.x},${from.y},-1`,
    parent: null,
  };
  open.push(start);
  best.set(start.key, 0);

  while (open.size) {
    const cur = open.pop()!;
    if (cur.g > (best.get(cur.key) ?? Infinity)) continue;
    if (cur.x === to.x && cur.y === to.y) {
      const path: Cell[] = [];
      for (let n: Node | null = cur; n && n.parent; n = n.parent) path.push({ x: n.x, y: n.y });
      return path.reverse();
    }
    for (let d = 0; d < DIRS.length; d++) {
      const x = cur.x + DIRS[d][0];
      const y = cur.y + DIRS[d][1];
      if (!isOpen(g, x, y)) continue;
      const ck = key(x, y);
      if (blocked.has(ck)) continue;
      const turn = cur.d !== -1 && cur.d !== d;
      const cost = cur.g + 1 + (turn ? turnCost : 0) + (avoid?.get(ck) ?? 0);
      const nk = `${ck},${d}`;
      if (cost >= (best.get(nk) ?? Infinity)) continue;
      best.set(nk, cost);
      open.push({ x, y, d, g: cost, f: cost + steps({ x, y }, to), key: nk, parent: cur });
    }
  }
  return null;
}

/** Furthest apart two waypoints on a straight run may be: a check-in on a long walk. */
export const MAX_LEG = 6;

const heading = (a: Cell, b: Cell) => `${Math.sign(b.x - a.x)},${Math.sign(b.y - a.y)}`;

/**
 * A route cut into straight legs: a waypoint at every corner, and on a
 * straight run every `maxLeg` tiles. The last waypoint is always the
 * destination. Each leg lies in one row or one column, so the game, sent to
 * its end, walks exactly the route's cells.
 */
export function waypoints(from: Cell, path: Cell[], maxLeg = MAX_LEG): Cell[] {
  const out: Cell[] = [];
  let at = from;
  let legStart = from;
  for (let i = 0; i < path.length; i++) {
    const c = path[i];
    const next = path[i + 1];
    const corner = next !== undefined && heading(at, c) !== heading(c, next);
    if (!next || corner || steps(legStart, c) >= maxLeg) {
      out.push(c);
      legStart = c;
    }
    at = c;
  }
  return out;
}

/**
 * Whether a walk on its way to waypoint `wp` can be sent on to `next` from
 * where it stands: on the waypoint, or a tile short of it with the next leg
 * running straight on — at a corner, any earlier and the game could cut it.
 */
export function readyForNext(pos: Cell, wp: Cell, next: Cell): boolean {
  if (pos.x === wp.x && pos.y === wp.y) return true;
  return steps(pos, wp) === 1 && heading(pos, wp) === heading(wp, next);
}

/** What is wrong with standing on a tile, as a slot in a layout — or null when nothing is. */
export function slotProblem(
  g: Grid,
  cell: Cell,
  others: Cell[],
  reachable: Set<string> | null,
): string | null {
  if (!isOpen(g, cell.x, cell.y)) return "That tile cannot be stood on.";
  if (reachable && !reachable.has(key(cell.x, cell.y))) return "No way to that tile from the way in.";
  if (others.some((o) => o.x === cell.x && o.y === cell.y)) return "Someone already has that tile.";
  if (others.some((o) => stacked(o, cell)))
    return "Right above or below another agent's tile — agents stacked in one column shove each other.";
  return null;
}
