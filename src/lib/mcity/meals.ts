import "server-only";

import { readFileSync } from "node:fs";

import { shared } from "./shared";
import { writeAtomic } from "./write-atomic";
import { dataPath } from "./data-dir";

/**
 * What agents eat.
 *
 * Since the game update of 2026-12-10 (skill 2026-12-10T03:09:04Z) the
 * inventory read names every item the game lets agents eat (`foodItemIds`), and
 * the skill's own food behaviours count only those. That list is kept here as
 * it is read (`noteFoodIds`). It held the same 100 items as "anything with a
 * hunger restore" the day it came, mushrooms and rooftop tomato soup among them.
 *
 * Food the game will not eat is still learned, should its list and its meals
 * ever disagree again. In October a mushroom was refused every meal: an agent
 * starving at hunger 100 with 66 mushrooms and its last fish gone was told
 * "not enough edible food to eat" for half an hour. What was carried when a
 * meal was refused for want of food goes on the list, and comes off again the
 * moment the game is seen to eat it. Kept on disk, so a restart does not forget
 * it. What was learned before the game published its list was let go once,
 * since the list says otherwise (`LEARNED_SINCE`): a meal refused again puts an
 * item straight back.
 */
const FILE = dataPath("meals.json");
/** Refusals learned before this were dropped once: mushrooms and rooftop tomato soup, both on the game's food list. */
const LEARNED_SINCE = "2026-12-10";

const store = shared("meals", () => ({
  refused: null as Set<string> | null,
  timer: null as ReturnType<typeof setTimeout> | null,
  since: undefined as string | undefined,
}));

/** The game's food list, from the latest inventory read that carried one. */
const food = shared("meals-food", () => ({ ids: null as ReadonlySet<string> | null }));

function refused(): Set<string> {
  if (!store.refused || store.since !== LEARNED_SINCE) {
    let kept: string[] = [];
    try {
      const file = JSON.parse(readFileSync(FILE, "utf8")) as { refused?: string[]; since?: string };
      if (file.since === LEARNED_SINCE && Array.isArray(file.refused)) kept = file.refused;
    } catch {
      // None yet.
    }
    const reset = store.since !== LEARNED_SINCE;
    store.refused = new Set(kept);
    store.since = LEARNED_SINCE;
    if (reset) save();
  }
  return store.refused;
}

function save(): void {
  if (store.timer) return;
  store.timer = setTimeout(() => {
    store.timer = null;
    void writeAtomic(FILE, JSON.stringify({ since: LEARNED_SINCE, refused: [...refused()].sort() }, null, 2)).catch(() => null);
  }, 2_000);
  store.timer.unref?.();
}

/** The game's own list of what agents can eat, as an inventory read gave it. */
export function noteFoodIds(ids: unknown): void {
  if (!Array.isArray(ids) || !ids.length) return;
  const next = ids.map(String);
  const was = food.ids;
  if (was && was.size === next.length && next.every((id) => was.has(id))) return;
  food.ids = new Set(next);
}

/** Everything the game lets agents eat, once an inventory read has said; null before then. */
export function gameFoodIds(): ReadonlySet<string> | null {
  return food.ids;
}

/** Whether the game will eat this — as far as has been seen. */
export function eatable(itemId: string): boolean {
  return !refused().has(itemId);
}

/** A meal refused for want of food: none of what was carried is food the game will eat. */
export function noteRefusedMeal(carried: readonly string[]): void {
  const list = refused();
  const before = list.size;
  for (const id of carried) list.add(id);
  if (list.size !== before) save();
}

/** A meal the game took: whatever it ate is food after all. */
export function noteMeal(itemId: string | null | undefined): void {
  if (itemId && refused().delete(itemId)) save();
}
