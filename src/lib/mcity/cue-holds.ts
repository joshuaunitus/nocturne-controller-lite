import "server-only";

import { shared } from "./shared";

/**
 * Which agents a cue has walking, and for which placement.
 *
 * A placement's run holds each agent on its tile and walks back any that is
 * off it. A cue takes an agent off its tile on purpose, so for as long as the
 * cue has it the run has to leave it be — it looks here before it routes
 * anyone. When the cue ends its entry goes, and the run walks the agent back
 * to its tile like any other that strayed.
 *
 * Kept apart from both so neither has to know the other: the stage writes it,
 * the placement run reads it.
 */

export interface CueHold {
  cueId: string;
  placementId: string;
  /** What it is doing, in a few words, for the placement's own row. */
  doing: string;
}

const holds = shared("cue-holds", () => new Map<string, CueHold>());

export const cueHoldOf = (agentId: string): CueHold | null => holds.get(agentId) ?? null;

export function holdForCue(agentId: string, hold: CueHold): void {
  holds.set(agentId, hold);
}

/** Let an agent go — only if the cue named still has it. */
export function dropCueHold(agentId: string, cueId: string): boolean {
  if (holds.get(agentId)?.cueId !== cueId) return false;
  holds.delete(agentId);
  return true;
}

/**
 * Take an agent from whatever cue has it — its placement released it, or it
 * was taken back by hand. The cue finds its hold gone at its next look, and
 * ends.
 */
export function dropHoldsOf(agentId: string): void {
  holds.delete(agentId);
}
