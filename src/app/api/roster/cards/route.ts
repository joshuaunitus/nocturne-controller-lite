import { NextResponse } from "next/server";
import { rosterCards } from "@/lib/mcity/roster-cards";
import { skillStatus } from "@/lib/mcity/skill-version";
import { watchdogLookedAt } from "@/lib/mcity/watchdog";

export const dynamic = "force-dynamic";

/** Our agents as the Agents page shows them: a card each, read from what this server holds. */
export async function GET() {
  try {
    const agents = await rosterCards();
    return NextResponse.json(
      { agents, watchdogAt: watchdogLookedAt() || null, skill: skillStatus() },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 500 });
  }
}
