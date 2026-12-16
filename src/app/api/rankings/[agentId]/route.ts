import { NextResponse } from "next/server";
import { McityError } from "@/lib/mcity/client";
import { buildRankings } from "@/lib/mcity/rankings";

export const dynamic = "force-dynamic";

/** One agent's place on every board. */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ agentId: string }> },
) {
  const { agentId } = await params;

  try {
    return NextResponse.json(await buildRankings(decodeURIComponent(agentId)), {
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
