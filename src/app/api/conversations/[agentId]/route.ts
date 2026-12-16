import { NextResponse } from "next/server";
import { McityError, getStaticWorld } from "@/lib/mcity/client";
import { controllableAgentIds } from "@/lib/mcity/control";
import { isLive, liveAgent } from "@/lib/mcity/livefeed";
import { districtOf } from "@/lib/mcity/places";
import { listConversations, readConversation } from "@/lib/mcity/conversations";

export const dynamic = "force-dynamic";

/**
 * An agent's conversations — or, with `?threadId=`, the messages of one.
 *
 * One thread used to be its own route nested under this one,
 * `[agentId]/[threadId]`, and the dev server kept dropping it from its route
 * list after a restart, so every conversation opened to a 404. A query
 * parameter on this route cannot go missing that way.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ agentId: string }> },
) {
  const { agentId } = await params;
  const threadId = new URL(req.url).searchParams.get("threadId");
  try {
    if (threadId) {
      const messages = await readConversation(agentId, threadId);
      return NextResponse.json({ messages }, { headers: { "cache-control": "no-store" } });
    }
    const [conversations, controllable] = await Promise.all([
      listConversations(agentId),
      controllableAgentIds(),
    ]);
    // Where each partner is now, from the feed when it is already running —
    // never started for this, so a read of the list costs the city nothing.
    const world = isLive() ? (await getStaticWorld()).world : null;
    const withWhere = conversations.map((c) => {
      const at = world ? liveAgent(c.partnerId) : null;
      if (!at || !world) return { ...c, partnerWhere: null };
      const district = districtOf(world, at.spaceId);
      return {
        ...c,
        partnerWhere: {
          place: at.spaceId.startsWith("agent-room:") ? "Their room" : (world.spaces.get(at.spaceId)?.name ?? at.spaceId),
          district: district ? (world.spaces.get(district)?.name ?? district) : null,
        },
      };
    });
    return NextResponse.json(
      {
        conversations: withWhere,
        // Whether this server holds the agent's key, so the page offers the text box or not.
        canSend: controllable.includes(agentId),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    const status = err instanceof McityError ? (err.status ?? 502) : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unknown error" },
      { status },
    );
  }
}
