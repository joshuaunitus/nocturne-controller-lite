import "server-only";

import { keptRecord } from "./persist";

/**
 * The game's agent skill, and whether it has moved on from the one this
 * controller was written against.
 *
 * The game publishes its rules for agents as a versioned skill, and the
 * version of the newest rides on every context read. Updates have changed
 * the ground under this controller before — the October one moved gathering
 * to a source id and broke the gather switch until it was adapted — so a
 * newer one is worth knowing about the day it lands, not when something stops
 * working. Each context read hands its version here; the Agents page says so
 * when it is newer than this controller's, until the operator has looked.
 */

/** The skill version this controller was last adapted to. Moved on whenever it is adapted again. */
export const BUILT_FOR = "2026-12-12T12:10:42Z";

export interface SkillVersion {
  version: string;
  /** The new SKILL.md, to read what changed. */
  updateUrl: string | null;
  bundleUrl: string | null;
}

export interface SkillStatus {
  builtFor: string;
  latest: SkillVersion | null;
  seenAtMs: number | null;
  /** Newer than this controller's, and not yet marked as looked at. */
  newer: boolean;
}

const kept = keptRecord<{ latest: SkillVersion; seenAtMs: number; acknowledged?: string }>("skill-version");

/** A context read's `latestSkillVersion`, whoever made the read. */
export function noteSkillVersion(raw: unknown): void {
  if (!raw || typeof raw !== "object") return;
  const v = raw as Record<string, unknown>;
  if (typeof v.version !== "string" || !v.version) return;
  const was = kept.get("game");
  // Kept as it is most of the time; only the clock moves, written now and then.
  if (was && was.latest.version === v.version && Date.now() - was.seenAtMs < 10 * 60_000) return;
  kept.set("game", {
    ...was,
    latest: {
      version: v.version,
      updateUrl: typeof v.updateUrl === "string" ? v.updateUrl : null,
      bundleUrl: typeof v.bundleUrl === "string" ? v.bundleUrl : null,
    },
    seenAtMs: Date.now(),
  });
}

/** Versions are ISO times, so later sorts later. */
const after = (a: string, b: string) => Date.parse(a) > Date.parse(b);

export function skillStatus(): SkillStatus {
  const game = kept.get("game");
  const latest = game?.latest ?? null;
  return {
    builtFor: BUILT_FOR,
    latest,
    seenAtMs: game?.seenAtMs ?? null,
    newer: !!latest && after(latest.version, BUILT_FOR) && game?.acknowledged !== latest.version,
  };
}

/** The operator has seen this version: stop saying so until the next. */
export function acknowledgeSkillVersion(version: string): void {
  const game = kept.get("game");
  if (game && game.latest.version === version) kept.set("game", { ...game, acknowledged: version });
}

/** How long since a context read last said, for whoever wants to ask again. */
export function skillVersionAgeMs(): number {
  const seen = kept.get("game")?.seenAtMs;
  return seen ? Date.now() - seen : Number.POSITIVE_INFINITY;
}
