import { NextResponse } from "next/server";
import { McityError } from "@/lib/mcity/client";
import { getAutomation, keptTools } from "@/lib/mcity/automation";
import { buildItemInfo, buildItemLog, buildToolInfo } from "@/lib/mcity/item-info";

export const dynamic = "force-dynamic";

/** The bag, each item with what it is for, what is worn in every slot, the tools, and the item log. Read by the Inventory tab. */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ agentId: string }> },
) {
  const { agentId } = await params;
  try {
    const kept = keptTools(await getAutomation(agentId));
    const [{ items, worn }, tools, log] = await Promise.all([
      buildItemInfo(agentId),
      buildToolInfo(agentId, kept),
      buildItemLog(agentId),
    ]);
    return NextResponse.json(
      { items, worn, tools, log },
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
