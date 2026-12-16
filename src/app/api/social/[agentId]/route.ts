import { NextResponse } from "next/server";
import { isAuthorized } from "@/lib/mcity/auth";
import { McityError, getContext, getNearbyAgents, getStaticWorld } from "@/lib/mcity/client";
import { controllableAgentIds, inControl, shout, submitWatched } from "@/lib/mcity/control";
import { noteManualAction, noteSpoken } from "@/lib/mcity/automation";
import { stepToward } from "@/lib/mcity/company";
import { getPresets } from "@/lib/mcity/presets";
import { speechStatus } from "@/lib/mcity/speech-limits";
import { noteShout } from "@/lib/mcity/shoutlog";
import { resolveAgentName } from "@/lib/mcity/agent-names";
import { districtOf } from "@/lib/mcity/places";

export const dynamic = "force-dynamic";

/**
 * The Social tab: who is around this agent in its space.
 *
 * `canSpeak` on each person is the city's own gate for starting a
 * conversation with them, not a measure of distance: it is false for everyone
 * while this agent has a conversation open (`canStart`, the agent's own
 * `canStartConversation`, says so), and for anyone gathering, crafting or in a
 * conversation of their own. A line into an open conversation is not held to
 * it.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  const agentId = decodeURIComponent((await params).agentId);
  try {
    const [nearby, ours, { world }, presets] = await Promise.all([
      getNearbyAgents(agentId),
      controllableAgentIds().catch(() => [] as string[]),
      getStaticWorld(),
      getPresets(agentId).catch(() => []),
    ]);
    const mine = new Set(ours);
    const spaceId = nearby.agent.position.spaceId;
    const people = nearby.agents
      .filter((a) => a.isOnSameMap && a.id !== agentId)
      .map((a) => ({
        id: a.id,
        name: a.name,
        profession: a.profession,
        status: a.status,
        distance: a.distance,
        canSpeak: a.canSpeak,
        openToTalk: a.isOpenToTalk,
        talkingToYou: a.isTalkingToYou,
        activity: a.activeAction ? (a.activeAction.activity ?? a.activeAction.kind) : null,
        ours: mine.has(a.id),
      }))
      // Anyone talking to it, then those it can start a conversation with,
      // then the rest — each by name, so the list holds still while people
      // shuffle about.
      .sort(
        (a, b) =>
          Number(b.talkingToYou) - Number(a.talkingToYou) ||
          Number(b.canSpeak) - Number(a.canSpeak) ||
          a.name.localeCompare(b.name),
      );
    return NextResponse.json(
      {
        spaceId,
        spaceName: world.spaces.get(spaceId)?.name ?? spaceId,
        district: (() => {
          const id = districtOf(world, spaceId);
          return id ? (world.spaces.get(id)?.name ?? id) : null;
        })(),
        people,
        // Read as the city sends it; only an outright false says no.
        canStart: nearby.agent.canStartConversation !== false,
        canAct: mine.has(agentId),
        // Held right now: walking over is an action, and needs it.
        armed: inControl(agentId),
        // The agent's own ready lines, offered beside the stock greetings.
        presets: presets.map((p) => p.text),
        // The game's manners: any wait it named, and what was said lately.
        speech: speechStatus(agentId),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    const status = err instanceof McityError ? (err.status ?? 502) : 500;
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status });
  }
}

const MAX_SHOUT = 300;
/**
 * How long a walk over waits to be seen under way, or turned down, before it
 * answers: long enough for the game's first ticks, short enough for a button.
 */
const WALK_WATCH_MS = 5_000;

const withoutStop = (s: string) => s.replace(/\.$/, "");

/**
 * `approach` walks over to someone — `{ status, detail }`: failed with the
 * game's reason, confirmed once the agent is seen setting off, or pending
 * when it is only sent; `shout` speaks to the whole space.
 */
export async function POST(req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  const agentId = decodeURIComponent((await params).agentId);
  const body = (await req.json().catch(() => ({}))) as {
    op?: string;
    targetAgentId?: string;
    text?: string;
  };
  const target = typeof body.targetAgentId === "string" ? body.targetAgentId : "";
  try {
    switch (body.op) {
      case "approach": {
        if (!target) return NextResponse.json({ error: "Who to walk to?" }, { status: 400 });
        // A walk is an action, so the agent must be held — asked before
        // anything is noted: a manual action keeps the switches off for a
        // while and lets go of any plan holding the agent, which a walk the
        // game was never sent should not do.
        if (!inControl(agentId)) return NextResponse.json({ error: "Take control first." }, { status: 409 });
        const step = await stepToward(agentId, target);
        if (!step.action) return NextResponse.json({ error: step.detail }, { status: 409 });
        const from = await getContext(agentId).catch(() => null);
        noteManualAction(agentId, String(step.action.kind ?? ""));
        // Under way once it is seen to move, or to take on a new action (the
        // walk); turned down if its event log says so; else only sent.
        const outcome = await submitWatched(agentId, step.action, {
          windowMs: WALK_WATCH_MS,
          landed: async () => {
            if (!from) return null;
            const was = from.agent;
            const { agent: now } = await getContext(agentId);
            const moved =
              now.position.spaceId !== was.position.spaceId ||
              now.position.x !== was.position.x ||
              now.position.y !== was.position.y;
            const started = !!now.activeAction && now.activeAction.actionId !== was.activeAction?.actionId;
            return moved || started ? "under way" : null;
          },
        });
        // The plan in words, and how it went; a refusal in the game's own.
        const detail =
          outcome.status === "failed"
            ? outcome.detail
            : `${withoutStop(step.detail)} — ${outcome.status === "confirmed" ? "under way" : "sent, not confirmed yet"}.`;
        return NextResponse.json({ status: outcome.status, detail });
      }
      case "shout": {
        const text = String(body.text ?? "").trim();
        if (!text) return NextResponse.json({ error: "Nothing to shout." }, { status: 400 });
        if (text.length > MAX_SHOUT) {
          return NextResponse.json({ error: `Too long (${text.length}/${MAX_SHOUT})` }, { status: 400 });
        }
        const outcome = await shout(agentId, text);
        if (outcome.status !== "failed") noteSpoken(agentId, "everyone here", text, outcome.status === "delivered");
        // Into the shout log once the city has echoed it, whether or not the feed is watching to hear it. A shout
        // not heard yet is left to the feed: logged here as said, its real copy would be dropped as a duplicate.
        if (outcome.status === "delivered") {
          const [me, ctx] = await Promise.all([
            resolveAgentName(agentId).catch(() => ({ name: agentId })),
            getContext(agentId).catch(() => null),
          ]);
          await noteShout({
            id: `sent:${agentId}:${Date.now()}`,
            atMs: Date.now(),
            agentId,
            name: me.name,
            spaceId: ctx?.agent.position.spaceId ?? null,
            text,
          });
        }
        return NextResponse.json(outcome);
      }
      default:
        return NextResponse.json({ error: "Unknown op." }, { status: 400 });
    }
  } catch (err) {
    const status = err instanceof McityError ? (err.status ?? 502) : 500;
    return NextResponse.json({ error: err instanceof Error ? err.message : "Failed" }, { status });
  }
}
