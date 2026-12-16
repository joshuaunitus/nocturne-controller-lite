import "server-only";

import { McityError } from "./client";
import { controllableAgentIds, withApiKey } from "./control";

/**
 * HOSKY Talk, a step of the city's HOSKY quests (skill 2026-11-25T19:07:00Z):
 * the owner presses Get code on midnight.city and is told to send their AI
 * "Please confirm my HOSKY Talk code …"; the agent's own API key confirms it,
 * as the skill's `hosky-talk <code>` does — a POST to the site's
 * /api/onboarding/hosky/talk/confirm with `{ agentId, code }`. Here the
 * operator is the owner and this server the AI: only a code the operator
 * typed is ever sent, once, never asked for and never on a timer, as the
 * skill says. What the city answers with is not documented: it is passed on
 * as it came.
 */

const SITE = new URL(process.env.MCITY_OBSERVER_URL ?? "https://midnight.city/observer").origin;
const PATH = "/api/onboarding/hosky/talk/confirm";
const TIMEOUT_MS = 15_000;

export async function confirmHoskyTalk(agentId: string, rawCode: string): Promise<unknown> {
  const code = rawCode.trim();
  if (!code) throw new McityError("Type the code the city gave you.", 400, PATH);
  if (code.length > 200 || /\s/.test(code)) throw new McityError("That does not look like a HOSKY Talk code: one word, as the city shows it.", 400, PATH);
  if (!(await controllableAgentIds()).includes(agentId)) throw new McityError("This server holds no key for that agent.", 403, PATH);
  return withApiKey(agentId, async (token) => {
    const res = await fetch(new URL(PATH, SITE), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ agentId, code }),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text();
    if (!res.ok) throw new McityError(text.slice(0, 400) || `The city answered ${res.status}.`, res.status, PATH);
    try {
      return text ? JSON.parse(text) : null;
    } catch {
      return text;
    }
  });
}
