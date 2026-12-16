import { NextResponse } from "next/server";
import { rosterStatus } from "@/lib/mcity/roster";
import { acknowledgeSkillVersion, skillStatus } from "@/lib/mcity/skill-version";
import { isAuthorized } from "@/lib/mcity/auth";
import { watchdogLookedAt } from "@/lib/mcity/watchdog";

export const dynamic = "force-dynamic";

/** Our agents, for the agent tabs: names, and what each is doing now. */
export async function GET() {
  try {
    const agents = await rosterStatus();
    // When the watchdog last looked, so the page can say how fresh its word is.
    return NextResponse.json(
      { agents, watchdogAt: watchdogLookedAt() || null, skill: skillStatus() },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 500 });
  }
}

/** `{ acknowledge: version }`: the operator has looked at this skill version — stop saying so. */
export async function POST(req: Request) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as { acknowledge?: unknown };
  if (typeof body.acknowledge === "string") acknowledgeSkillVersion(body.acknowledge);
  return NextResponse.json({ skill: skillStatus() });
}
