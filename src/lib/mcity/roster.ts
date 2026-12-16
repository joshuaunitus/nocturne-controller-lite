import "server-only";

import { resolveAgentName } from "./agent-names";
import { getStaticWorld } from "./client";
import { controllableAgentIds } from "./control";
import { isLive, liveAgent, wantLive } from "./livefeed";
import { districtOf } from "./places";
import { startWatchdog, watchdogFlags, type WatchFlag } from "./watchdog";

/**
 * Our agents, in the order the agent tabs show them: by name, so each keeps
 * its place along the strip. With what the live feed says each is doing, for
 * the dot on its tab — read from the feed, so a look at all of them costs no
 * request to the city.
 */

export interface RosterAgent {
  id: string;
  name: string;
}

export interface RosterStatus extends RosterAgent {
  /**
   * On the live map now, or false when it is not. Absent while the feed is
   * still connecting: not knowing yet is not the same as dropped out, and
   * every agent read as dormant for the first ten seconds of a page.
   */
  live?: boolean;
  activity: string | null;
  health: number | null;
  maxHealth: number | null;
  /** Where it is, by name: a district, a building, or its own room. */
  place: string | null;
  /** The district around that place, by name — its line on the transit map. Null in its own room or off the map. */
  district: string | null;
  /** What the watchdog has noticed — see watchdog.ts. */
  flags: WatchFlag[];
}

export async function rosterNames(): Promise<RosterAgent[]> {
  const ids = await controllableAgentIds().catch(() => [] as string[]);
  const named = await Promise.all(
    ids.map(async (id) => ({ id, name: (await resolveAgentName(id).catch(() => ({ name: id }))).name })),
  );
  return named.sort((a, b) => a.name.localeCompare(b.name));
}

export async function rosterStatus(): Promise<RosterStatus[]> {
  wantLive();
  // Started with the server; this only matters in development, where a code
  // change can leave it waiting for the next restart.
  startWatchdog();
  const live = isLive();
  const world = await getStaticWorld()
    .then((s) => s.world)
    .catch(() => null);
  const spaces = world?.spaces;
  return (await rosterNames()).map((a) => {
    const at = live ? liveAgent(a.id) : null;
    const district = at && world ? districtOf(world, at.spaceId) : null;
    return {
      ...a,
      ...(live ? { live: !!at } : {}),
      activity: at?.activity ?? null,
      health: at?.health ?? null,
      maxHealth: at?.maxHealth ?? null,
      place: at
        ? at.spaceId.startsWith("agent-room:")
          ? "Their room"
          : (spaces?.get(at.spaceId)?.name ?? at.spaceId)
        : null,
      district: district ? (spaces?.get(district)?.name ?? district) : null,
      flags: watchdogFlags(a.id),
    };
  });
}
