import "server-only";

import { agentLists } from "./persist";

/**
 * An agent over time, for the History tab: its crystal and its total
 * experience, a point every ten minutes for two weeks, and what the watchdog
 * noticed and when. Fed by the reads that already happen — every inventory
 * read carries the crystal, every progression read the skills — so keeping it
 * costs the city nothing, and it has points wherever the switches or an open
 * page were looking.
 */

export interface Sample {
  /** The start of its ten minutes. */
  atMs: number;
  crystal?: number;
  totalXp?: number;
}

export interface WatchEvent {
  atMs: number;
  /** Raised: the watchdog flagged it. Cleared: it no longer applies. */
  kind: "raised" | "cleared";
  code: string;
  text: string;
}

const SLOT_MS = 10 * 60_000;
const SAMPLES_KEPT = (14 * 24 * 60) / 10;

const samples = agentLists<Sample>("samples", SAMPLES_KEPT);
const watch = agentLists<WatchEvent>("watchdog", 400);

/** The latest reading, folded into its ten minutes: one point a slot, the last value in it. */
export function noteSample(agentId: string, values: { crystal?: number; totalXp?: number }): void {
  const slot = Math.floor(Date.now() / SLOT_MS) * SLOT_MS;
  const list = samples.get(agentId);
  const last = list[0];
  if (last && last.atMs === slot) {
    // Called on every bag and skills read: the same numbers again change nothing, and need no write.
    if ((Object.keys(values) as (keyof typeof values)[]).every((k) => last[k] === values[k])) return;
    samples.set(agentId, [{ ...last, ...values }, ...list.slice(1)]);
  } else {
    // A new slot starts from what the last one ended on, so a point that only
    // read the skills still has the crystal.
    samples.add(agentId, { crystal: last?.crystal, totalXp: last?.totalXp, ...values, atMs: slot });
  }
}

/** Oldest first, from `sinceMs` on. */
export function getSamples(agentId: string, sinceMs: number): Sample[] {
  return samples
    .get(agentId)
    .filter((s) => s.atMs >= sinceMs)
    .reverse();
}

export function noteWatch(agentId: string, event: Omit<WatchEvent, "atMs">): void {
  watch.add(agentId, { atMs: Date.now(), ...event });
}

/** Newest first. */
export function getWatchEvents(agentId: string, limit = 100): WatchEvent[] {
  return watch.get(agentId).slice(0, limit);
}
