import "server-only";

import { keptRecord } from "./persist";
import type { Problem } from "./sense";
import { shared } from "./shared";

/**
 * The safety stop: while the game's data makes no sense to this app, nothing
 * automatic is sent.
 *
 * Written for the game's move to 3D, where a switch acting on places or lists
 * it misreads would be worse than one that waits. Every read of an agent, and
 * every new world file, is looked at as it arrives (sense.ts), so a switch is
 * held before it acts on one. The switches stay on: once the data has made
 * sense for a few minutes, they carry on by themselves.
 *
 * - What one agent's reads say holds that agent. Two agents, or the world
 *   file, hold them all: that is the game changing, not one agent's oddity.
 * - Places that make no sense leave eating and healing running, which need
 *   none; anything about the agent itself holds those too.
 * - A press by hand still goes: its owner is looking.
 * - "Carry on anyway" is for when this is wrong. It is remembered for the
 *   kinds of problem there were, until they have been gone for an hour; a new
 *   kind stops it again.
 *
 * The one place that enforces it is submitAction (control.ts). The loops also
 * ask, so that a craft queue or a placement waits rather than fails.
 */

/** How long the data must have made sense before the switches carry on. Shorter only in tests. */
const CLEAR_MS = (() => {
  const asked = Number(process.env.MCITY_SAFETY_CLEAR_MS);
  return Number.isFinite(asked) && asked >= 1_000 ? Math.min(asked, 10 * 60_000) : 3 * 60_000;
})();
const FORGET_IGNORED_MS = 60 * 60_000;
/**
 * An agent nobody has been able to read for this long is out of the world, and holds nothing: it is read again, and
 * looked at, before anything acts for it.
 */
const STALE_MS = 10 * 60_000;
/** Actions that need no place: allowed while only places make no sense. */
const NEEDS_NO_PLACE = new Set(["eat", "use_item"]);

interface Look {
  problems: Problem[];
  /** When it last made no sense, and since when it has been so on and off. */
  badAtMs: number;
  sinceMs: number;
  okAtMs: number;
}

/** `world`, or `<agentId>|<which read>`: the last bad look at each, kept until it has cleared. */
const looks = shared("safety-looks", () => new Map<string, Look>());
/** Problem codes the operator said to carry on through -> when each was last seen. */
const ignored = keptRecord<number>("safety-ignored");

const WORLD = "world";

/** What a look at `world`, or at one agent's read, found: nothing, when all made sense. */
export function noteLook(of: typeof WORLD | { agentId: string; read: string }, problems: Problem[]): void {
  const key = of === WORLD ? WORLD : `${of.agentId}|${of.read}`;
  const now = Date.now();
  const was = looks.get(key);
  if (problems.length) {
    looks.set(key, { problems, badAtMs: now, sinceMs: was?.sinceMs ?? now, okAtMs: 0 });
    for (const p of problems) {
      // Still there, so still carried on through. Now and then is enough: it is only for forgetting it an hour later.
      if (isIgnored(p) && now - (ignored.get(p.code) ?? 0) > 5 * 60_000) ignored.set(p.code, now);
    }
    return;
  }
  if (!was) return;
  was.okAtMs = now;
  if (now - was.badAtMs >= CLEAR_MS) looks.delete(key);
}

const isIgnored = (p: Problem) => Date.now() - (ignored.get(p.code) ?? 0) < FORGET_IGNORED_MS;
const agentOf = (key: string) => key.slice(0, key.indexOf("|"));

/** The problems that hold something now, by what they were found in. */
function live(withIgnored = false): { key: string; problems: Problem[]; sinceMs: number }[] {
  for (const [key, l] of looks) if (key !== WORLD && Date.now() - Math.max(l.badAtMs, l.okAtMs) > STALE_MS) looks.delete(key);
  return [...looks]
    .map(([key, l]) => ({ key, problems: withIgnored ? l.problems : l.problems.filter((p) => !isIgnored(p)), sinceMs: l.sinceMs }))
    .filter((l) => l.problems.length);
}

const holdsAll = (found: { key: string }[]) => found.some((l) => l.key === WORLD) || new Set(found.map((l) => agentOf(l.key))).size > 1;

export interface SafetyHold {
  /** Why, in a sentence. */
  text: string;
  /** Eating and healing carry on: only places make no sense. */
  feeds: boolean;
  sinceMs: number;
}

const sentence = (problems: Problem[]) => `Safety stop: the game's data no longer makes sense to this app (${[...new Set(problems.map((p) => p.text))].join("; ")}).`;

/** Whether automatic actions of this agent are held, and why. */
export function safetyHold(agentId: string): SafetyHold | null {
  if (!looks.size) return null;
  const found = live();
  const mine = holdsAll(found) ? found : found.filter((l) => agentOf(l.key) === agentId);
  if (!mine.length) return null;
  const problems = mine.flatMap((l) => l.problems);
  return { text: sentence(problems), feeds: problems.every((p) => p.about === "map"), sinceMs: Math.min(...mine.map((l) => l.sinceMs)) };
}

/** Why this automatic action may not be sent now, or null when it may. */
export function heldAction(agentId: string, kind: string): string | null {
  const hold = safetyHold(agentId);
  return hold && !(hold.feeds && NEEDS_NO_PLACE.has(kind)) ? hold.text : null;
}

export interface SafetyState {
  stopped: boolean;
  /** Every agent, or only those in `agentIds`. */
  everyone: boolean;
  agentIds: string[];
  sinceMs: number | null;
  reasons: string[];
  feeds: boolean;
  /** Something makes no sense, and the operator said to carry on. */
  ignored: boolean;
}

export function safetyState(): SafetyState {
  const found = live();
  const all = live(true);
  const shown = found.length ? found : all;
  const problems = shown.flatMap((l) => l.problems);
  return {
    stopped: found.length > 0,
    everyone: holdsAll(found),
    agentIds: [...new Set(found.filter((l) => l.key !== WORLD).map((l) => agentOf(l.key)))],
    sinceMs: shown.length ? Math.min(...shown.map((l) => l.sinceMs)) : null,
    reasons: [...new Set(problems.map((p) => p.text))],
    feeds: problems.every((p) => p.about === "map"),
    ignored: !found.length && all.length > 0,
  };
}

/** Carry on through the problems there are now — or, with false, stop for them again. */
export function carryOn(on: boolean): void {
  for (const l of live(true)) for (const p of l.problems) ignored.set(p.code, on ? Date.now() : 0);
}

/** The agents whose reads are still waited on to make sense again: for the watchdog to look at. */
export const agentsInDoubt = (): string[] => [...new Set([...looks.keys()].filter((k) => k !== WORLD).map(agentOf))];
