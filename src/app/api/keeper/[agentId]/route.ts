import { NextResponse } from "next/server";
import { isAuthorized } from "@/lib/mcity/auth";
import { controllableAgentIds } from "@/lib/mcity/control";
import { keeperStatus, setKeeper, type KeeperPatch } from "@/lib/mcity/keeper";
import { isAgentId } from "@/lib/mcity/trade-orders";

export const dynamic = "force-dynamic";

/**
 * The shop keeper of one of this app's agents (mcity/keeper.ts), as its Trade tab shows it: on or off, its shop,
 * its orders, what it did. The token itself never comes back: only whether one is saved, and its last four characters.
 */
async function refused(req: Request, agentId: string): Promise<NextResponse | null> {
  if (!(await isAuthorized(req))) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  if (!isAgentId(agentId)) return NextResponse.json({ error: "That is not an agent id." }, { status: 400 });
  const mine = await controllableAgentIds().catch(() => [] as string[]);
  if (!mine.includes(agentId)) return NextResponse.json({ error: "This server holds no key for that agent." }, { status: 403 });
  return null;
}

export async function GET(req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  const no = await refused(req, agentId);
  if (no) return no;
  return NextResponse.json(keeperStatus(agentId), { headers: { "cache-control": "no-store" } });
}

/**
 * `{ enabled?, practice?, floors?, token? }`: switch the keeper on or off (or to practice, sending nothing), set the
 * lowest price each it sends an item for, or save (a string) or remove (null) the agent's own token for the
 * directory. Pressed by the operator on the Trade tab.
 */
export async function POST(req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  const no = await refused(req, agentId);
  if (no) return no;
  const body = (await req.json().catch(() => null)) as { enabled?: unknown; practice?: unknown; floors?: unknown; token?: unknown } | null;
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Say what to change." }, { status: 400 });
  const patch: KeeperPatch = {};
  if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
  if (typeof body.practice === "boolean") patch.practice = body.practice;
  if (body.token === null || typeof body.token === "string") patch.token = body.token as string | null;
  if (body.floors && typeof body.floors === "object" && !Array.isArray(body.floors)) patch.floors = body.floors as Record<string, number>;
  const out = await setKeeper(agentId, patch);
  if (!out.ok) return NextResponse.json({ error: out.error }, { status: 400 });
  return NextResponse.json(out.status, { headers: { "cache-control": "no-store" } });
}
