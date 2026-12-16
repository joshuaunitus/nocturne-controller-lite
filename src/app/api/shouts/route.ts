import { NextResponse } from "next/server";
import { getStaticWorld } from "@/lib/mcity/client";
import { controllableAgentIds } from "@/lib/mcity/control";
import { isLive, wantLive } from "@/lib/mcity/livefeed";
import { readShouts } from "@/lib/mcity/shoutlog";

export const dynamic = "force-dynamic";

/**
 * The shout log, newest first: `?spaceId=` for one space, none for all.
 * The game's sleep "😴" shouts are left out unless `?sleep=1`; `sleeping`
 * counts them either way.
 * Asking keeps the live feed open, so shouts keep being heard while the log
 * is on screen; `listening` says whether it is.
 */
export async function GET(req: Request) {
  wantLive();
  const url = new URL(req.url);
  const spaceId = url.searchParams.get("spaceId") || null;
  const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") ?? 200) || 200));
  try {
    const [{ shouts, sleeping }, { world }, ours] = await Promise.all([
      readShouts({ spaceId, limit, withSleep: url.searchParams.get("sleep") === "1" }),
      getStaticWorld(),
      controllableAgentIds().catch(() => [] as string[]),
    ]);
    const mine = new Set(ours);
    return NextResponse.json(
      {
        shouts: shouts.map((s) => ({
          ...s,
          spaceName: s.spaceId ? (world.spaces.get(s.spaceId)?.name ?? s.spaceId) : null,
          ours: mine.has(s.agentId),
        })),
        sleeping,
        listening: isLive(),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 500 });
  }
}
