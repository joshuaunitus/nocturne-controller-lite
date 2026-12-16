import "server-only";

import type { SpeechStatus } from "@/lib/speech-rules";

import { shared } from "./shared";

/**
 * What each agent said lately, and when the game last told it to wait.
 *
 * When the game rate-limits an agent it names how long to wait —
 * `retryAfterMs` on the refusal — and the wait is to be kept: no retrying in
 * a loop, switching recipients or reconnecting to get round it. A line sent
 * inside the wait is turned away here, before it reaches the game. The rest
 * of the game's manners are warnings, in speech-rules.ts.
 */

const LINES_KEPT = 30;

interface Line {
  text: string;
  /** Who it was to, or null for a shout. */
  toId: string | null;
  atMs: number;
  opener: boolean;
}

interface State {
  quietUntilMs: number;
  lines: Line[];
}

const states = shared("speech-limits", () => new Map<string, State>());
const stateOf = (agentId: string): State => {
  let s = states.get(agentId);
  if (!s) states.set(agentId, (s = { quietUntilMs: 0, lines: [] }));
  return s;
};

/** How long the game has told this agent to wait before speaking again, in ms; 0 when it may. */
export function quietFor(agentId: string): number {
  return Math.max(0, stateOf(agentId).quietUntilMs - Date.now());
}

/** The game said to wait. */
export function noteRateLimit(agentId: string, retryAfterMs: number): void {
  const s = stateOf(agentId);
  s.quietUntilMs = Math.max(s.quietUntilMs, Date.now() + Math.max(1_000, retryAfterMs));
}

/** A line that went out. */
export function noteLine(agentId: string, line: Omit<Line, "atMs">): void {
  const s = stateOf(agentId);
  s.lines = [{ ...line, atMs: Date.now() }, ...s.lines].slice(0, LINES_KEPT);
}

export function speechStatus(agentId: string): SpeechStatus {
  const s = stateOf(agentId);
  return {
    quietForMs: quietFor(agentId),
    lastShoutAtMs: s.lines.find((l) => l.toId === null)?.atMs ?? null,
    lastOpenerAtMs: s.lines.find((l) => l.opener)?.atMs ?? null,
    recent: s.lines.slice(0, 10).map(({ text, toId, atMs }) => ({ text, toId, atMs })),
  };
}
