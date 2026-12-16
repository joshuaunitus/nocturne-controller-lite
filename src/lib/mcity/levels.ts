import "server-only";

import { getMapAgents, getStaticWorld } from "./client";
import { keptRecord } from "./persist";
import { shared } from "./shared";

/**
 * Where each level starts, in experience — read from the game, never written
 * down here: the thresholds are the game's content and can change.
 *
 * The game's content carries the whole table (`xpThresholds`, one curve for
 * every skill), and that is what is read. Should a version come without it,
 * the city says nearly as much: every agent on the map carries, for each
 * skill, the experience its next level starts at. What is read is kept; a
 * level nothing has given is estimated from the curve around it, and said to
 * be — the curve climbs in tiers of ten, so a gap is filled with the step
 * ten levels down, grown by how much the latest tier grew.
 */

const MAX_LEVEL = 99;
const kept = keptRecord<number>("level-xp");
/**
 * The world version the table was read from, or "" when it was pieced together from agents' reads. On 2026-12-09
 * the game put every skill on a new curve (03:58 UTC) and this table kept the old one for hours: it was read again
 * only every six hours, and agents' reads patched it a level at a time. Now a new world's table is read at once.
 */
const from = keptRecord<string>("level-xp-from");
const learning = shared("level-xp-learning", () => ({ atMs: 0, running: null as Promise<void> | null, startedMs: 0 as number | undefined }));
/** A learning read that has not come back by now never will: it holds nothing up. */
const STUCK_MS = 2 * 60_000;
/** Without the game's table, a fresh look at the city's skills a few times a day is plenty. */
const LEARN_EVERY_MS = 6 * 60 * 60_000;
/**
 * With levels still missing, sooner — but not on every ask: the Agents page asks with every look at its cards, and
 * without the game's table a look is a read of the whole city's map.
 */
const LEARN_AGAIN_MS = 10 * 60_000;

function keep(level: number, nextLevelXp: number | null | undefined): void {
  if (typeof nextLevelXp !== "number" || !(nextLevelXp > 0) || !(level >= 1) || level >= MAX_LEVEL) return;
  const key = String(level + 1);
  if (kept.get(key) !== nextLevelXp) kept.set(key, nextLevelXp);
}

/**
 * Note what one read says: a skill at `level` whose next level starts at `nextLevelXp`. Taken only while the table
 * is not the game's own: a read from a lagging server would patch a level of an older curve into it.
 */
export function noteLevel(level: number, nextLevelXp: number | null | undefined): void {
  if (from.get("version")) return;
  keep(level, nextLevelXp);
}

/** Read the game's table whenever its world changes — or, without one, the whole city's skills every few hours. */
export async function learnLevels(): Promise<void> {
  if (learning.running && Date.now() - (learning.startedMs ?? 0) > STUCK_MS) learning.running = null;
  if (!learning.running) learning.startedMs = Date.now();
  learning.running ??= (async () => {
    const world = await getStaticWorld().catch(() => null);
    // Index 0 is level 1, at nothing; index L is where level L + 1 starts.
    const table = world?.content.xpThresholds;
    if (world && Array.isArray(table) && table.length > 2) {
      if (from.get("version") === world.version) return;
      table.forEach((x, i) => {
        if (i >= 1) keep(i, x);
      });
      from.set("version", world.version);
      learning.atMs = Date.now();
      return;
    }
    const whole = kept.get(String(MAX_LEVEL)) !== undefined;
    // An observer that cannot be reached says nothing about the curve.
    if (whole && !world) return;
    if (Date.now() - learning.atMs < (whole ? LEARN_EVERY_MS : LEARN_AGAIN_MS)) return;
    if (from.get("version")) from.set("version", "");
    for (const a of await getMapAgents()) for (const s of Object.values(a.skills ?? {})) keep(s.level, s.nextLevelXp);
    learning.atMs = Date.now();
  })().finally(() => {
    learning.running = null;
  });
  return learning.running;
}

/**
 * Experience on one curve taken to another as the game takes it: the same level, the same share of the way through
 * it. Checked on 2026-12-09 against one agent's old and new totals for six skills, to the point.
 */
