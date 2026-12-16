import { NextResponse } from "next/server";
import { readAgentChain } from "@/lib/mcity/chain";
import { getWallet } from "@/lib/mcity/control";

export const dynamic = "force-dynamic";

/**
 * What the Midnight chain says about the wallet the City shows for an agent:
 * `{ view }` (see chain-view.ts). Read-only and keyless — public addresses and
 * the public indexer only. `?fresh=1` skips the 20-second cache.
 */
export async function GET(req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  const fresh = new URL(req.url).searchParams.get("fresh") === "1";
  try {
    const wallet = await getWallet(agentId);
    const view = await readAgentChain(agentId, wallet, fresh);
    return NextResponse.json({ view }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 502 });
  }
}
