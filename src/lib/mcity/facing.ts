import { isOpen, route, type Cell, type Grid, type RouteOptions } from "./routing";

/**
 * Which way an agent faces, and how to have it face a way.
 *
 * The city sends no facing for an agent. Its own map turns an agent toward
 * its last step — the longer way of the move, a tie going up or down — and
 * keeps it so for as long as the agent stands; two agents talking are turned
 * to each other, and one at work to what it works. Someone who opens the map
 * later sees it face down, toward them, until it moves. (Read in the city's
 * GameCanvas, 2026-11-25: `sS(lastPos, pos)` on every move, `Ew` for a
 * conversation, "down" for an agent not yet seen to move. Unverified beyond
 * that reading: the rule is the client's, and could change with it.)
 *
 * So to face a way on its tile, an agent takes its last step onto the tile
 * that way: in from the tile behind it. Plain functions, for the server's
 * runs and the page's editor alike.
 */

export type Facing = "up" | "right" | "down" | "left";

/** Clockwise, from up. */
export const FACINGS: readonly Facing[] = ["up", "right", "down", "left"];

const STEP: Record<Facing, Cell> = {
  up: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
};

/** Degrees to turn an arrow drawn pointing up so it points the way: for drawing. */
export const FACING_TURN: Record<Facing, number> = { up: 0, right: 90, down: 180, left: 270 };

/** The way, in a word to follow "faces": "up", "down, toward you". */
export const FACING_WORDS: Record<Facing, string> = { up: "up", right: "right", down: "down", left: "left" };

/** An arrow for the way, for text. */
export const FACING_ARROW: Record<Facing, string> = { up: "↑", right: "→", down: "↓", left: "←" };

export const isFacing = (v: unknown): v is Facing => typeof v === "string" && (FACINGS as readonly string[]).includes(v);

const same = (a: Cell, b: Cell) => a.x === b.x && a.y === b.y;
const key = (c: Cell) => `${c.x},${c.y}`;

/** The way the city's map turns an agent for a move from one tile to another; null when it did not move. */
export function facingOf(from: Cell, to: Cell): Facing | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (!dx && !dy) return null;
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? "right" : "left";
  return dy > 0 ? "down" : "up";
}

/** The tile an agent steps in from to face a way on a tile: the one behind it. */
export const stepInFrom = (c: Cell, f: Facing): Cell => ({ x: c.x - STEP[f].x, y: c.y - STEP[f].y });

/** The tile in front of a tile, the way it faces. */
export const ahead = (c: Cell, f: Facing): Cell => ({ x: c.x + STEP[f].x, y: c.y + STEP[f].y });

/**
 * A quarter turn: 1 clockwise, -1 the other way. With no way set, a turn
 * starts from down, the way the city shows an agent it has not seen move.
 */
export function turned(f: Facing | null | undefined, by: 1 | -1): Facing {
  const i = FACINGS.indexOf(f ?? "down");
  return FACINGS[(i + by + FACINGS.length) % FACINGS.length];
}

/** A tile in a layout as far as facing goes: whose it is, where, and the way it faces, if one is set. */
export interface FacingSlot {
  agentId: string;
  x: number;
  y: number;
  facing?: Facing | null;
}

/**
 * What is wrong with a tile's facing in a layout, or null when nothing is.
 * The tile behind it must be one an agent can stand on and get to; and two
 * agents back to back on a row would each step in from the other's tile.
 * (Nothing else can go round in a circle: tiles one above the other are
 * refused anyway — routing.ts, `stacked`.)
 */
export function facingProblem(
  g: Grid,
  slot: FacingSlot,
  all: FacingSlot[],
  reachable: Set<string> | null,
  nameOf: (agentId: string) => string = (id) => id,
): string | null {
  if (!slot.facing) return null;
  const from = stepInFrom(slot, slot.facing);
  const way = FACING_WORDS[slot.facing];
  if (!isOpen(g, from.x, from.y)) return `It can't face ${way} there: it would step in from ${from.x},${from.y}, which can't be stood on.`;
  if (reachable && !reachable.has(key(from))) return `It can't face ${way} there: nobody can get to ${from.x},${from.y} to step in from it.`;
  const other = all.find((o) => o.agentId !== slot.agentId && same(o, from));
  if (other?.facing && same(stepInFrom(other, other.facing), slot)) {
    return `Back to back with ${nameOf(other.agentId)}: each would step in from the other's tile. Turn one of them.`;
  }
  return null;
}

/** The ways a tile in a layout can face, each with what stops it — null for one it can. */
export function facingOptions(
  g: Grid,
  slot: FacingSlot,
  all: FacingSlot[],
  nameOf?: (agentId: string) => string,
): Record<Facing, string | null> {
  const out = {} as Record<Facing, string | null>;
  for (const f of FACINGS) out[f] = facingProblem(g, { ...slot, facing: f }, all, null, nameOf);
  return out;
}

/**
 * The way onto a tile with its last step facing a way: to the tile behind it,
 * round the tile itself, and in. Without a way, or when the tile behind can't
 * be had — a wall, someone standing on it, no way there — any way in, and
 * `turned` false. Every cell along the way, the start excluded; null when
 * there is no way at all.
 */
export function routeIn(
  g: Grid,
  from: Cell,
  to: Cell,
  facing: Facing | null | undefined,
  taken: Set<string> = new Set(),
  opts: RouteOptions = {},
): { path: Cell[]; turned: boolean } | null {
  const anyWay = () => {
    const path = route(g, from, to, taken, opts);
    return path ? { path, turned: false } : null;
  };
  if (!facing) return anyWay();
  const back = stepInFrom(to, facing);
  if (!isOpen(g, back.x, back.y) || taken.has(key(back))) return anyWay();
  if (same(from, back)) return { path: [{ x: to.x, y: to.y }], turned: true };
  const around = new Set(taken);
  around.add(key(to));
  const toBack = route(g, from, back, around, opts);
  if (!toBack) return anyWay();
  return { path: [...toBack, { x: to.x, y: to.y }], turned: true };
}
