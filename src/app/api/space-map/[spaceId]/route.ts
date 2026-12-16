import { NextResponse } from "next/server";
import { mappedSpaces, spaceModel } from "@/lib/mcity/spacemodel";

export const dynamic = "force-dynamic";

/**
 * One space drawn as a guide map — smooth ground, its places, doors, plots
 * and where its enemies live (spacemodel.ts) — with every other space that
 * has a map, for the picker beside it. The model changes only when the game's
 * world does, so the browser may keep it a few minutes.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ spaceId: string }> }) {
  const { spaceId } = await params;
  try {
    const [model, spaces] = await Promise.all([spaceModel(spaceId), mappedSpaces()]);
    if (!model) return NextResponse.json({ error: "That space has no map." }, { status: 404 });
    return NextResponse.json({ model, spaces }, { headers: { "cache-control": "private, max-age=300" } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 502 });
  }
}
