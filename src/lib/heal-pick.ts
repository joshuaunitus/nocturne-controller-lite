/**
 * Which carried heal to use — one rule for every press and switch that heals:
 * the Pad, the heal switch and the Agents page's Heal. The smallest that
 * covers what is missing, so a big one is not spent on a scratch; the
 * biggest, when none covers it. Two that heal the same — the Gel and Reagent
 * salves, say — go by the one carried most, so the main supply is drawn on
 * and a stray few wait.
 *
 * Shared by the server and the page, so what the Pad says it will use is what
 * the switch would use too.
 */
export function pickHeal<T extends { restores: number; carried: number }>(stock: readonly T[], missing: number): T | null {
  const usable = stock.filter((h) => h.restores > 0 && h.carried > 0);
  const covering = usable.filter((h) => h.restores >= missing);
  const pool = covering.length ? covering : usable;
  if (!pool.length) return null;
  const restores = covering.length ? Math.min(...pool.map((h) => h.restores)) : Math.max(...pool.map((h) => h.restores));
  return pool.filter((h) => h.restores === restores).reduce((a, b) => (b.carried > a.carried ? b : a));
}

/** Below this share of full health a heal never waits, spilled or not. */
const NEVER_WAIT_BELOW = 0.5;

/**
 * Whether a heal can wait: it would restore more than is missing, and the
 * agent is not low. One agent, healing below 86% of 110, took a 24 salve at 94
 * and lost 8 of it. A little more missing and the whole salve lands — so the
 * threshold is the soonest a heal may come, and a whole one is the rule.
 */
export function healCanWait(restores: number, health: number, maxHealth: number): boolean {
  return restores > maxHealth - health && health / Math.max(1, maxHealth) >= NEVER_WAIT_BELOW;
}
