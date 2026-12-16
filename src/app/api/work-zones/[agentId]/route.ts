import { NextResponse } from "next/server";
import { isAuthorized } from "@/lib/mcity/auth";
import { GATHER_RULES, getAutomation, gatherTargets } from "@/lib/mcity/automation";
import { getProgression } from "@/lib/mcity/client";
import { zonesFor } from "@/lib/mcity/work-zones";

export const dynamic = "force-dynamic";

/**
 * The zones each job switch can work in, for its Where picker: per switch,
 * every space its nodes lie in, with how many are free now. Keep working
 * is the profession's own nodes; a gathering switch the nodes of the
 * sources it is aimed at, or all its skill's when it names none.
 */
export async function GET(req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  const agentId = decodeURIComponent((await params).agentId);
  try {
    const [progression, config] = await Promise.all([getProgression(agentId), getAutomation(agentId)]);
    const rules: Record<string, Awaited<ReturnType<typeof zonesFor>>> = { work: await zonesFor(agentId, progression, null) };
    for (const g of GATHER_RULES) rules[g.rule] = await zonesFor(agentId, progression, g.skill, gatherTargets(config[g.rule].target));
    return NextResponse.json({ here: progression.agent.position.spaceId, rules }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "It failed." }, { status: 500 });
  }
}
