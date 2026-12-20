import type { WorldGeometry } from "./client";
import { doorInto, outside } from "./places";
import { gridOf, steps, walkFrom, type Cell } from "./routing";

/**
 * Which of the places a source is worked in to travel to. Cobalt is in four
 * mines, every one of them another district from the forge, and travel puts an
 * agent down in any of them as quickly: what differs is the walk from where it
 * lands, and how many nodes are free along it. Pure reads of the static world.
 */

export interface NodeAt extends Cell {
  id: string;
  spaceId: string;
}

/**
 * Steps to walk from a tile to any other in its space, round the walls; in a
 * straight line where the world file has no ground for it. Over a forest's
 * rows the straight line is no guide: the tree nearest by it was 52 steps off
 * in Cedar Bison Forest, with one at 31 (2026-12-17).
 */
export function onFoot(world: WorldGeometry, spaceId: string, from: Cell): (to: Cell) => number {
  const rows = world.terrain.get(spaceId);
  return rows?.length ? walkFrom(gridOf(rows), from) : (to) => steps(from, to);
}

/** Steps from where district travel lands to a tile in a space: the district's entry, and in by the door of a building. */
function fromLanding(world: WorldGeometry, spaceId: string): (to: Cell) => number {
  const space = world.spaces.get(spaceId);
  if (!space?.entry) return () => Infinity;
  const inside = onFoot(world, spaceId, space.entry);
  if (space.kind === "district") return inside;
  const door = doorInto(world, spaceId);
  const street = door && outside(world, { spaceId: door.spaceId, x: door.bounds.minX, y: door.bounds.minY });
  const entry = street && world.spaces.get(street.spaceId)?.entry;
  const toDoor = street && entry ? onFoot(world, street.spaceId, entry)(street) : Infinity;
  return (to) => toDoor + inside(to);
}

/** How many free nodes a space is judged by: enough to work on from, so one lucky vein by the way in does not decide it. */
const JUDGED_BY = 5;
/** What each one short of that counts as, in steps: a wait, longer than most walks. */
const ONE_SHORT = 100;

/** The space whose nearest few free nodes are the least walk from where travel lands; with none free anywhere, the one with the most nodes. */
export function easiestSpace(world: WorldGeometry, nodes: NodeAt[], free: ReadonlySet<string>): string | null {
  const bySpace = new Map<string, NodeAt[]>();
  for (const n of nodes) {
    const there = bySpace.get(n.spaceId);
    if (there) there.push(n);
    else bySpace.set(n.spaceId, [n]);
  }
  let best: { spaceId: string; cost: number; nodes: number } | null = null;
  for (const [spaceId, all] of bySpace) {
    const walk = fromLanding(world, spaceId);
    const near = all
      .filter((n) => free.has(n.id))
      .map(walk)
      .filter(Number.isFinite)
      .sort((a, b) => a - b)
      .slice(0, JUDGED_BY);
    const cost = near.reduce((sum, n) => sum + n, 0) + (JUDGED_BY - near.length) * ONE_SHORT;
    if (!best || cost < best.cost || (cost === best.cost && all.length > best.nodes)) best = { spaceId, cost, nodes: all.length };
  }
  return best?.spaceId ?? null;
}
