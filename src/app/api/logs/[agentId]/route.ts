import { NextResponse } from "next/server";
import { McityError } from "@/lib/mcity/client";
import { getAutomationLog } from "@/lib/mcity/automation";
import { getWatchEvents } from "@/lib/mcity/history";
import { buildItemLog } from "@/lib/mcity/item-info";
import { getTransactionLog } from "@/lib/mcity/ledger";
import { getXpLog } from "@/lib/mcity/xplog";

export const dynamic = "force-dynamic";

/**
 * Every log kept for one agent, for its Timeline: experience, the bag's
 * comings and goings, trades, what the watchdog noticed and what the
 * switches did. Longer than the few each other tab carries.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  try {
    const items = await buildItemLog(agentId);
    return NextResponse.json(
      {
        xp: getXpLog(agentId, 600),
        items,
        transactions: getTransactionLog(agentId, 1_000),
        watchdog: getWatchEvents(agentId, 400),
        automation: getAutomationLog(agentId),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    const status = err instanceof McityError ? (err.status ?? 502) : 500;
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status });
  }
}
