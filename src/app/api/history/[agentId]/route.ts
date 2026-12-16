import { NextResponse } from "next/server";
import { getSamples, getWatchEvents } from "@/lib/mcity/history";
import { getItemLog } from "@/lib/mcity/itemlog";
import { getHourlyXp, getXpLog } from "@/lib/mcity/xplog";

export const dynamic = "force-dynamic";

const RANGES = { "1h": 1, "24h": 24, "7d": 7 * 24, "14d": 14 * 24 } as const;
type Range = keyof typeof RANGES;

/**
 * An agent's charts, for the History tab: its crystal and total experience
 * over the range, the experience it gained hour by hour and skill by skill,
 * and what the watchdog noticed — all kept on disk, so they reach back past a
 * restart. `?range=1h | 24h | 7d | 14d`.
 *
 * The last hour (2026-12-01) is finer than the hourly sums and the ten-minute
 * samples can draw: it also carries every gain the xp log holds, with its time
 * and skill, and each crystal total the bag log saw change.
 */
export async function GET(req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  const asked = new URL(req.url).searchParams.get("range") as Range | null;
  const range: Range = asked && asked in RANGES ? asked : "24h";
  const now = Date.now();
  const sinceMs = now - RANGES[range] * 3_600_000;
  return NextResponse.json(
    {
      range,
      sinceMs,
      now,
      samples: getSamples(agentId, sinceMs),
      hourly: getHourlyXp(agentId, sinceMs),
      watch: getWatchEvents(agentId, 400).filter((e) => e.atMs >= sinceMs),
      ...(range === "1h"
        ? {
            gains: getXpLog(agentId, 1_500)
              .filter((e) => e.atMs >= sinceMs)
              .map((e) => ({ atMs: e.atMs, sinceMs: e.sinceMs, skill: e.skillId, xp: e.gained })),
            crystal: getItemLog(agentId)
              .filter((e) => e.atMs >= sinceMs)
              .flatMap((e) => e.changes.filter((c) => c.itemId === "crystal").map((c) => ({ atMs: e.atMs, crystal: c.total }))),
          }
        : {}),
    },
    { headers: { "cache-control": "no-store" } },
  );
}
