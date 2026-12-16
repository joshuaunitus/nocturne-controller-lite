import { NextResponse } from "next/server";
import { isAuthorized } from "@/lib/mcity/auth";
import { controllableAgentIds } from "@/lib/mcity/control";
import { FLEET_OPS, fleetOrder } from "@/lib/mcity/fleet";

export const dynamic = "force-dynamic";

/**
 * The Agents page's orders for several agents at once:
 * `{ op: "resume" | "pause" | "wake" | "heal" | "eat" | "release", agentIds }`
 * — see fleet.ts for what each does. Each agent is done on its own, side by
 * side, and each gets its own line back — one refusing does not stop the rest.
 */
export async function POST(req: Request) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as { op?: unknown; agentIds?: unknown };
  const op = FLEET_OPS.find((o) => o === body.op);
  if (!op) return NextResponse.json({ error: "Unknown order." }, { status: 400 });
  const mine = new Set(await controllableAgentIds().catch(() => [] as string[]));
  const ids = (Array.isArray(body.agentIds) ? body.agentIds : []).filter(
    (id): id is string => typeof id === "string" && mine.has(id),
  );
  if (!ids.length) return NextResponse.json({ error: "Pick at least one of your agents." }, { status: 400 });

  const results = await Promise.all(
    ids.map(async (agentId) => {
      try {
        return { agentId, ok: true, text: await fleetOrder(op, agentId) };
      } catch (err) {
        return { agentId, ok: false, text: err instanceof Error ? err.message : "It failed." };
      }
    }),
  );
  return NextResponse.json({ results });
}
