import { NextResponse } from "next/server";
import { buildSnapshot } from "@/lib/mcity/snapshot";
import { McityError } from "@/lib/mcity/client";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ agentId: string }> },
) {
  const { agentId } = await params;
  try {
    const snapshot = await buildSnapshot(agentId);
    return NextResponse.json(snapshot, {
      headers: { "cache-control": "no-store" },
    });
  } catch (err) {
    const status = err instanceof McityError ? (err.status ?? 502) : 500;
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Unknown error",
        endpoint: err instanceof McityError ? err.endpoint : null,
      },
      { status },
    );
  }
}
