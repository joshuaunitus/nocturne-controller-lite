import { NextResponse } from "next/server";
import { isAuthorized } from "@/lib/mcity/auth";
import { LOCKED_TEXT, lockedByEvent } from "@/lib/mcity/event-lock";
import { heldAction } from "@/lib/mcity/safety-stop";
import { wantLive } from "@/lib/mcity/livefeed";
import { clearCue, soloGo, soloRelease, stagePaths, stageView, startCues, stopCue, stopCuesOf } from "@/lib/mcity/stage";

export const dynamic = "force-dynamic";

/**
 * The stage, for the Map tab: a space's paths — every tile of each patrol's
 * lap, and of each route drawn on it — with the game clock, where each patrol
 * is, and the cues under way. Paths change only when the game's world or a
 * route does; the rest comes tick by tick on the stream beside this
 * (stage/stream).
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const spaceId = q.get("space") ?? "";
  if (!spaceId) return NextResponse.json({ error: "Which space?" }, { status: 400 });
  try {
    // The page is open on it: the feed is wanted.
    wantLive();
    return NextResponse.json(
      { spaceId, paths: await stagePaths(spaceId), ...stageView(spaceId, q.get("agent") ?? undefined) },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 500 });
  }
}

/**
 * Setting cues going, and stopping them; an agent's own plan from its Map
 * tab. A rehearsal moves nobody — a stand-in walks it; anything else sends
 * orders to the game, so it is only ever a signed-in press.
 */
export async function POST(req: Request) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    op?: string;
    placementId?: string;
    cueIds?: unknown;
    rehearse?: boolean;
    runId?: string;
    agentId?: string;
    spaceId?: string;
    slot?: { x?: unknown; y?: unknown };
    cue?: unknown;
    here?: boolean;
  };
  try {
    switch (body.op) {
      case "go": {
        const cueIds = Array.isArray(body.cueIds) ? body.cueIds.filter((c): c is string => typeof c === "string") : undefined;
        return NextResponse.json({ runs: await startCues(String(body.placementId ?? ""), { cueIds, rehearse: body.rehearse === true }) });
      }
      case "solo": {
        const x = Number(body.slot?.x);
        const y = Number(body.slot?.y);
        if (!body.agentId || !body.spaceId || !Number.isInteger(x) || !Number.isInteger(y)) {
          return NextResponse.json({ error: "Which agent, and which tile?" }, { status: 400 });
        }
        const unsafe = body.rehearse === true ? null : heldAction(body.agentId, "move_to");
        if (unsafe) return NextResponse.json({ error: unsafe }, { status: 409 });
        if (await lockedByEvent(body.agentId)) return NextResponse.json({ error: LOCKED_TEXT }, { status: 409 });
        return NextResponse.json({
          runs: await soloGo({ agentId: body.agentId, spaceId: body.spaceId, slot: { x, y }, cue: body.cue ?? null, rehearse: body.rehearse === true }),
        });
      }
      case "solo-release":
        return NextResponse.json({ ok: true, note: await soloRelease(String(body.agentId ?? ""), { here: body.here === true }) });
      case "stop":
        if (body.runId) return NextResponse.json({ run: stopCue(String(body.runId)) });
        stopCuesOf(String(body.placementId ?? ""));
        return NextResponse.json({ ok: true });
      case "clear":
        clearCue(String(body.runId ?? ""));
        return NextResponse.json({ ok: true });
      default:
        return NextResponse.json({ error: "Unknown op." }, { status: 400 });
    }
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Failed" }, { status: 400 });
  }
}
