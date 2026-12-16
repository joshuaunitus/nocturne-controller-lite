import { NextResponse } from "next/server";
import { McityError } from "@/lib/mcity/client";
import { buildRecipeBook } from "@/lib/mcity/recipe-book";

export const dynamic = "force-dynamic";

/** Every recipe in the game, read against this agent. Read by the Crafting tab's recipe book. */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ agentId: string }> },
) {
  const { agentId } = await params;
  try {
    return NextResponse.json(await buildRecipeBook(agentId, { market: true }), {
      headers: { "cache-control": "no-store" },
    });
  } catch (err) {
    const status = err instanceof McityError ? (err.status ?? 502) : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unknown error" },
      { status },
    );
  }
}
