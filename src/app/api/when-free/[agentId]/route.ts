import { NextResponse } from "next/server";
import { isAuthorized } from "@/lib/mcity/auth";
import { resolveAgentName } from "@/lib/mcity/agent-names";
import { controllableAgentIds } from "@/lib/mcity/control";
import {
  addWhenFree,
  cancelWhenFree,
  DEFAULT_HOURS,
  dismissWhenFree,
  MOST_HOURS,
  startWhenFree,
  whenFreeOf,
} from "@/lib/mcity/when-free";

export const dynamic = "force-dynamic";

/** The same cap as a line sent at once (/api/speak). */
const MAX_LENGTH = 600;

const noStore = { headers: { "cache-control": "no-store" } };

/**
 * Send when free: lines written by hand, waiting until both sides may talk
 * (mcity/when-free.ts). GET lists the agent's; POST adds one; DELETE
 * cancels one still waiting, or with `dismiss=1` takes a finished one off.
 *
 * The checks run on a timer that the server starts at boot — and here too,
 * so that it runs from the first look at the page without a restart.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  startWhenFree();
  const { agentId } = await params;
  return NextResponse.json({ items: whenFreeOf(agentId), defaultHours: DEFAULT_HOURS, mostHours: MOST_HOURS }, noStore);
}

export async function POST(req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  if (!(await isAuthorized(req))) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  startWhenFree();
  const { agentId } = await params;

  let body: { targetAgentId?: unknown; text?: unknown; hours?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const toId = typeof body.targetAgentId === "string" ? body.targetAgentId.trim() : "";
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!toId) return NextResponse.json({ error: "targetAgentId is required" }, { status: 400 });
  if (toId === agentId) return NextResponse.json({ error: "An agent cannot start a conversation with itself." }, { status: 400 });
  if (!text) return NextResponse.json({ error: "Message cannot be empty" }, { status: 400 });
  if (text.length > MAX_LENGTH) return NextResponse.json({ error: `Message is too long (${text.length}/${MAX_LENGTH})` }, { status: 400 });
  if (!(await controllableAgentIds()).includes(agentId)) {
    return NextResponse.json({ error: "No API token configured for this agent." }, { status: 403 });
  }
  const hours = typeof body.hours === "number" && Number.isFinite(body.hours) ? body.hours : undefined;

  try {
    const toName = await resolveAgentName(toId).then(
      (n) => n.name,
      () => toId,
    );
    const item = await addWhenFree({ agentId, toId, toName, text, hours });
    return NextResponse.json({ item }, noStore);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not keep the line" }, { status: 500 });
  }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  if (!(await isAuthorized(req))) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const { agentId } = await params;
  const url = new URL(req.url);
  const id = url.searchParams.get("id") ?? "";
  if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
  if (url.searchParams.get("dismiss") === "1") {
    await dismissWhenFree(agentId, id);
    return NextResponse.json({ ok: true }, noStore);
  }
  const item = await cancelWhenFree(agentId, id);
  if (!item) return NextResponse.json({ error: "That line is not waiting any more." }, { status: 409 });
  return NextResponse.json({ item }, noStore);
}
