import { NextResponse } from "next/server";
import { isAuthorized } from "@/lib/mcity/auth";
import { getStaticWorld } from "@/lib/mcity/client";
import { markAlertsRead, noteWorld, worldAlerts } from "@/lib/mcity/worldwatch";

export const dynamic = "force-dynamic";

/**
 * The city watch's alerts. Asking also looks at the world's version — the
 * static world is rechecked every few minutes — so the watch keeps up while
 * the page is open even when nothing else is reading the world.
 */
export async function GET() {
  try {
    await noteWorld(await getStaticWorld());
    return NextResponse.json(await worldAlerts(), { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 500 });
  }
}

/** `{ op: "read" }`: everything so far has been seen. */
export async function POST(req: Request) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as { op?: string };
  if (body.op !== "read") return NextResponse.json({ error: "Unknown op." }, { status: 400 });
  await markAlertsRead();
  return NextResponse.json(await worldAlerts());
}
