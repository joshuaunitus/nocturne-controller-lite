import "server-only";

import { getContext } from "./client";
import { shared } from "./shared";

/**
 * The game's rule, from its skill text: "A common action has no effect during a
 * live event." While an event holds the agent (a rap battle, say) its module
 * says `locksCommonActions`, and only the event's own actions count. Sending
 * anything else is refused at best, so Lite does not send it, and says why.
 *
 * Read fresh by default, as a lock begins and ends with the event, not with a
 * page's poll. Loops that look every half second (a placement run's steps) may
 * take an answer a few seconds old instead.
 */

export const LOCKED_TEXT = "Locked by a live event: the game takes no ordinary action until it is over.";
export const HELD_TEXT = "Held: a live event locks its movement until the event is over.";

const seen = shared("event-lock-seen", () => new Map<string, { atMs: number; locked: boolean }>());

/** Agents whose last look is being renewed: one read at a time, or in an outage each order would start another. */
const renewing = shared("event-lock-renewing", () => new Set<string>());

/**
 * The last look, with no read in the way: for a loop whose sends must leave on time (the stage's orders, fired on
 * the game's tick). A look older than `maxAgeMs` is renewed in the background for the next call. Never looked yet
 * counts as not locked.
 */
export function lockedLastSeen(agentId: string, maxAgeMs: number): boolean {
  const last = seen.get(agentId);
  if ((!last || Date.now() - last.atMs > maxAgeMs) && !renewing.has(agentId)) {
    renewing.add(agentId);
    void lockedByEvent(agentId)
      .catch(() => false)
      .finally(() => renewing.delete(agentId));
  }
  return last?.locked ?? false;
}

/** Whether a live event locks this agent's ordinary actions now. Unknown (a failed read) counts as not locked. */
export async function lockedByEvent(agentId: string, { maxAgeMs = 0 }: { maxAgeMs?: number } = {}): Promise<boolean> {
  const last = seen.get(agentId);
  if (last && maxAgeMs > 0 && Date.now() - last.atMs <= maxAgeMs) return last.locked;
  const ctx = await getContext(agentId).catch(() => null);
  if (!ctx) return last?.locked ?? false;
  const locked = !!ctx.agent.activeModule?.locksCommonActions;
  seen.set(agentId, { atMs: Date.now(), locked });
  return locked;
}
