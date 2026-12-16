import { NextResponse } from "next/server";
import { McityError } from "@/lib/mcity/client";
import { buildTradeView, readTradeOffers } from "@/lib/mcity/agent-trades";

export const dynamic = "force-dynamic";

/**
 * Trades between agents, for the Trade tab: the open offers this agent can act
 * on, what it could offer, what it could ask for, and the skill's limits
 * (agent-trades.ts). Offers, accepts and cancels go through the control route
 * as actions, pressed by hand. `?raw=1` hands back the game's own answer, to
 * check the read against the skill.
 */
export async function GET(req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  const url = new URL(req.url);
  try {
    const body = url.searchParams.get("raw") === "1" ? await readTradeOffers(agentId) : await buildTradeView(agentId);
    return NextResponse.json(body, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    const status = err instanceof McityError ? (err.status ?? 502) : 500;
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status });
  }
}
