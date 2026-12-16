/**
 * Turning the game's tile grid into smooth map shapes drawn as
 * midnightcity.directory draws them, so a map reads the same in both.
 *
 * A grid says, tile by tile, whether a spot is road, open ground, water or
 * blocked. Drawn as squares it reads like a spreadsheet. Here each kind of
 * tile becomes one filled outline: marching squares trace the edge between
 * "this kind" and "anything else" (cutting staircase corners at 45°), and a
 * couple of rounds of corner-cutting soften what is left. The result is a
 * handful of SVG paths per map, in tile units, so the page can scale it to
 * any width.
 *
 * Pure functions with no Node or browser dependencies.
 */

export type TileClass = "street" | "open" | "water" | "land" | "floor" | "wall";

/**
 * What a tile is drawn as, from the controller's terrain rows: one char a
 * tile — g ground, r road, w water, i interior — upper case where it cannot
 * be walked. Roads and walkable ground are where agents go; the rest is scenery.
 */
export function classOfChar(c: string | undefined): TileClass {
  switch (c) {
    case "r":
      return "street";
    case "g":
      return "open";
    case "i":
      return "floor";
    case "I":
      return "wall";
    case "w":
    case "W":
      return "water";
    default:
      return "land";
  }
}

/** The rows expanded to one class per tile, row by row. */
export function expandRows(rows: string[], width: number, height: number): TileClass[] {
  const out: TileClass[] = new Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = rows[y] ?? "";
    for (let x = 0; x < width; x++) out[y * width + x] = classOfChar(row[x]);
  }
  return out;
}

type Pt = [number, number];

/**
 * The outlines of every region where `inside(x, y)` holds, as closed loops in
 * tile units. Marching squares over tile centres: a tile is a sample at
 * (x + 0.5, y + 0.5), and the grid is padded with "outside" so every loop closes.
 */
export function contours(width: number, height: number, inside: (x: number, y: number) => boolean): Pt[][] {
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && inside(x, y);
  // Segments keyed by their start point, each edge midpoint written as a string.
  const next = new Map<string, Pt[]>();
  const key = (p: Pt) => `${p[0]},${p[1]}`;
  const add = (a: Pt, b: Pt) => {
    const k = key(a);
    const list = next.get(k);
    if (list) list.push(b);
    else next.set(k, [b]);
  };
  // Cell (x, y) spans sample centres (x-1..x) × (y-1..y), offset by +0.5.
  for (let y = 0; y <= height; y++) {
    for (let x = 0; x <= width; x++) {
      const tl = at(x - 1, y - 1);
      const tr = at(x, y - 1);
      const br = at(x, y);
      const bl = at(x - 1, y);
      const code = (tl ? 8 : 0) | (tr ? 4 : 0) | (br ? 2 : 0) | (bl ? 1 : 0);
      if (code === 0 || code === 15) continue;
      const cx = x;
      const cy = y;
      const top: Pt = [cx, cy - 0.5];
      const right: Pt = [cx + 0.5, cy];
      const bottom: Pt = [cx, cy + 0.5];
      const left: Pt = [cx - 0.5, cy];
      // Segments run with "inside" on the right (clockwise outer loops).
      switch (code) {
        case 1: add(bottom, left); break;
        case 2: add(right, bottom); break;
        case 3: add(right, left); break;
        case 4: add(top, right); break;
        case 5: add(top, left); add(bottom, right); break; // saddle: keep the two corners apart
        case 6: add(top, bottom); break;
        case 7: add(top, left); break;
        case 8: add(left, top); break;
        case 9: add(bottom, top); break;
        case 10: add(left, bottom); add(right, top); break; // saddle
        case 11: add(right, top); break;
        case 12: add(left, right); break;
        case 13: add(bottom, right); break;
        case 14: add(left, bottom); break;
      }
    }
  }
  const loops: Pt[][] = [];
  for (const [start, ends] of next) {
    while (ends.length) {
      const first = ends.pop()!;
      const s = start.split(",").map(Number) as Pt;
      const loop: Pt[] = [s, first];
      let cur = first;
      for (let guard = 0; guard < 1_000_000; guard++) {
        const k = key(cur);
        if (k === start) break;
        const list = next.get(k);
        if (!list || !list.length) break;
        cur = list.pop()!;
        loop.push(cur);
      }
      if (loop.length > 3) loops.push(loop.slice(0, -1));
    }
  }
  return loops;
}

/** Drop points that sit on a straight line between their neighbours. */
function simplify(loop: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < loop.length; i++) {
    const a = loop[(i - 1 + loop.length) % loop.length];
    const b = loop[i];
    const c = loop[(i + 1) % loop.length];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cross) > 1e-9) out.push(b);
  }
  return out.length >= 3 ? out : loop;
}

/** Chaikin corner cutting: each round replaces a corner with two points a quarter of the way along. */
function smooth(loop: Pt[], rounds: number): Pt[] {
  let pts = loop;
  for (let r = 0; r < rounds; r++) {
    const out: Pt[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      out.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]], [0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
    }
    pts = out;
  }
  return pts;
}

const n2 = (v: number) => (Math.round(v * 100) / 100).toString();

/** One SVG path (even-odd fill, so holes stay holes) for every region where `inside` holds. */
export function regionPath(width: number, height: number, inside: (x: number, y: number) => boolean, rounds = 2): string {
  return contours(width, height, inside)
    .map((loop) => smooth(simplify(loop), rounds))
    .map((loop) => `M${loop.map((p) => `${n2(p[0])} ${n2(p[1])}`).join("L")}Z`)
    .join("");
}
