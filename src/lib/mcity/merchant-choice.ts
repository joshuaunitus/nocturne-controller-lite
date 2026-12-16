import type { WorldGeometry } from "./client";
import { outside } from "./places";
import type { Position } from "./types";

/**
 * Which of several merchants making the same deal to go to: the one the
 * fewest doors away, then a Central shop, then the first by name.
 *
 * "Doors away" counts the city's teleports from space to space: Ash Bison
 * Forest's gate opens onto Bison Valley, Bison Valley's onto the four Bison
 * zones, Central's onto the Forest, the Miners Cave, the Yard and Volcano —
 * and nothing joins Bison Valley to Central. Until 2026-12-01 a tie went to
 * whichever shop was in the agent's own district, else Central's. An agent
 * chopping in Ash Bison Forest with logs to sell was sent to Central Merchant
 * West: a walk of minutes through Bison Valley, past its own Merchant West
 * paying the same. Now Bison Valley's is one door away and Central's is none,
 * so Bison Valley's wins; a merchant no door reaches is a district's travel
 * away (see the Sell switch, which travels first).
 */

/** How many doors stand between the agent and a space: 0 where it is, Infinity when no door leads there. */
export type Near = (spaceId: string) => number;

/** Doors from a space to every space they lead to, breadth first. */
function doorsFrom(world: WorldGeometry, from: string): Map<string, number> {
  const seen = new Map<string, number>([[from, 0]]);
  const queue = [from];
  while (queue.length) {
    const at = queue.shift()!;
    const d = seen.get(at)!;
    for (const tp of world.teleportsBySpace.get(at) ?? []) {
      if (!tp.targetSpaceId || seen.has(tp.targetSpaceId)) continue;
      seen.set(tp.targetSpaceId, d + 1);
      queue.push(tp.targetSpaceId);
    }
  }
  return seen;
}

/** Doors away from an agent standing in `spaceId`. */
export function nearTo(world: WorldGeometry | null, spaceId: string | null | undefined): Near {
  if (!spaceId) return () => Infinity;
  if (!world) return (s) => (s === spaceId ? 0 : Infinity);
  const doors = doorsFrom(world, spaceId);
  return (s) => doors.get(s) ?? Infinity;
}

/** What district travel costs, in steps: it lands in a second or two. */
const HOP_STEPS = 4;
/** Asking this much more than the cheapest is still the same price. */
const SAME_PRICE = 1.1;

/** Steps to a merchant on a buying trip, which travels to its district first: from where the agent stands, or from where travel lands. */
function tripSteps(world: WorldGeometry, from: Position | null, to: Position | null | undefined): number {
  const there = to ? outside(world, to) : null;
  if (!there) return Infinity;
  const here = from ? outside(world, from) : null;
  const start = here?.spaceId === there.spaceId ? here : world.spaces.get(there.spaceId)?.entry;
  if (!start) return Infinity;
  return (start === here ? 0 : HOP_STEPS) + Math.abs(start.x - there.x) + Math.abs(start.y - there.y);
}

/**
 * Who to buy from: of those asking about the least, the one soonest reached.
 * On 2026-12-04 Portside's island medic opened at 24 crystal a salve, against
 * 25 everywhere else. By price alone every agent would have gone there, some
 * 300 steps from where travel lands, to save one crystal; Bison Valley's
 * vendor stands ten steps from it.
 */
export function bestSeller<T extends { name: string; position?: { spaceId?: string; x?: number; y?: number } | null }>(
  sellers: T[],
  price: (m: T) => number,
  world: WorldGeometry | null,
  from: Position | null,
): T | null {
  const least = Math.min(...sellers.map(price));
  const steps = (m: T) => (world ? tripSteps(world, from, m.position as Position | null) : 0);
  return (
    sellers
      .filter((m) => price(m) <= least * SAME_PRICE)
      .map((m) => ({ m, steps: steps(m) }))
      .sort((a, b) => (a.steps === b.steps ? 0 : a.steps - b.steps) || price(a.m) - price(b.m) || a.m.name.localeCompare(b.m.name))[0]?.m ?? null
  );
}

/** Lower is sooner, among merchants making the same deal: the fewest doors away, then Central's. */
export function merchantTieRank(merchant: { name: string; position?: { spaceId?: string } | null }, near?: Near): number {
  const at = merchant.position?.spaceId;
  const doors = at && near ? near(at) : Infinity;
  return (Number.isFinite(doors) ? doors * 2 : 1_000) + (merchant.name.startsWith("Central ") ? 0 : 1);
}
