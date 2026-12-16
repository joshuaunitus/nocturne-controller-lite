import { NextResponse } from "next/server";
import { isAuthorized } from "@/lib/mcity/auth";
import { controllableAgentIds } from "@/lib/mcity/control";
import { MAX_PER_AGENT, OrderError, deleteOrder, isAgentId, listOrders, markUsed, saveOrder } from "@/lib/mcity/trade-orders";

export const dynamic = "force-dynamic";

/**
 * One agent's orders saved to place again (trade-orders.ts), for its Trade
 * tab's order card. GET lists them. POST `{ op: "save", order }` keeps a new
 * or changed one, `{ op: "delete", id }` drops one, `{ op: "used", id }` counts
 * a placing. The agent is the one in the path, never one named in the body,
 * and only an agent this server holds a key for keeps any. Nothing here
 * trades: placing goes through the control route like any offer.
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
  try {
    return NextResponse.json({ orders: await listOrders(agentId), max: MAX_PER_AGENT }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "The saved orders could not be read." }, { status: 500 });
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  const no = await refused(req, agentId);
  if (no) return no;
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "The request was not JSON." }, { status: 400 });
  }
  try {
    if (body.op === "save") {
      const order = await saveOrder(agentId, body.order);
      return NextResponse.json({ order, orders: await listOrders(agentId), max: MAX_PER_AGENT });
    }
    if (body.op === "delete" && typeof body.id === "string") return NextResponse.json({ orders: await deleteOrder(agentId, body.id), max: MAX_PER_AGENT });
    if (body.op === "used" && typeof body.id === "string") return NextResponse.json({ orders: await markUsed(agentId, body.id), max: MAX_PER_AGENT });
    return NextResponse.json({ error: "Unknown op." }, { status: 400 });
  } catch (err) {
    const status = err instanceof OrderError ? err.status : 500;
    return NextResponse.json({ error: err instanceof Error ? err.message : "It failed." }, { status });
  }
}
