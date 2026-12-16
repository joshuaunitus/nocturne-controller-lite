import type { TransitRoute } from "./client";

/**
 * When to set off for somewhere only the train reaches.
 *
 * The game holds any district travel into or out of Volcano until that way's
 * train starts boarding, whatever district is at the other end: Forest and
 * South wait as long as Central does. The agent stands still "traveling" and
 * then lands at once, without riding; while boarding is open, the minute
 * before each departure, it lands within seconds.
 *
 * So the wait cannot be gone round, but it can be spent working. The way back
 * from Volcano is released at the same moment whenever the agent got there,
 * so setting off at the last safe moment of boarding costs nothing and saves
 * up to four minutes of standing about.
 */

/** Where the lines all start: the other end of each is reached only by its train. */
const HUB = "central";

/** Closer than this to boarding's close, the travel order may not land in time. */
const LAST_SAFE_MS = 10_000;
/** Room for a pass that runs late, so the last call is not missed by a moment. */
const PASS_SLACK_MS = 5_000;

/** The train that holds district travel between two districts, or null when none does. */
export function trainHolding(routes: TransitRoute[], from: string, to: string): TransitRoute | null {
  if (from === to) return null;
  const farEnd = (id: string) => id !== HUB && routes.some((r) => r.sourceSpaceId === id || r.targetSpaceId === id);
  if (farEnd(from)) return routes.find((r) => r.sourceSpaceId === from) ?? null;
  if (farEnd(to)) return routes.find((r) => r.targetSpaceId === to) ?? null;
  return null;
}

/**
 * How long to go on working before setting off to catch a train; 0 to go now.
 * The engine only looks once a pass, so "now" is the last pass that still
 * falls inside boarding. Departures repeat on the interval, so an old read of
 * the timetable gives the right times.
 */
export function msUntilSetOff(route: TransitRoute, nowMs: number, passMs: number): number {
  const { intervalMs: every, nextDepartureAtMs: departs, boardingDurationMs: boarding } = route;
  // A timetable that does not read as one: go, and let the game hold it.
  if (!(every > 0 && boarding > 0 && departs > 0)) return 0;
  const toClose = every - (((nowMs - departs) % every) + every) % every;
  const lastCall = Math.min(LAST_SAFE_MS + PASS_SLACK_MS + passMs, boarding);
  if (toClose >= LAST_SAFE_MS && toClose < lastCall) return 0;
  return (toClose >= lastCall ? toClose : toClose + every) - lastCall;
}