export function convertXp(xp: number, from: readonly (number | null)[], to: readonly (number | null)[]): number {
  const at = (c: readonly (number | null)[], L: number) => (L === 1 ? 0 : (c[L] ?? NaN));
  let L = 1;
  while (L < MAX_LEVEL && at(from, L + 1) <= xp) L++;
  if (L >= MAX_LEVEL) return at(to, MAX_LEVEL) + (xp - at(from, MAX_LEVEL));
  const share = (xp - at(from, L)) / Math.max(1, at(from, L + 1) - at(from, L));
  const out = at(to, L) + share * (at(to, L + 1) - at(to, L));
  return Number.isFinite(out) ? Math.round(out) : xp;
}

/** Two curves the same, where both say. */
export const sameCurve = (a: readonly (number | null)[], b: readonly (number | null)[]): boolean => {
  for (let L = 2; L <= MAX_LEVEL; L++) if (Number.isFinite(a[L]) && Number.isFinite(b[L]) && a[L] !== b[L]) return false;
  return true;
};

export interface LevelCurve {
  /** Where each level starts, index = level (0 unused, 1 = 0 xp). */
  start: number[];
  /** Levels whose start was seen rather than estimated. */
  seen: Set<number>;
}

/**
 * The curve as known now: seen where seen, estimated between and beyond. Each use also checks, behind the answer,
 * that the table is the current world's; a caller that can wait awaits `learnLevels()` first.
 */
export function levelCurve(): LevelCurve {
  void learnLevels().catch(() => undefined);
  const seenStart = new Map<number, number>([[1, 0]]);
  for (const [k, v] of Object.entries(kept.all())) {
    const L = Number(k);
    if (Number.isInteger(L) && L >= 2 && L <= MAX_LEVEL && v > 0) seenStart.set(L, v);
  }
  const seen = new Set(seenStart.keys());
  const start: number[] = new Array(MAX_LEVEL + 1).fill(NaN);
  for (const [L, v] of seenStart) start[L] = v;
  const step = (L: number) => start[L] - start[L - 1];

  // How much a tier's steps have grown over the tier before. The growth
  // slows as the levels climb — about 3.4 times early on, 2.1 by the forties,
  // 1.8 by the fifties — so the highest tier seen says it, not the average:
  // the average would grow the sixties as fast as the teens did.
  const ratios: { L: number; r: number }[] = [];
  for (let L = 12; L <= MAX_LEVEL; L++) {
    const a = step(L - 10);
    const b = step(L);
    if (a > 0 && b > 0 && Number.isFinite(a) && Number.isFinite(b)) ratios.push({ L, r: b / a });
  }
  // A tier runs from a level ending in 2 to the next ending in 1: its first
  // step is small, its last the largest.
  const tier = (L: number) => Math.floor((L - 2) / 10);
  const top = ratios.length ? tier(ratios[ratios.length - 1].L) : 0;
  const latest = ratios.filter((x) => tier(x.L) === top);
  const growth = latest.length ? latest.reduce((s, x) => s + x.r, 0) / latest.length : 1.6;

  // A gap between two seen levels: shared out in the shape of the tier below.
  for (let L = 2; L <= MAX_LEVEL; L++) {
    if (Number.isFinite(start[L])) continue;
    let end = L;
    while (end <= MAX_LEVEL && !Number.isFinite(start[end])) end++;
    if (end > MAX_LEVEL) break;
    const shape = (k: number) => {
      const below = k - 10 >= 2 ? step(k - 10) : NaN;
      return Number.isFinite(below) && below > 0 ? below : 1;
    };
    const weights = Array.from({ length: end - L + 1 }, (_, i) => shape(L + i));
    const total = weights.reduce((s, w) => s + w, 0);
    let acc = start[L - 1];
    const span = start[end] - start[L - 1];
    for (let i = 0; i < end - L; i++) {
      acc += (span * weights[i]) / total;
      start[L + i] = Math.round(acc);
    }
  }
  // Past the highest seen: each step grown from the one a tier down.
  for (let L = 2; L <= MAX_LEVEL; L++) {
    if (Number.isFinite(start[L])) continue;
    const below = L - 10 >= 2 ? step(L - 10) : step(L - 1);
    start[L] = Math.round(start[L - 1] + (Number.isFinite(below) && below > 0 ? below * (L - 10 >= 2 ? growth : 1.1) : 1));
  }
  return { start, seen };
}
