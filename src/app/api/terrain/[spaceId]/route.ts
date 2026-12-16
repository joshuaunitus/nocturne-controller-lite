import { NextResponse } from "next/server";
import { getStaticWorld } from "@/lib/mcity/client";

export const dynamic = "force-dynamic";

/**
 * One space's ground: a row of cells per line, one char a cell — g ground,
 * r road, w water, i interior; uppercase blocked. Asked for by space rather than by
 * agent, because the live feed knows an agent has stepped into a new space a
 * moment before the agent's own read does, and terrain fetched through that
 * read came back for the space it had just left.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ spaceId: string }> }) {
  const { spaceId } = await params;
  try {
    const { world } = await getStaticWorld();
    const rows = world.terrain.get(spaceId);
    const space = world.spaces.get(spaceId);
    // Agents' own rooms have no ground in the world data; an empty grid, not an error.
    // The way in comes too: what can be walked to is reckoned from there.
    return NextResponse.json(
      {
        spaceId,
        name: space?.name ?? spaceId,
        rows: rows ?? [],
        entry: space ? { x: space.entry.x, y: space.entry.y } : null,
      },
      { headers: { "cache-control": "private, max-age=300" } },
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unknown error" },
      { status: 502 },
    );
  }
}
