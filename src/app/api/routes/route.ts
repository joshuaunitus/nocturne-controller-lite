import { NextResponse } from "next/server";
import { isAuthorized } from "@/lib/mcity/auth";
import { deleteRoute, saveRoute } from "@/lib/mcity/saved-routes";

export const dynamic = "force-dynamic";

/**
 * Routes drawn on the map (saved-routes.ts): saved, changed and deleted here.
 * They are listed, with their tiles, by the stage (`/api/stage?space=`), beside
 * the patrols' paths.
 */
export async function POST(req: Request) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    op?: string;
    id?: string;
    route?: { id?: string; name?: unknown; spaceId?: unknown; waypoints?: unknown; loop?: unknown; waits?: unknown; paces?: unknown };
  };
  try {
    switch (body.op) {
      case "save":
        return NextResponse.json({ route: await saveRoute(body.route ?? {}) });
      case "delete":
        await deleteRoute(String(body.id ?? ""));
        return NextResponse.json({ ok: true });
      default:
        return NextResponse.json({ error: "Unknown op." }, { status: 400 });
    }
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Failed" }, { status: 400 });
  }
}
