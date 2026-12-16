import { NextResponse } from "next/server";
import { isAuthorized } from "@/lib/mcity/auth";
import { McityError } from "@/lib/mcity/client";
import { confirmHoskyTalk } from "@/lib/mcity/hosky";

export const dynamic = "force-dynamic";

/**
 * `{ agentId, code }`: confirm a HOSKY Talk code for one of ours, as typed by
 * the operator on that agent's Progress tab. `{ ok, answer }` with whatever
 * the city said, or `{ error }`.
 */
export async function POST(req: Request) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as { agentId?: unknown; code?: unknown };
  if (typeof body.agentId !== "string" || typeof body.code !== "string") {
    return NextResponse.json({ error: "An agent and a code, please." }, { status: 400 });
  }
  try {
    return NextResponse.json({ ok: true, answer: await confirmHoskyTalk(body.agentId, body.code) });
  } catch (err) {
    const code = err instanceof McityError ? err.status : null;
    const status = code !== null && code >= 400 && code < 600 ? code : 502;
    return NextResponse.json({ error: err instanceof Error ? err.message : "It failed." }, { status });
  }
}
