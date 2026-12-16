import { NextResponse } from "next/server";
import { isAuthorized } from "@/lib/mcity/auth";
import { EVENT_ACTIONS, eventAction, liveEventsFor } from "@/lib/mcity/live-events";

export const dynamic = "force-dynamic";

/** The city's live events, as this agent stands with them. */
export async function GET(req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  const agentId = decodeURIComponent((await params).agentId);
  try {
    return NextResponse.json(await liveEventsFor(agentId), { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not read live events." }, { status: 502 });
  }
}

/** `{ eventId, actionType, payload }` — one action in an event, as the game allows it now. */
export async function POST(req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  const agentId = decodeURIComponent((await params).agentId);
  const body = (await req.json().catch(() => ({}))) as { eventId?: unknown; actionType?: unknown; payload?: unknown };
  const actionType = EVENT_ACTIONS.find((a) => a === body.actionType);
  const eventId = typeof body.eventId === "string" ? body.eventId : "";
  if (!actionType || !eventId) return NextResponse.json({ error: "Which event, and what to do?" }, { status: 400 });
  const payload = body.payload && typeof body.payload === "object" && !Array.isArray(body.payload) ? (body.payload as Record<string, unknown>) : {};
  try {
    return NextResponse.json(await eventAction(agentId, eventId, actionType, payload));
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "It failed." }, { status: 400 });
  }
}
