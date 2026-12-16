import { NextResponse } from "next/server";
import { resolveAgentName } from "@/lib/mcity/agent-names";
import { isAuthorized } from "@/lib/mcity/auth";
import { getStaticWorld, type WorldGeometry } from "@/lib/mcity/client";
import { controllableAgentIds } from "@/lib/mcity/control";
import { isLive, liveAgent, wantLive } from "@/lib/mcity/livefeed";
import { districtOf } from "@/lib/mcity/places";
import {
  deletePlacement,
  listPlacements,
  placementAsTheyStand,
  placementRuns,
  planPlacement,
  releasePlacement,
  saveCues,
  savePlacement,
  startPlacement,
  turnAgain,
  type Slot,
} from "@/lib/mcity/placements";

export const dynamic = "force-dynamic";

/**
 * The Map's placements: what is saved, what is running, the agents
 * this server can place and where they are, and the spaces with a map to
 * place them on — each with the district it is in, for its line badge.
 */
export async function GET() {
  try {
    wantLive();
    const [placements, ids, { world }] = await Promise.all([
      listPlacements(),
      controllableAgentIds().catch(() => [] as string[]),
      getStaticWorld(),
    ]);
    const agents = await Promise.all(
      ids.map(async (id) => {
        const known = await resolveAgentName(id).catch(() => ({ name: id, profession: null }));
        const at = isLive() ? liveAgent(id) : null;
        return {
          id,
          name: known.name,
          profession: known.profession,
          where: at
            ? {
                spaceId: at.spaceId,
                spaceName: at.spaceId.startsWith("agent-room:")
                  ? "Agent room"
                  : (world.spaces.get(at.spaceId)?.name ?? at.spaceId),
                district: districtName(world, at.spaceId),
                x: at.x,
                y: at.y,
              }
            : null,
        };
      }),
    );
    const spaces = [...world.spaces.values()]
      .filter((s) => (world.terrain.get(s.id)?.length ?? 0) > 0)
      .map((s) => ({ id: s.id, name: s.name, kind: s.kind, district: districtName(world, s.id) }))
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
    return NextResponse.json(
      {
        placements,
        runs: placementRuns(),
        agents: agents.sort((a, b) => a.name.localeCompare(b.name)),
        spaces,
        live: isLive(),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    op?: string;
    id?: string;
    spaceId?: string;
    placement?: { id?: string; name?: string; spaceId?: string; slots?: Slot[]; cues?: unknown };
  };
  try {
    switch (body.op) {
      case "save": {
        const p = body.placement ?? {};
        const slots = Array.isArray(p.slots)
          ? p.slots.filter(
              (s): s is Slot =>
                typeof s?.agentId === "string" && Number.isFinite(s?.x) && Number.isFinite(s?.y),
            )
          : [];
        return NextResponse.json({
          placement: await savePlacement({
            id: typeof p.id === "string" && p.id ? p.id : undefined,
            name: String(p.name ?? ""),
            spaceId: String(p.spaceId ?? ""),
            slots,
            cues: p.cues,
          }),
        });
      }
      case "save-cues":
        return NextResponse.json({ placement: await saveCues(String(body.id ?? ""), body.placement?.cues) });
      case "delete":
        await deletePlacement(String(body.id ?? ""));
        return NextResponse.json({ ok: true });
      case "go":
        return NextResponse.json({ run: await startPlacement(String(body.id ?? "")) });
      case "release":
        await releasePlacement(String(body.id ?? ""));
        return NextResponse.json({ ok: true });
      case "release-here":
        return NextResponse.json({ ok: true, note: await releasePlacement(String(body.id ?? ""), { here: true }) });
      case "turn-again": {
        const n = turnAgain(String(body.id ?? ""));
        return NextResponse.json({ ok: true, note: n ? `Turning ${n === 1 ? "one agent" : `${n} agents`} to face their ways again.` : "Nobody in it has a way to face." });
      }
      case "plan":
        return NextResponse.json({ routes: await planPlacement(String(body.id ?? "")) });
      case "as-they-stand": {
        // Where they stand is read from the live feed, so it has to be running.
        wantLive();
        if (!isLive()) throw new Error("The live feed is still connecting — try again in a moment.");
        return NextResponse.json(await placementAsTheyStand(String(body.spaceId ?? "")));
      }
      default:
        return NextResponse.json({ error: "Unknown op." }, { status: 400 });
    }
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Failed" }, { status: 400 });
  }
}

/** The district a space is in, by name; null for an agent's own room or a space no door leads into. */
function districtName(world: WorldGeometry, spaceId: string): string | null {
  const id = districtOf(world, spaceId);
  return id ? (world.spaces.get(id)?.name ?? id) : null;
}
