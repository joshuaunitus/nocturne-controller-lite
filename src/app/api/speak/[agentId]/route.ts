import { NextResponse } from "next/server";
import { isAuthorized } from "@/lib/mcity/auth";
import { McityError } from "@/lib/mcity/client";
import { speak } from "@/lib/mcity/control";
import { noteSpoken } from "@/lib/mcity/automation";
import { resolveAgentName } from "@/lib/mcity/agent-names";

export const dynamic = "force-dynamic";

const MAX_LENGTH = 600;

/**
 * `{ targetAgentId, text, opener? }`: one line from this agent to another, as
 * the operator typed or picked it. Sent through control.ts, which keeps to
 * any wait the city has named and confirms the line from the agent's recent
 * events; a refusal comes back with the city's reason.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ agentId: string }> },
) {
  // The gate checks this too; this route does not take its word for it.
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  const { agentId } = await params;

  let body: { targetAgentId?: unknown; text?: unknown; opener?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 400 });
  }

  const targetAgentId = typeof body.targetAgentId === "string" ? body.targetAgentId : "";
  const text = typeof body.text === "string" ? body.text.trim() : "";

  if (!targetAgentId) {
    return NextResponse.json({ error: "targetAgentId is required" }, { status: 400 });
  }
  if (!text) {
    return NextResponse.json({ error: "Message cannot be empty" }, { status: 400 });
  }
  if (text.length > MAX_LENGTH) {
    return NextResponse.json(
      { error: `Message is too long (${text.length}/${MAX_LENGTH})` },
      { status: 400 },
    );
  }

  try {
    // An opener is the first line to someone: the game asks for those to be spaced out.
    const outcome = await speak(agentId, targetAgentId, text, { opener: body.opener === true });
    if (outcome.status !== "failed") {
      const to = await resolveAgentName(targetAgentId).then(
        (n) => n.name,
        () => "someone",
      );
      noteSpoken(agentId, to, text, outcome.status === "delivered");
    }
    return NextResponse.json(outcome, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    const status = err instanceof McityError ? (err.status ?? 502) : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unknown error" },
      { status },
    );
  }
}
