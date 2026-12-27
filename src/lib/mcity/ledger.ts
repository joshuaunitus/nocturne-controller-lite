import "server-only";

import { agentLists } from "./persist";
import { shared } from "./shared";

/**
 * Crystal and items changing hands.
 *
 * Trades, crystal transfers and quest deliveries all move value out of or
 * into the bag, and none of them left a trace once the note banner they used
 * to raise faded — an operator checking back later had no way to see what an
 * agent had actually earned or spent. This is written from the same place
 * every one of those three actions already passes through, `submitAction`, so
 * it catches a sale the sell switch made on its own exactly as it catches one
 * pressed by hand. Kept on disk, so a restart does not clear it.
 */

/** `deliver_contract` is the name before skill 2026-10-31, kept for older lines. */
export type TransactionKind = "trade" | "crystal_transfer" | "deliver_quest" | "deliver_contract" | "agent_trade";

/**
 * How an agent's offer ended (offer-watch.ts): taken whole, withdrawn, run out after its 24 hours, lost because the
 * agent no longer held the goods when somebody took it up, closed by the game for another reason, or gone while
 * nothing watched.
 */
export type OfferEnd = "taken" | "withdrawn" | "expired" | "unfunded" | "closed" | "unseen";

export interface TransactionEvent {
  atMs: number;
  kind: TransactionKind;
  status: "confirmed" | "pending" | "failed";
  detail: string;
  /** An agent trade's offer, by the game's id: an offer opened, accepted, or ended. Absent before 2026-12-13. */
  offerId?: string;
  /** A line saying how an offer of this agent's ended. */
  offerEnd?: OfferEnd;
  /**
   * The other agent of an agent trade or a crystal send, by id: what tells a move between our own agents from a trade
   * (the Trade tab keeps them apart). Absent before 2026-12-26, and where the line could not know it.
   */
  withId?: string;
  /** What moved in this agent's bag, by item id: plus in, minus out. Absent before 2026-12-26; the words say it too. */
  moves?: [string, number][];
}

/** Kept on disk, per agent. */
const KEPT = 1_000;
/** Shown on the Trade tab, which a dashboard poll carries every few seconds. */
const SHOWN = 200;

const log = agentLists<TransactionEvent>("transactions", KEPT, () =>
  // What this server held in memory before the log was kept on disk.
  shared("transaction-log", () => new Map<string, TransactionEvent[]>()),
);

/**
 * A trade sent while the agent still has a walk to the buyer is "pending" when the wait for it runs out, and the
 * next pass sends it again; when that one is confirmed, the pending line was the same sale on its way, and it goes.
 * Most sales left two lines, one marked unconfirmed (158 in the 24 hours to 2026-12-01).
 */
const SUPERSEDED_MS = 15 * 60_000;

export function noteTransaction(
  agentId: string,
  entry: Omit<TransactionEvent, "atMs">,
): void {
  const now = Date.now();
  if (entry.kind === "trade" && entry.status === "confirmed") {
    const merchant = `${entry.detail.split(" — ")[0]} — `;
    const list = log.get(agentId);
    const kept = list.filter((e) => !(e.kind === "trade" && e.status === "pending" && now - e.atMs < SUPERSEDED_MS && e.detail.startsWith(merchant)));
    if (kept.length !== list.length) log.set(agentId, kept);
  }
  log.add(agentId, { atMs: now, ...entry });
}

/**
 * A line written as a send goes, not confirmed, and the moment it went to find it again by. Written only once the
 * wait for the game was over, a restart during that wait, or an answer lost on its way back, left no line at all,
 * and the next press looked like the first (a peer review, 2026-12-17).
 */
export function noteSending(agentId: string, entry: Omit<TransactionEvent, "atMs" | "status">): number {
  const atMs = Date.now();
  log.add(agentId, { atMs, status: "pending", ...entry });
  return atMs;
}

/**
 * The line `noteSending` wrote, now saying how the send went: who it went to stays on it, and what moved is what the
 * settled line says (none for a refusal). A new line if it has gone meanwhile.
 */
export function settleSending(agentId: string, atMs: number, entry: Omit<TransactionEvent, "atMs">): void {
  const list = log.get(agentId);
  const i = list.findIndex((e) => e.atMs === atMs && e.kind === entry.kind && e.status === "pending");
  if (i < 0) return noteTransaction(agentId, entry);
  log.set(
    agentId,
    list.map((e, n) => {
      if (n !== i) return e;
      const kept: TransactionEvent = { ...e };
      delete kept.moves;
      return { ...kept, atMs, ...entry };
    }),
  );
}

/** The newest first — the most recent few for the Trade tab, or more for the history. */
export function getTransactionLog(agentId: string, limit = SHOWN): TransactionEvent[] {
  return log.get(agentId).slice(0, limit);
}
