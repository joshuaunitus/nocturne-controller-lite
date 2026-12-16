import "server-only";

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { shared } from "./shared";
import { writeAtomic, writeAtomicSync } from "./write-atomic";
import { dataPath } from "./data-dir";

/**
 * Per-agent lists kept on disk as well as in memory, newest first and capped,
 * so a restart of this server keeps what it has seen: the transactions, the
 * experience gained, what the switches did and what the watchdog noticed.
 * Until now each lived in memory only, and the morning after an overnight
 * restart there was nothing to look back on.
 *
 * One file a list under `.data/history`, read once on first use and written
 * half a minute after a change, so a burst of entries is one write. A list that
 * lived in memory before it was kept on disk can be handed over once, the
 * first time there is no file, so switching to this loses nothing.
 */
export interface AgentLists<T> {
  get(agentId: string): T[];
  /** Replace an agent's list, kept newest first and cut to the cap. */
  set(agentId: string, entries: T[]): void;
  /** One more at the front. */
  add(agentId: string, entry: T): void;
  /** Every agent's list. */
  all(): Map<string, T[]>;
}

const DIR = dataPath("history");

/**
 * How long after a change a file is written. Five seconds was a write of
 * every history file every few seconds while the agents worked — xp.json,
 * the samples and the item log, about 4 MB, rewritten whole each time:
 * 55 MB a minute measured on 2026-11-24, for lists the pages read from
 * memory anyway. Half a minute cuts that sixfold, and a server stopped on
 * purpose writes what is pending before it goes (`writeSoon`).
 *
 * The desktop app may ask for less (MCITY_HISTORY_SAVE_MS, 5 to 60 seconds):
 * on Linux it asks for 15, because a logout can end it when the display or
 * the session bus goes away, with no chance to save on the way out.
 */
const SAVE_AFTER_MS = (() => {
  const asked = Number(process.env.MCITY_HISTORY_SAVE_MS);
  return Number.isFinite(asked) && asked >= 5_000 && asked <= 60_000 ? asked : 30_000;
})();

/**
 * What has changed and not yet been written, by file. Next stops the server
 * through process.exit — on Ctrl+C as on a restart — so the exit handler
 * writes these then, at once. Only a crash or a kill loses the last half
 * minute's changes.
 */
const unsaved = shared("persist-unsaved", () => ({ hooked: false, files: new Map<string, () => string>() }));

/** Write `file` SAVE_AFTER_MS after the first change since it was last written: a burst of changes is one write. */
export function writeSoon(holder: { timer: ReturnType<typeof setTimeout> | null }, file: string, text: () => string): void {
  unsaved.files.set(file, text);
  if (!unsaved.hooked) {
    unsaved.hooked = true;
    process.once("exit", () => {
      for (const [f, t] of unsaved.files) {
        try {
          writeAtomicSync(f, t());
        } catch {
          // Lost, as a crash would lose it.
        }
      }
    });
  }
  if (holder.timer) return;
  holder.timer = setTimeout(() => {
    holder.timer = null;
    unsaved.files.delete(file);
    void writeAtomic(file, text()).catch(() => undefined);
  }, SAVE_AFTER_MS);
  holder.timer.unref?.();
}

export function agentLists<T>(
  name: string,
  limit: number,
  /** What was kept in memory before this list was kept on disk, to start from. */
  seed?: () => Map<string, T[]> | undefined,
): AgentLists<T> {
  const file = join(DIR, `${name}.json`);
  const store = shared(`agent-lists:${name}`, () => ({
    lists: null as Map<string, T[]> | null,
    timer: null as ReturnType<typeof setTimeout> | null,
  }));

  const load = (): Map<string, T[]> => {
    if (store.lists) return store.lists;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, T[]>;
      store.lists = new Map(Object.entries(raw).map(([id, list]) => [id, Array.isArray(list) ? list : []]));
    } catch {
      // No file yet, or a bad one: start from what memory held, if anything.
      store.lists = new Map([...(seed?.() ?? new Map<string, T[]>())].map(([id, list]) => [id, list.slice(0, limit)]));
      if (store.lists.size) save();
    }
    return store.lists;
  };

  const save = (): void => writeSoon(store, file, () => JSON.stringify(Object.fromEntries(load())));

  return {
    get: (agentId) => load().get(agentId) ?? [],
    set: (agentId, entries) => {
      load().set(agentId, entries.slice(0, limit));
      save();
    },
    add: (agentId, entry) => {
      const lists = load();
      lists.set(agentId, [entry, ...(lists.get(agentId) ?? [])].slice(0, limit));
      save();
    },
    all: () => load(),
  };
}

/**
 * One small record kept on disk the same way — a map of anything by key,
 * written half a minute after it changes.
 */
export function keptRecord<T>(name: string, seed?: () => Record<string, T> | undefined) {
  const file = join(DIR, `${name}.json`);
  const store = shared(`kept-record:${name}`, () => ({
    data: null as Record<string, T> | null,
    timer: null as ReturnType<typeof setTimeout> | null,
  }));
  const load = (): Record<string, T> => {
    if (store.data) return store.data;
    try {
      store.data = JSON.parse(readFileSync(file, "utf8")) as Record<string, T>;
    } catch {
      store.data = { ...(seed?.() ?? {}) };
    }
    return store.data;
  };
  const save = (): void => writeSoon(store, file, () => JSON.stringify(load()));
  return {
    get: (key: string): T | undefined => load()[key],
    set: (key: string, value: T): void => {
      load()[key] = value;
      save();
    },
    all: (): Record<string, T> => load(),
  };
}
