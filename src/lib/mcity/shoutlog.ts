import "server-only";

import { readFile } from "node:fs/promises";

import { shared } from "./shared";
import { writeAtomic } from "./write-atomic";
import { dataPath } from "./data-dir";

/**
 * Every shout heard: who, where, when and what. A shout goes to everyone in
 * a space and starts no conversation, so the game keeps no record of it to
 * read back — the only way to have one is to write each down as it goes by
 * on the live feed. So the log holds what was shouted while the controller
 * was watching the feed (a field view open, a placement running), plus every
 * shout sent from here.
 *
 * Kept on disk, newest last, trimmed to the most recent few thousand.
 */

export interface Shout {
  id: string;
  /** When it was shouted, by the game's clock where it said. */
  atMs: number;
  agentId: string;
  name: string;
  /** Where it was heard; null when the feed did not say. */
  spaceId: string | null;
  text: string;
}

const FILE = dataPath("shout-log.json");
const KEEP = 3000;
/** Sleep shouts kept, apart from the rest, so they never push real ones out. */
const KEEP_SLEEP = 200;
/** The same shout from the feed and from our own send, this close together, is one shout. */
const SAME_MS = 60_000;
const SAVE_AFTER_MS = 5_000;

const store = shared("shout-log", () => ({
  list: null as Shout[] | null,
  loading: null as Promise<Shout[]> | null,
  saveTimer: null as ReturnType<typeof setTimeout> | null,
}));

async function load(): Promise<Shout[]> {
  if (store.list) return store.list;
  store.loading ??= readFile(FILE, "utf8")
    .then((raw) => JSON.parse(raw) as Shout[])
    .catch(() => [] as Shout[])
    .then((list) => (store.list ??= Array.isArray(list) ? list : []));
  return store.loading;
}

function saveSoon(): void {
  if (store.saveTimer) return;
  store.saveTimer = setTimeout(() => {
    store.saveTimer = null;
    const list = store.list;
    if (!list) return;
    void writeAtomic(FILE, JSON.stringify(list)).catch(() => null);
  }, SAVE_AFTER_MS);
  store.saveTimer.unref?.();
}

/** Write one down — unless it is already there, by id or as the same words from the same agent. */
export async function noteShout(s: Shout): Promise<void> {
  const list = await load();
  const dupe = list.some(
    (o) => o.id === s.id || (o.agentId === s.agentId && o.text === s.text && Math.abs(o.atMs - s.atMs) < SAME_MS),
  );
  if (dupe) return;
  list.push(s);
  // Mostly in order already; a send noted before its feed line lands may not be.
  if (list.length > 1 && list[list.length - 2].atMs > s.atMs) list.sort((a, b) => a.atMs - b.atMs);
  if (isSleepShout(s.text)) {
    let extra = list.filter((o) => isSleepShout(o.text)).length - KEEP_SLEEP;
    for (let i = 0; extra > 0 && i < list.length; ) {
      if (isSleepShout(list[i].text)) {
        list.splice(i, 1);
        extra -= 1;
      } else i += 1;
    }
  }
  if (list.length > KEEP) list.splice(0, list.length - KEEP);
  saveSoon();
}

/**
 * The game's own shout when an agent falls asleep: its status emoji, "😴",
 * said to the room — almost always the agent's own, sometimes the Charging
 * House. Nearly every shout is one, so they are hidden unless asked for.
 */
export const isSleepShout = (text: string) => /^[\s😴💤]+$/u.test(text);

/**
 * Newest first; in one space, or everywhere; sleep shouts left out unless
 * asked for. `sleeping` is how many of those there are in the same place.
 */
export async function readShouts({
  spaceId,
  limit = 200,
  withSleep = false,
}: { spaceId?: string | null; limit?: number; withSleep?: boolean } = {}): Promise<{
  shouts: Shout[];
  sleeping: number;
}> {
  const list = await load();
  const shouts: Shout[] = [];
  let sleeping = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    const s = list[i];
    if (spaceId && s.spaceId !== spaceId) continue;
    const asleep = isSleepShout(s.text);
    if (asleep) sleeping += 1;
    if (asleep && !withSleep) continue;
    if (shouts.length < limit) shouts.push(s);
  }
  return { shouts, sleeping };
}
