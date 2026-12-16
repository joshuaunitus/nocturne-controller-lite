import { NextResponse } from "next/server";
import { McityError } from "@/lib/mcity/client";
import { buildBoards } from "@/lib/mcity/rankings";

export const dynamic = "force-dynamic";

/** Every ranking board by name and leader, and with `?board=` that one from top to bottom. */
export async function GET(req: Request) {
  try {
    return NextResponse.json(await buildBoards(new URL(req.url).searchParams.get("board")), {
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
