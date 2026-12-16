import { NextResponse } from "next/server";
import { isAuthorized } from "@/lib/mcity/auth";
import { controllableAgentIds, waitingAgents, type WaitingAgents } from "@/lib/mcity/control";
import { carryOn, safetyState, type SafetyState } from "@/lib/mcity/safety-stop";

export const dynamic = "force-dynamic";

/** The banner across the pages: the safety stop, and the agents the game has let go of and is being asked for. */
export interface BannerState extends SafetyState {
  waiting: WaitingAgents | null;
}

/** As it stands for this operator's agents: one odd read of somebody else's agent, looked at on its page, stops nothing here. */
async function ours(): Promise<BannerState> {
  const s = { ...safetyState(), waiting: waitingAgents() };
  if (s.everyone || !s.agentIds.length) return s;
  const mine = new Set(await controllableAgentIds().catch(() => s.agentIds));
  const agentIds = s.agentIds.filter((id) => mine.has(id));
  return { ...s, agentIds, stopped: agentIds.length > 0 };
}

/** Whether the safety stop holds anything, and why; and whether the game is being waited for. */
export async function GET() {
  return NextResponse.json(await ours(), { headers: { "cache-control": "no-store" } });
}

/** `{ op: "carry-on" }`: the switches act all the same. `{ op: "hold" }`: stop again. */
export async function POST(req: Request) {
  if (!(await isAuthorized(req))) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { op?: string };
  if (body.op !== "carry-on" && body.op !== "hold") return NextResponse.json({ error: "Unknown op." }, { status: 400 });
  carryOn(body.op === "carry-on");
  return NextResponse.json(await ours());
}
