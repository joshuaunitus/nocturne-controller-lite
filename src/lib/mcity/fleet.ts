import "server-only";

import {
  getAutomation,
  healWith,
  pauseEverything,
  releaseByHand,
  resumeEverything,
  type AutomationConfig,
} from "./automation";
import { getProgression } from "./client";
import { submitOnce, wake } from "./control";
import { lockedByEvent } from "./event-lock";

/**
 * Orders for one agent at a time that the Agents page gives several at once.
 *
 * - resume: the switches that were on before the last pause (All On).
 * - pause: every switch off, remembering which were on (All Off).
 * - wake: back into the world, if it has dropped out.
 * - heal: a salve now, the smallest that covers the damage — on a lease
 *   borrowed for it when nobody holds the agent, never while a live event
 *   locks it, and called healed only once its health is seen to rise.
 * - eat: a meal now, on a lease borrowed for it when nobody holds the agent.
 * - release: handed back, its switches off with it and its craft queue dropped
 *   — as the agent page's own Release does.
 */
export const FLEET_OPS = ["resume", "pause", "wake", "heal", "eat", "release"] as const;
export type FleetOp = (typeof FLEET_OPS)[number];

const named = (rules: (keyof AutomationConfig)[]) =>
  rules.map((r) => r[0].toUpperCase() + r.slice(1)).join(", ");
const onIn = (c: AutomationConfig) =>
  (Object.keys(c) as (keyof AutomationConfig)[]).filter((r) => c[r].enabled);

const handedBack = (dropped: number) =>
  dropped ? `Handed back, its craft queue dropped (${dropped} ${dropped === 1 ? "craft" : "crafts"}).` : "Handed back.";

/** One order for one agent: what happened, in words, or a throw saying why not. */
export async function fleetOrder(op: FleetOp, agentId: string): Promise<string> {
  switch (op) {
    case "resume": {
      const after = onIn(await resumeEverything(agentId));
      return after.length ? `Switches on: ${named(after)}.` : "Nothing remembered to switch back on.";
    }
    case "pause": {
      const before = onIn(await getAutomation(agentId));
      await pauseEverything(agentId);
      return before.length ? `Switched off: ${named(before)}.` : "Nothing was on.";
    }
    case "wake": {
      const state = await wake(agentId);
      return state.armed ? "Awake, and held." : "Awake.";
    }
    case "heal": {
      // One read of its own, always: fresh health, and whether a live event
      // holds it. Under a lock the game refuses every ordinary action, and the
      // automation has just handed the agent back to its own AI runtime for the
      // event — so nothing is sent and no lease is taken, as the agent page's
      // own Heal is disabled then.
      const p = await getProgression(agentId).catch(() => null);
      const health = p?.vitals.health ?? null;
      const max = p?.vitals.maxHealth ?? null;
      if (!p || health == null || !max) throw new Error("Its health could not be read.");
      if (p.agent.activeModule?.locksCommonActions) throw new Error("Locked by a live event.");
      if (health >= max) return "Already at full health.";
      // Sent on the agent's own lease when it is held, else on one borrowed
      // for the heal and handed straight back (healWith, as Eat below), and
      // called healed only once its health is seen to rise.
      const used = await healWith(agentId, max - health);
      if (!used) throw new Error("Nothing to heal with.");
      const { name, outcome } = used;
      if (outcome.status === "failed") throw new Error(outcome.detail);
      return outcome.status === "confirmed" ? `Healed with ${name}: ${outcome.detail}.` : `Sent ${name}, not confirmed yet.`;
    }
    case "eat": {
      // As Heal above: under a live event's lock nothing is sent and no lease is taken.
      if (await lockedByEvent(agentId)) throw new Error("Locked by a live event.");
      const outcome = await submitOnce(agentId, { kind: "eat" });
      if (outcome.status === "failed") throw new Error(outcome.detail);
      return outcome.status === "confirmed" ? `Ate. ${outcome.detail}.` : outcome.detail;
    }
    case "release":
      return handedBack(await releaseByHand(agentId));
  }
}
