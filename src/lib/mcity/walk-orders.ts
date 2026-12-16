import "server-only";

import { shared } from "./shared";

/**
 * Every walk to a tile this server orders, noted as it leaves: whose, where
 * to, and when by our clock.
 *
 * When an order is sent is known to the millisecond; the tick it takes effect
 * on shows in the live feed a couple of seconds later. The two together say
 * what the game's clock is to ours (tickclock.ts) — the one thing an order
 * timed to a tick depends on, and something that can only be learned from
 * orders. So every one is a lesson, whoever sent it: a placement walking
 * agents to their tiles, a cue, a click on the map. The stage reads them from
 * here and watches for each to land.
 *
 * Only the last few are kept, and only for a few seconds: an order not seen
 * to land by then teaches nothing.
 */

export interface WalkOrder {
  agentId: string;
  spaceId: string;
  x: number;
  y: number;
  sentAt: number;
}

const KEEP = 60;
const book = shared("walk-orders", () => ({ sent: [] as WalkOrder[] }));

/** Note an action about to be sent, if it is a walk to a tile. Never throws: it rides on every order. */
export function noteWalkOrder(agentId: string, action: Record<string, unknown>): void {
  if (action.kind !== "move_to") return;
  const d = action.destination as { spaceId?: unknown; x?: unknown; y?: unknown } | null | undefined;
  if (!d || typeof d.spaceId !== "string" || typeof d.x !== "number" || typeof d.y !== "number") return;
  book.sent.push({ agentId, spaceId: d.spaceId, x: d.x, y: d.y, sentAt: Date.now() });
  if (book.sent.length > KEEP) book.sent.splice(0, book.sent.length - KEEP);
}

/** The orders noted since the last asking, oldest first; they are handed over, not kept. */
export function takeWalkOrders(): WalkOrder[] {
  if (!book.sent.length) return [];
  const out = book.sent;
  book.sent = [];
  return out;
}
