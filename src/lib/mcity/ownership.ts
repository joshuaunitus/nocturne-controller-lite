import "server-only";

import { shared } from "./shared";

/**
 * Who has each agent: its own switches (no entry), or a plan that has taken
 * it over — a placement. One owner at a time; a plan taking an agent another
 * plan holds takes it from that plan. The switches leave an owned agent
 * alone; turning one on, or moving the agent by hand, takes it back.
 *
 * The owner also keeps the switches the agent had on before any plan took
 * it, so whatever takes it next — another plan, or the operator's hand —
 * can put back all of them, not only what happens to be on at that moment.
 *
 * In memory: a restart ends every plan, and the agents stay where they are
 * with their switches as the plan left them — off.
 */

export interface Owner {
  kind: "placement";
  /** The plan's own id: a placement's. */
  id: string;
  name: string;
  /** The switches it had on before a plan took it: what giving it back turns on. */
  switches: string[];
  sinceMs: number;
}

const owners = shared("agent-owners", () => new Map<string, Owner>());

export function ownerOf(agentId: string): Owner | null {
  return owners.get(agentId) ?? null;
}

/** Take an agent for a plan. Returns the plan it was taken from, if any. */
export function claimAgent(agentId: string, owner: Omit<Owner, "sinceMs">): Owner | null {
  const was = owners.get(agentId) ?? null;
  owners.set(agentId, { ...owner, sinceMs: Date.now() });
  return was && was.id !== owner.id ? was : null;
}

/** Give an agent back — only if the plan named still has it. */
export function releaseAgent(agentId: string, planId: string): boolean {
  if (owners.get(agentId)?.id !== planId) return false;
  owners.delete(agentId);
  return true;
}

/**
 * Take an agent back from whichever plan has it, because the operator has
 * just turned its switches on or moved it by hand. The plan sees it gone at
 * its next look. Returns the plan it was taken from, if any.
 */
export function letGo(agentId: string): Owner | null {
  const was = owners.get(agentId) ?? null;
  owners.delete(agentId);
  return was;
}
