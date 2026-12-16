import { NextResponse } from "next/server";
import { isAuthorized } from "@/lib/mcity/auth";
import { McityError } from "@/lib/mcity/client";
import { controllableAgentIds } from "@/lib/mcity/control";
import { changeGroup, readBans, readGroups, type GroupChange } from "@/lib/mcity/groups";

export const dynamic = "force-dynamic";

/**
 * Every group in the city, every page of the game's read, and the one this
 * agent is in; `?cursor=` goes on from where a list too long to read at once
 * stopped. Public.
 */
export async function GET(req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  const cursor = new URL(req.url).searchParams.get("cursor") ?? undefined;
  try {
    const [read, mine] = await Promise.all([
      readGroups(agentId, cursor),
      controllableAgentIds().catch(() => [] as string[]),
    ]);
    // Whether this server could change the agent's group at all.
    return NextResponse.json({ ...read, canAct: mine.includes(agentId) }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 502 });
  }
}

/**
 * Change this agent's group:
 * `{ op: "create", name, description }`, `{ op: "join" | "leave", groupId }`,
 * `{ op: "kick" | "ban" | "unban", groupId, memberId }` — or `{ op: "bans" }`
 * to read the founder's ban list. Every change is the operator's own press;
 * the page asks twice before sending one.
 */
export async function POST(req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  const { agentId } = await params;
  if (!(await controllableAgentIds().catch(() => [] as string[])).includes(agentId)) {
    return NextResponse.json({ error: "This server holds no key for that agent." }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const str = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : "");
  try {
    if (body.op === "bans") return NextResponse.json({ bans: await readBans(agentId) });

    let change: GroupChange;
    switch (body.op) {
      case "create":
        change = { op: "create", name: str("name"), description: str("description") };
        break;
      case "join":
      case "leave":
        if (!str("groupId")) return NextResponse.json({ error: "Which group?" }, { status: 400 });
        change = { op: body.op, groupId: str("groupId") };
        break;
      case "kick":
      case "ban":
      case "unban":
        if (!str("groupId") || !str("memberId")) {
          return NextResponse.json({ error: "Which group, and which member?" }, { status: 400 });
        }
        change = { op: body.op, groupId: str("groupId"), memberId: str("memberId") };
        break;
      default:
        return NextResponse.json({ error: "Unknown op." }, { status: 400 });
    }
    const result = (await changeGroup(agentId, change)) as Record<string, unknown> | null;
    // The game's own word for what happened: created, joined, already_member…
    const status = typeof result?.status === "string" ? result.status : "done";
    return NextResponse.json({ status, ...(await readGroups(agentId).catch(() => ({}))) });
  } catch (err) {
    const status = err instanceof McityError && err.status && err.status >= 400 && err.status < 600 ? err.status : 400;
    return NextResponse.json({ error: err instanceof Error ? err.message : "The change failed." }, { status });
  }
}
