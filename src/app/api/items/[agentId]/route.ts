import { NextResponse } from "next/server";
import { McityError } from "@/lib/mcity/client";
import { getAutomation, keptTools, toolAskOf, toolHelpers } from "@/lib/mcity/automation";
import { buildItemInfo, buildItemLog, buildToolInfo } from "@/lib/mcity/item-info";

export const dynamic = "force-dynamic";

/**
 * The bag, each item with what it is for, what is worn in every slot, the tools — each kept one with any ask out to a
 * helper for it (Keep tool's helpers) — and the item log. Read by the Inventory tab.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ agentId: string }> },
) {
  const { agentId } = await params;
  try {
    const config = await getAutomation(agentId);
    const kept = keptTools(config);
    const [{ items, worn }, tools, log] = await Promise.all([
      buildItemInfo(agentId),
      buildToolInfo(agentId, kept, { usable: toolHelpers(config).length > 0 }),
      buildItemLog(agentId),
    ]);
    return NextResponse.json(
      { items, worn, tools: tools.map((t) => ({ ...t, asked: toolAskOf(agentId, t.id) })), log },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    const status = err instanceof McityError ? (err.status ?? 502) : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unknown error" },
      { status },
    );
  }
}
