import "server-only";

import { readFileSync } from "node:fs";

import { noteSample } from "./history";
import { writeSoon } from "./persist";
import { shared } from "./shared";
import { dataPath } from "./data-dir";

/**
 * What came into the bag and what went out, and when.
 *
 * The game keeps no history of a bag — only what is in it now — and its event
 * feed holds the last few seconds at most. So, as the xp log does with skill
 * totals, every read of an agent's inventory is compared with the last one,
 * whoever made it: an open dashboard, an automation pass, the craft queue.
 * The difference is an entry.
 *
 * A gatherer's bag changes every few seconds, so a change shaped like the
 * last one — the same items, going the same way — is folded into it for a
 * while: "Log +37 over twelve minutes" rather than thirty-seven lines. What
 * each change was (gathered, crafted, sold) is read off its shape when the log
 * is shown, where the game's catalogue is at hand.
 *
 * Kept on disk, with the last reading, so a restart neither loses the log nor
 * opens it with a fabricated "+2,907 planks".
 */

export interface ItemChange {
  itemId: string;
  delta: number;
  /** How many were in the bag after it. */
  total: number;
}

export interface ItemLogEntry {
  /** The latest change folded in. */
  atMs: number;
  /** The first, when several were folded together. */
  firstAtMs: number;
  changes: ItemChange[];
  /** Reads folded into this entry. */
  count: number;
  /**
   * Found on the first read after a long gap — the controller was off, or
   * nobody looked — so it is the sum of everything in between, not one event.
   */
  away?: boolean;
}

/**
 * A trade with another agent seen done through this server, as it moved this
 * agent's bag. The game holds nothing back while an offer is open (its docs:
 * "No escrow"), so both sides change in one read, shaped like a craft, a sale
 * or a purchase; this is how the log tells a trade from those.
 */
export interface TradeMark {
  atMs: number;
  /** The other agent, by name and id. */
  with: string;
  withId: string;
  /** What it moved in this bag: [itemId, delta]. */
  moves: [string, number][];
}

interface AgentLog {
  seen: { tick: number; atMs: number; items: Record<string, number> } | null;
  entries: ItemLogEntry[];
  /** Newest first. Absent in a log kept before 2026-12-12. */
  trades?: TradeMark[];
}

const FILE = dataPath("item-log.json");
const LOG_LIMIT = 300;
const TRADE_LIMIT = 60;
/** How long a run of like changes keeps folding into one line. */
const FOLD_MS = 15 * 60_000;
/** A gap between reads this long means the in-between went unwatched. */
const AWAY_MS = 10 * 60_000;

const store = shared("item-log", () => ({
  loaded: false,
  logs: new Map<string, AgentLog>(),
}));

function load(): Map<string, AgentLog> {
  if (store.loaded) return store.logs;
  store.loaded = true;
  try {
    const raw = JSON.parse(readFileSync(FILE, "utf8")) as Record<string, AgentLog>;
    for (const [id, log] of Object.entries(raw)) store.logs.set(id, log);
  } catch {
    // No file yet, or a bad one: start empty.
  }
  return store.logs;
}

/**
 * Every bag read changes the reading kept, so this was a write of the whole
 * log three seconds after every read — every few seconds while any agent
 * worked. Now with the history lists: half a minute, and written at once if
 * the server stops on purpose.
 */
const saving = shared("item-log-saving", () => ({ timer: null as ReturnType<typeof setTimeout> | null }));

function saveSoon(): void {
  writeSoon(saving, FILE, () => JSON.stringify(Object.fromEntries(store.logs)));
}

/** The shape of a change: which items, and which way each went. */
const shapeOf = (changes: ItemChange[]) =>
  changes
    .map((c) => `${c.itemId}${c.delta > 0 ? "+" : "-"}`)
    .sort()
    .join(",");

/**
 * Only things coming in, and no crystal: gathering, mostly. Runs of these
 * fold together whatever the items, so an agent taking turns between sources
 * — a flux junction and solar array — is one line a quarter hour, not
 * one every few seconds, and the log holds hours rather than minutes.
 */
const allIn = (changes: ItemChange[]) => changes.every((c) => c.delta > 0 && c.itemId !== "crystal");

/** Hand over a bag just read. Called for every inventory read. */
export function noteInventory(agentId: string, items: Record<string, number>, tick: number): void {
  const logs = load();
  const log = logs.get(agentId) ?? { seen: null, entries: [] };
  logs.set(agentId, log);
  const now = Date.now();
  const before = log.seen;

  // Reads can land out of order; an older one says nothing new.
  if (before && tick <= before.tick) return;
  log.seen = { tick, atMs: now, items: { ...items } };
  // The crystal, for the history chart.
  noteSample(agentId, { crystal: items.crystal ?? 0 });
  if (!before) {
    saveSoon();
    return;
  }

  const changes: ItemChange[] = [];
  for (const id of new Set([...Object.keys(before.items), ...Object.keys(items)])) {
    const delta = (items[id] ?? 0) - (before.items[id] ?? 0);
    if (delta) changes.push({ itemId: id, delta, total: items[id] ?? 0 });
  }
  if (!changes.length) {
    // Nothing moved, but the reading is newer: keep it, lazily.
    saveSoon();
    return;
  }

  const away = now - before.atMs > AWAY_MS;
  const last = log.entries[0];
  if (
    !away &&
    last &&
    !last.away &&
    now - last.firstAtMs < FOLD_MS &&
    (shapeOf(last.changes) === shapeOf(changes) || (allIn(last.changes) && allIn(changes)))
  ) {
    for (const c of changes) {
      const into = last.changes.find((x) => x.itemId === c.itemId);
      if (into) {
        into.delta += c.delta;
        into.total = c.total;
      } else {
        last.changes.push({ ...c });
      }
    }
    last.atMs = now;
    last.count += 1;
  } else {
    log.entries.unshift({ atMs: now, firstAtMs: now, changes, count: 1, ...(away ? { away: true } : {}) });
    log.entries = log.entries.slice(0, LOG_LIMIT);
  }
  saveSoon();
}

export function getItemLog(agentId: string): ItemLogEntry[] {
  return load().get(agentId)?.entries ?? [];
}

/**
 * Note a trade seen done, for an agent whose bag this server reads (one with a
 * log: ours); any other is left out, so the file never fills with strangers.
 */
export function noteTrade(agentId: string, mark: Omit<TradeMark, "atMs">): void {
  const log = load().get(agentId);
  const moves = mark.moves.filter(([, d]) => d !== 0);
  if (!log || !moves.length) return;
  log.trades = [{ ...mark, moves, atMs: Date.now() }, ...(log.trades ?? [])].slice(0, TRADE_LIMIT);
  saveSoon();
}

export function getTradeMarks(agentId: string): TradeMark[] {
  return load().get(agentId)?.trades ?? [];
}

/**
 * The last bag read of an agent, whoever read it, and when; null before the first. Crystal included. After a
 * restart it is the one kept on disk, as old as it is: its `atMs` says so.
 */
export function lastBag(agentId: string): { atMs: number; items: Record<string, number> } | null {
  const seen = load().get(agentId)?.seen;
  return seen ? { atMs: seen.atMs, items: seen.items } : null;
}
