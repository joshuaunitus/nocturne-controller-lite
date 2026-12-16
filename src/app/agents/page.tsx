import type { Metadata } from "next";
import { OurAgents } from "@/components/OurAgents";
import { resolveAgentName } from "@/lib/mcity/agent-names";
import { controllableAgentIds } from "@/lib/mcity/control";
import { allTokens, lockedKeys } from "@/lib/mcity/credentials";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Agents" };

/**
 * The Agents page, which is home (`/` lands here): our agents, a card each,
 * with the fleet's orders and what the watchdog has noticed.
 */
export default async function AgentsPage() {
  // The agents this server holds a token for. Names come from the city, so a
  // dormant one falls back to its id rather than dropping off the list.
  let mine: { id: string; name: string; profession: string | null }[] = [];
  try {
    const ids = await controllableAgentIds();
    mine = (await Promise.all(ids.map(async (id) => ({ id, ...(await resolveAgentName(id)) })))).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    // No token configured, or the observer is having a moment: the cards say which.
  }
  // Keys held, but no agents known yet: the game has not answered for them — just after a restart, mostly
  // (2026-12-01, when the page told the user to add a key they already had). Not "add a key", then.
  const keys = mine.length ? 0 : (await allTokens().catch(() => [] as string[])).length;
  const locked = mine.length ? 0 : await lockedKeys().catch(() => 0);
  return (
    <main className="mx-auto max-w-7xl px-4 pb-16 pt-8 sm:px-6">
      <section aria-labelledby="our-agents">
        <OurAgents agents={mine} keysWaiting={keys} keysLocked={locked} />
      </section>
    </main>
  );
}
