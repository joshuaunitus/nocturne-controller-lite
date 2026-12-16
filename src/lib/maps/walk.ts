/**
 * Walking on a map, for drawing: which tiles an agent can stand on, a
 * shortest way between two of them, and how long the walk takes. The
 * same as midnightcity.directory's, on this app's model.
 *
 * Measured, not documented: an agent walks a tile every game tick in the four
 * straight directions, always by a shortest way over walkable tiles. Which of
 * several equally short ways a plain walk takes was never found, so the way
 * drawn here keeps straight where it can; the game may take another as long.
 */

/** A game tick at the game's full speed, as the bootstrap's `tickRateMs` gives it. */
export const TICK_MS = 500;

/** Tile characters an agent can stand on (see TILE_CHAR in model.ts): road, open ground, floor. */
const WALKABLE = new Set(["s", "o", "f"]);

/** One byte per tile, row by row: 1 where an agent can walk. */
export function walkableGrid(tiles: string, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let i = 0; i < out.length && i < tiles.length; i++) out[i] = WALKABLE.has(tiles[i]) ? 1 : 0;
  return out;
}

/**
 * Steps from `from` to every tile, walking four ways over walkable tiles;
 * -1 where there is no way on foot.
 */
export function stepsFrom(walk: Uint8Array, width: number, height: number, from: number): Int32Array {
  const d = new Int32Array(width * height).fill(-1);
  if (from < 0 || from >= d.length || !walk[from]) return d;
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  d[from] = 0;
  queue[tail++] = from;
  while (head < tail) {
    const c = queue[head++];
    const x = c % width;
    const next = d[c] + 1;
    if (x + 1 < width && walk[c + 1] && d[c + 1] < 0) (d[c + 1] = next), (queue[tail++] = c + 1);
    if (x > 0 && walk[c - 1] && d[c - 1] < 0) (d[c - 1] = next), (queue[tail++] = c - 1);
    if (c + width < d.length && walk[c + width] && d[c + width] < 0) (d[c + width] = next), (queue[tail++] = c + width);
    if (c >= width && walk[c - width] && d[c - width] < 0) (d[c - width] = next), (queue[tail++] = c - width);
  }
  return d;
}

/**
 * One shortest way from the start of `steps` to `to`, as tile indices from
 * the start; null when there is no way on foot. Of the equally short ways it
 * keeps going straight where it can, so the line drawn has few corners.
 */
export function wayTo(steps: Int32Array, width: number, to: number): number[] | null {
  if (to < 0 || to >= steps.length || steps[to] < 0) return null;
  const out = [to];
  let c = to;
  let dir = 0;
  while (steps[c] > 0) {
    const x = c % width;
    const options = [x + 1 < width ? 1 : 0, x > 0 ? -1 : 0, c + width < steps.length ? width : 0, c >= width ? -width : 0].filter(
      (o) => o !== 0 && steps[c + o] === steps[c] - 1,
    );
    const o = options.includes(dir) ? dir : options[0];
    if (o === undefined) return null;
    c += o;
    dir = o;
    out.push(c);
  }
  return out.reverse();
}

/** A way as an SVG path through tile middles, with a point only where it turns. */
export function wayPath(way: number[], width: number): string {
  if (!way.length) return "";
  const pt = (i: number) => [(i % width) + 0.5, Math.floor(i / width) + 0.5] as const;
  const [x0, y0] = pt(way[0]);
  let d = `M${x0} ${y0}`;
  for (let i = 1; i < way.length; i++) {
    const turn = i === way.length - 1 || way[i + 1] - way[i] !== way[i] - way[i - 1];
    if (!turn) continue;
    const [x, y] = pt(way[i]);
    d += `L${x} ${y}`;
  }
  return way.length === 1 ? `${d}L${x0} ${y0}` : d;
}

/** A run of cells as an SVG path through their middles, with a point only where it turns. */
export function cellsPath(cells: { x: number; y: number }[], close = false): string {
  if (!cells.length) return "";
  let d = `M${cells[0].x + 0.5} ${cells[0].y + 0.5}`;
  for (let i = 1; i < cells.length; i++) {
    const a = cells[i - 1];
    const b = cells[i];
    const c = cells[i + 1];
    const turn = !c || c.x - b.x !== b.x - a.x || c.y - b.y !== b.y - a.y;
    if (turn) d += `L${b.x + 0.5} ${b.y + 0.5}`;
  }
  return close ? `${d}Z` : cells.length === 1 ? `${d}L${cells[0].x + 0.5} ${cells[0].y + 0.5}` : d;
}

/** The walkable tile nearest (x, y), counting steps in straight lines; null when none is within `reach`. */
export function nearestWalkable(walk: Uint8Array, width: number, height: number, x: number, y: number, reach = 12): number | null {
  if (x >= 0 && y >= 0 && x < width && y < height && walk[y * width + x]) return y * width + x;
  for (let r = 1; r <= reach; r++) {
    for (let dx = -r; dx <= r; dx++) {
      const dy = r - Math.abs(dx);
      for (const sy of dy === 0 ? [0] : [-dy, dy]) {
        const tx = x + dx;
        const ty = y + sy;
        if (tx >= 0 && ty >= 0 && tx < width && ty < height && walk[ty * width + tx]) return ty * width + tx;
      }
    }
  }
  return null;
}

/** "12 s", "1 min 30 s", "1 h 4 min": how long `tiles` steps take at `tickMs` a tick. */
export function walkTime(tiles: number, tickMs = TICK_MS): string {
  const s = Math.round((tiles * tickMs) / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 10) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  if (m < 60) return `${Math.round(s / 60)} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}
