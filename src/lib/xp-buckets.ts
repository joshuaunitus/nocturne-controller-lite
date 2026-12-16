/** Experience gained in one skill, seen at `atMs`: earned at some point since the look before, `sinceMs`. */
export interface Gain {
  atMs: number;
  sinceMs?: number;
  skill: string;
  xp: number;
}

/**
 * Gains shared out over stretches of time, by skill. One seen moments after
 * the look before it lands where it was seen. One that came in after a stretch
 * nobody looked is spread over that stretch — on 2026-12-04 an agent's 38
 * minutes of hunting stood as one column, and counted in full in an hour it
 * had begun before. What was earned before `fromMs` is left out.
 */
export function shareOut(gains: readonly Gain[], starts: readonly number[], bucketMs: number, fromMs: number): Map<number, Record<string, number>> {
  const out = new Map<number, Record<string, number>>(starts.map((s) => [s, {}]));
  const add = (start: number, skill: string, xp: number) => {
    const into = out.get(start)!;
    into[skill] = (into[skill] ?? 0) + xp;
  };
  for (const g of gains) {
    const since = Math.min(g.sinceMs ?? g.atMs, g.atMs);
    const span = g.atMs - since;
    for (const start of starts) {
      const end = start + bucketMs;
      if (span <= 0) {
        if (g.atMs >= Math.max(start, fromMs) && g.atMs < end) add(start, g.skill, g.xp);
        continue;
      }
      const overlap = Math.min(g.atMs, end) - Math.max(since, start, fromMs);
      if (overlap > 0) add(start, g.skill, (g.xp * overlap) / span);
    }
  }
  return out;
}
