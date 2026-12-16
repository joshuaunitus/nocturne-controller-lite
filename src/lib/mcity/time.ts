/**
 * Tick → wall-clock conversion.
 *
 * MEASURED, not assumed. Sampling `/api/stats` six times at 10-second intervals
 * gave 2.00 ticks/second with near-zero variance (21, 20, 21, 21, 21 ticks per
 * 10.4s). The observer reports `tick` and `sequence` as the same number, which
 * makes it look like an event counter — it is not; it advances on a clock.
 *
 * Derived durations sanity-check as believable game values: resource nodes take
 * 1.5–6s to work and 9–17s to regenerate; enemies respawn in 10–30s.
 *
 * Caveat worth keeping: the 2/sec rate is directly measured, but the assumption
 * that `workTicks` / `regenerationTicks` / `respawnTicks` use this same unit is
 * inference from their naming. It has not been verified by timing a gather
 * end-to-end. Re-check before relying on it for anything precise.
 */
export const TICK_MS = 500;

/** "just now" / "12s ago" / "3m ago" — for data freshness. */
export function formatAgo(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 3) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.floor(m / 60)}h ago`;
}
