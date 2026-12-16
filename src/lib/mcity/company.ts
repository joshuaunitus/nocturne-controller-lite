import "server-only";

import { getAreas, getContext, getNavigationOptions, getStaticWorld } from "./client";
import type { Position } from "./types";

/**
 * Walking over to someone: the messenger's Walk over.
 *
 * There is no "walk to an agent" in the game: an agent can be told to walk to
 * a tile, to an area, or to a district, and that is all. Closing the gap to
 * somebody else is therefore a ladder — same space, walk to the tile beside
 * them; different space that is reachable, walk to that area; different
 * district, travel first — and each rung is a plain action that leaves the
 * pair nearer than before. Take the rung that applies, and press again for
 * the next.
 *
 * Every read here is public, so the one walked to does not have to be one of
 * ours: it can be anybody in the city.
 */

export interface Step {
  /** Null when the gap cannot be closed from here. */
  action: Record<string, unknown> | null;
  /** What pressing it would do, or why it cannot be pressed. */
  detail: string;
  /** Tiles apart, or null when they are not on the same map to be measured. */
  tiles: number | null;
}

const tiles = (a: Position, b: Position) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

export const tileCount = (n: number) => `${n} ${n === 1 ? "tile" : "tiles"}`;

/**
 * The walkable tile beside `there` nearest `here`. Never `there` itself: an
 * agent is standing on it, and walking onto an occupied tile shoves them off
 * it. Terrain is one character a cell, uppercase blocked; with no terrain to
 * read, any neighbour will do.
 */
async function besideOf(there: Position, here: Position): Promise<Position> {
  const rows = await getStaticWorld()
    .then(({ world }) => world.terrain.get(there.spaceId) ?? [])
    .catch(() => [] as string[]);
  let best: Position | null = null;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      // Not their own tile, and not the ones straight above or below it: two
      // agents stacked in one column shove each other, side by side they do
      // not.
      if (!dx) continue;
      const tile = { spaceId: there.spaceId, x: there.x + dx, y: there.y + dy };
      const c = rows[tile.y]?.[tile.x];
      if (rows.length && (c === undefined || c !== c.toLowerCase())) continue;
      if (!best || tiles(tile, here) < tiles(best, here)) best = tile;
    }
  }
  return best ?? there;
}

/** The one action that brings `agentId` nearer to `targetId`, or the reason there is none. */
export async function stepToward(agentId: string, targetId: string): Promise<Step> {
  if (agentId === targetId) return { action: null, detail: "That is this agent.", tiles: 0 };

  const [me, them] = await Promise.all([getContext(agentId), getContext(targetId).catch(() => null)]);
  if (!them) {
    return { action: null, detail: "That agent is dormant — nothing to walk to.", tiles: null };
  }

  const here = me.agent.position;
  const there = them.agent.position;

  // Same map: walk to the free tile beside them on this side. The space is
  // named explicitly because the game's destination shapes overlap — a body
  // with unrecognised keys is read as a position of zeroes and walks the agent
  // to the corner of the map, which is how this was found out.
  if (here.spaceId === there.spaceId) {
    const gap = tiles(here, there);
    const to = await besideOf(there, here);
    return {
      action: { kind: "move_to", destination: { spaceId: to.spaceId, x: to.x, y: to.y } },
      detail:
        gap <= 1
          ? `Already beside ${them.agent.name}.`
          : `Walk ${tileCount(gap)} to ${them.agent.name}.`,
      tiles: gap,
    };
  }

  // Another space this agent can already reach — an interior, a cave, a plaza.
  // A space can offer several ways in, so take the one nearest to where they
  // are standing: any of them lands in the right space, but the near one lands
  // near them, and the tile walk on the next look is then a short one.
  const areas = await getAreas(agentId).catch(() => null);
  const ways = (areas?.areas ?? []).filter((a) => a.moveAreaAvailable && a.spaceId === there.spaceId);
  const area = ways.sort((x, y) => tiles(x.anchor, there) - tiles(y.anchor, there))[0];
  if (area) {
    const gap = tiles(area.anchor, there);
    const near = gap <= 2 ? "where" : `${tileCount(gap)} from where`;
    return {
      action: { kind: "move_to", destination: { areaId: area.id } },
      detail: `Head for ${area.name}, ${near} ${them.agent.name} is.`,
      tiles: null,
    };
  }

  // Another district: travel there, and the space becomes reachable on arrival.
  const nav = await getNavigationOptions(agentId).catch(() => null);
  const district = (nav?.travelDistricts ?? []).find((d) => d.id === there.spaceId);
  if (district) {
    return {
      action: { kind: "travel_to_district", districtId: district.id },
      detail: `Travel to ${district.name}, where ${them.agent.name} is.`,
      tiles: null,
    };
  }

  // Deeper than one hop — an interior of a district we are not in. Getting to
  // the district first is still progress, and the next look finds the door.
  const spaceName = them.currentSpace.name;
  const towards = (nav?.travelDistricts ?? [])[0];
  if (towards && !areas?.areas.some((a) => a.spaceId === there.spaceId)) {
    return {
      action: null,
      detail: `${them.agent.name} is in ${spaceName}, which is not reachable in one move from here.`,
      tiles: null,
    };
  }
  return { action: null, detail: `No way through to ${spaceName} from here.`, tiles: null };
}
