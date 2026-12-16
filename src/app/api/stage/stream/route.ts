import { controllableAgentIds } from "@/lib/mcity/control";
import { holdLive, isLive, liveAgent, liveSpaceExtras, liveSpaceView, liveWalk, onLiveTick } from "@/lib/mcity/livefeed";
import { ownerOf } from "@/lib/mcity/ownership";
import { placementRuns, soloIdOf } from "@/lib/mcity/placements";
import { stageView, watchStage } from "@/lib/mcity/stage";

export const dynamic = "force-dynamic";

/**
 * One space as the Map tab draws it, a server-sent event per game tick:
 * everyone there, its NPCs, enemies and resource nodes, where each of ours is
 * walking to, and the stage — the game clock, where each patrol is on its
 * path, and every cue under way. Given an agent, where it is wherever it is,
 * and what holds it. It holds the city's feed open while listened to, and
 * ends itself after a while so a vanished listener cannot hold it for good.
 */
const MAX_STREAM_MS = 10 * 60_000;

/** `space=auto` follows the agent: each tick tells of the space it is in then. */
const AUTO = "auto";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const asked = q.get("space") ?? "";
  const agentId = q.get("agent") ?? "";
  if (!asked || (asked === AUTO && !agentId)) return new Response("Which space?", { status: 400 });
  const ours = new Set(await controllableAgentIds().catch(() => [] as string[]));
  const encoder = new TextEncoder();
  // The stage first: it must have taken in a tick before this tells of it.
  watchStage();
  const release = holdLive();
  let stop = () => {};

  /** The agent named: where it is, what it is doing, and the plan that holds it. */
  const selfOf = () => {
    if (!agentId) return null;
    const w = liveWalk(agentId);
    const owner = ownerOf(agentId);
    const row = owner ? placementRuns().find((r) => r.id === owner.id)?.agents.find((a) => a.agentId === agentId) : null;
    return {
      id: agentId,
      at: w ? { spaceId: w.spaceId, x: w.x, y: w.y, idle: w.idle, destination: w.destination, activity: liveAgent(agentId)?.activity ?? null } : null,
      held: owner
        ? {
            by: owner.name,
            kind: owner.kind,
            placementId: owner.id,
            solo: owner.id === soloIdOf(agentId),
            state: row?.state ?? null,
            slot: row?.slot ?? null,
            note: row?.note ?? null,
          }
        : null,
    };
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let sentTick = 0;
      const write = (text: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop();
        }
      };
      const push = () => {
        const spaceId = asked === AUTO ? (liveWalk(agentId)?.spaceId ?? null) : asked;
        const space = liveSpaceView(spaceId ?? "");
        // The feed tells of a snapshot as of a tick: the same tick twice says nothing new.
        if (space.tick === sentTick) return;
        sentTick = space.tick;
        const extras = spaceId ? liveSpaceExtras(spaceId, ours) : { nodes: [], walks: {} };
        const stage = stageView(spaceId ?? "", agentId || undefined);
        // A busy room holds near a thousand agents. Ours go whole; the rest as bare positions,
        // x then y, which is all the crowd on the map needs — a fifth of the size or less.
        const named = space.agents.filter((a) => ours.has(a.id) || a.id === agentId);
        const crowd: number[] = [];
        for (const a of space.agents) if (!ours.has(a.id) && a.id !== agentId) crowd.push(a.x, a.y);
        // Nodes likewise: x, y, which kind (from the list beside), and 0 free, 1 worked, 2 worked out.
        const kinds: string[] = [];
        const nodes: number[] = [];
        for (const n of extras.nodes) {
          let k = kinds.indexOf(n.kind);
          if (k < 0) k = kinds.push(n.kind) - 1;
          nodes.push(n.x, n.y, k, n.state === "depleted" ? 2 : n.reservedBy ? 1 : 0);
        }
        write(
          `data: ${JSON.stringify({
            type: "stage",
            spaceId,
            tick: space.tick,
            generatedAt: space.generatedAt,
            agents: named,
            crowd,
            count: space.agents.length,
            enemies: space.enemies,
            npcs: space.npcs,
            nodeKinds: kinds,
            nodes,
            walks: extras.walks,
            self: selfOf(),
            stage,
          })}\n\n`,
        );
      };
      const unsubscribe = onLiveTick(push);
      const ping = setInterval(() => write(": ping\n\n"), 15_000);
      const end = setTimeout(() => stop(), MAX_STREAM_MS);
      stop = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        clearInterval(ping);
        clearTimeout(end);
        release();
        try {
          controller.close();
        } catch {
          // Already closed by the other side.
        }
      };
      req.signal.addEventListener("abort", () => stop());
      // What the feed already has, if it is live; else the first tick will do.
      if (isLive()) push();
    },
    cancel() {
      stop();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      connection: "keep-alive",
    },
  });
}
