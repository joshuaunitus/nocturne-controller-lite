import { NextResponse } from "next/server";
import { isAuthorized } from "@/lib/mcity/auth";
import { McityError, getContext, getLiveAgents, getMerchants } from "@/lib/mcity/client";
import { LOCKED_TEXT, lockedByEvent } from "@/lib/mcity/event-lock";
import { buildActionSurface } from "@/lib/mcity/actions";
import {
  arm,
  controlState,
  controllableAgentIds,
  submitAction,
  tradeRefusal,
  wake,
} from "@/lib/mcity/control";
import { getPins, setPins } from "@/lib/mcity/pins";
import { getPresets, setPresets } from "@/lib/mcity/presets";
import { endTrip, goAnywhere } from "@/lib/mcity/travel";
import {
  getAutomation,
  noteManualAction,
  nudge,
  getAutomationLog,
  resumeIfEnabled,
  pauseEverything,
  resumeEverything,
  setAutomation,
  releaseByHand,
  toBench,
  toNodes,
  type RuleConfig,
} from "@/lib/mcity/automation";
import {
  clearQueue,
  craftJobFor,
  craftOrQueue,
  craftQueueView,
  moveQueued,
  removeQueued,
  resumeQueue,
  skipCraftJob,
  stopCraftJob,
} from "@/lib/mcity/craft-queue";
import { wantLive } from "@/lib/mcity/livefeed";
import { ownerOf } from "@/lib/mcity/ownership";
import { heldAction } from "@/lib/mcity/safety-stop";
import { takeBack } from "@/lib/mcity/placements";

export const dynamic = "force-dynamic";

function fail(err: unknown) {
  const status = err instanceof McityError ? (err.status ?? 502) : 500;
  return NextResponse.json(
    { error: err instanceof Error ? err.message : "Unknown error" },
    { status },
  );
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ agentId: string }> },
) {
  const { agentId } = await params;
  try {
    // Open while a panel polls: "Doing now" goes by the feed when it is newer than the read (actions.ts doingNow).
    wantLive();
    // The dashboard polls this, so it is where a loop lost to a restart gets
    // picked back up. Only for agents already under control — see the function.
    await resumeIfEnabled(agentId).catch(() => null);
    const [control, pins, automation, craftJob, presets, craftQueue] = await Promise.all([
      controlState(agentId),
      getPins(agentId),
      getAutomation(agentId),
      craftJobFor(agentId),
      getPresets(agentId),
      craftQueueView(agentId),
    ]);
    const automationLog = getAutomationLog(agentId);
    // A placement holding it: the switches wait until it is let go.
    const heldBy = ownerOf(agentId);
    try {
      const surface = await buildActionSurface(agentId);
      return NextResponse.json(
        { surface, control, pins, automation, automationLog, heldBy, craftJob, craftQueue, presets, offline: false },
        { headers: { "cache-control": "no-store" } },
      );
    } catch (err) {
      // Agents drop out of the world regularly. Control state is still
      // meaningful when they do, so report offline rather than failing.
      if (err instanceof McityError && err.status === 404) {
        return NextResponse.json(
          { surface: null, control, pins, automation, automationLog, heldBy, craftJob, craftQueue, presets, offline: true },
          { headers: { "cache-control": "no-store" } },
        );
      }
      throw err;
    }
  } catch (err) {
    return fail(err);
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ agentId: string }> },
) {
  // The gate checks this too; this route does not take its word for it.
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  const { agentId } = await params;

  let body: {
    op?: unknown;
    action?: unknown;
    /** False for a footstep: submit it and let the next read show where it went. */
    confirm?: boolean;
    merchantName?: unknown;
    itemId?: unknown;
    batches?: unknown;
    recipientAgentId?: unknown;
    quantity?: unknown;
    pins?: unknown;
    /** For "presets": the agent's ready lines, replacing what was stored. */
    presets?: unknown;
    automation?: unknown;
    /** For "automation-all": true resumes, anything else pauses. */
    on?: unknown;
    /** For "craft-queue": which recipe, and how many batches in all. */
    recipeId?: unknown;
    /** For "craft-queue-move": which way — the queued craft is `itemId`. */
    by?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 400 });
  }

  try {
    if (body.op === "arm") {
      const state = await arm(agentId);
      await resumeIfEnabled(agentId).catch(() => null);
      return NextResponse.json(state);
    }
    if (body.op === "release") {
      // Through the automation engine, not straight to the lease: the switches
      // have to go off with it, or a page poll would read "switches on, no loop"
      // as a restart to recover from and take the agent straight back. Its
      // craft queue goes too, or its next order would take the agent back.
      await releaseByHand(agentId);
      return NextResponse.json(await controlState(agentId));
    }
    if (body.op === "wake") return NextResponse.json(await wake(agentId));

    // Anything that acts in the world: not while a live event locks the agent
    // (the game's rule, event-lock.ts), and no second job over a running one.
    if (body.op === "transfer" || body.op === "buy" || body.op === "action") {
      const kind = body.op === "action" && body.action && typeof body.action === "object" ? String((body.action as Record<string, unknown>).kind ?? "") : "";
      if (kind === "perform_job") {
        const ctx = await getContext(agentId).catch(() => null);
        if (ctx?.agent.activeModule?.locksCommonActions) return NextResponse.json({ error: LOCKED_TEXT }, { status: 409 });
        if (ctx?.agent.isPerformingJob) return NextResponse.json({ error: "Already working: the profession job is running." }, { status: 409 });
      } else if (kind !== "event_action") {
        // A footstep (sent unconfirmed, a key at a time) or a salve may go by a look a moment old, so no read holds it
        // up; anything else reads fresh.
        const quick = body.op === "action" && (body.confirm === false || kind === "use_item");
        if (await lockedByEvent(agentId, { maxAgeMs: quick ? 2_000 : 0 })) return NextResponse.json({ error: LOCKED_TEXT }, { status: 409 });
      }
    }

    // Crystal moves between agents directly — no merchant, no distance — to
    // any agent on the map, ours or anyone's. The recipient must be online
    // when it lands.
    if (body.op === "transfer") {
      const recipientAgentId = String(body.recipientAgentId ?? "");
      const quantity = Math.round(Number(body.quantity ?? 0));
      if (!recipientAgentId || recipientAgentId === agentId) {
        return NextResponse.json({ error: "Pick a different agent to send to." }, { status: 400 });
      }
      if (!Number.isFinite(quantity) || quantity < 1) {
        return NextResponse.json({ error: "Amount must be a positive number." }, { status: 400 });
      }
      // The recipient has to be awake when this lands. An idle agent drops out
      // of the world within minutes, and a transfer to a dormant one is simply
      // swallowed — no error, no crystal. So rouse them first when we hold a
      // token for them; anyone else must be on the live map now, or it is not
      // sent — a name picked a while ago may have gone to sleep since.
      if ((await controllableAgentIds()).includes(recipientAgentId)) {
        await wake(recipientAgentId).catch(() => null);
      } else if (!(await getLiveAgents()).agents.some((a) => a.id === recipientAgentId)) {
        return NextResponse.json(
          { error: "That agent is not on the map now, and crystal only reaches an agent who is online. Nothing was sent." },
          { status: 409 },
        );
      }
      noteManualAction(agentId, "crystal_transfer");
      return NextResponse.json(
        await submitAction(agentId, { kind: "crystal_transfer", recipientAgentId, quantity }, { byHand: true }),
      );
    }

    // Buying several at once. The quantity is crystal, not units, and prices
    // move — a salve went 25 to 29 within a minute — so the batch size is read
    // fresh here rather than trusted from whatever the page last saw.
    if (body.op === "buy") {
      const merchantName = String(body.merchantName ?? "");
      const itemId = String(body.itemId ?? "");
      const batches = Math.max(1, Math.min(999, Math.round(Number(body.batches ?? 1))));
      if (!merchantName || !itemId) {
        return NextResponse.json({ error: "merchantName and itemId are required" }, { status: 400 });
      }
      const { merchants } = await getMerchants();
      const offer = merchants.find(
        (m) => m.trade.merchantName === merchantName && m.trade.itemId === itemId,
      );
      if (!offer) {
        return NextResponse.json({ error: "That merchant is no longer offering this." }, { status: 409 });
      }
      const quantity = offer.trade.batchMultiple * batches;
      noteManualAction(agentId, "trade");
      return NextResponse.json(
        await submitAction(
          agentId,
          { kind: "trade", merchantName: offer.trade.merchantName, itemId: offer.trade.itemId, quantity },
          { byHand: true },
        ),
      );
    }

    if (body.op === "action") {
      if (!body.action || typeof body.action !== "object") {
        return NextResponse.json({ error: "action must be an object" }, { status: 400 });
      }
      let action = body.action as Record<string, unknown>;
      // Ours, not the game's: get to a district (and a place in it) from
      // anywhere, stepping out of a building first. See travel.ts.
      if (action.kind === "go" && typeof action.districtId === "string") {
        return NextResponse.json(
          await goAnywhere(agentId, {
            districtId: action.districtId,
            areaId: typeof action.areaId === "string" ? action.areaId : undefined,
            insideId: typeof action.insideId === "string" ? action.insideId : undefined,
          }),
        );
      }
      // A trade the game is sure to refuse (an offer from an agent whose five slots are full) is said at once: nothing
      // is sent, and nothing waits on the game's word. See tradeRefusal.
      const refused = await tradeRefusal(agentId, action);
      if (refused) return NextResponse.json({ status: "failed", detail: refused });
      // This route is the hand-driven path; automation submits directly. Tell
      // the engine to keep its hands off work until this has had time to land.
      noteManualAction(agentId, String(action.kind ?? ""));
      endTrip(agentId, String(action.kind ?? ""));
      // A craft at a bench in another district goes there by district travel
      // first, and the craft on arrival: the game would walk the long way.
      // That trip goes by itself, so not under the safety stop: then the craft is simply sent.
      if (action.kind === "craft" && typeof action.recipeId === "string" && !heldAction(agentId, "travel_to_district")) {
        const away = await toBench(agentId, action.recipeId, { rule: "system", then: action });
        if (away) return NextResponse.json({ status: "pending", detail: `Off to ${away} by district travel, then crafting.` });
      }
      // A gather whose nodes are all in another district, the same; with one free where it stands, that one is named.
      if (action.kind === "gather" && !heldAction(agentId, "travel_to_district")) {
        const way = await toNodes(agentId, action).catch(() => null);
        if (way?.off) return NextResponse.json({ status: "pending", detail: `Off to ${way.off} by district travel, then starting there.` });
        if (way?.off === null) action = way.action;
      }
      return NextResponse.json(await submitAction(agentId, action, { confirm: body.confirm !== false, byHand: true }));
    }

    // "Go on then": look now rather than at the next tick.
    if (body.op === "nudge") return NextResponse.json(await nudge(agentId));

    // Out of the placement holding it, with its switches put back.
    if (body.op === "take-back") {
      await takeBack(agentId, { byHand: true });
      return NextResponse.json({ ok: true });
    }

    if (body.op === "automation") {
      const patch = (body.automation ?? {}) as Record<string, Partial<RuleConfig>>;
      const clean: Record<string, Partial<RuleConfig>> = {};
      for (const [rule, change] of Object.entries(patch)) {
        if (!change || typeof change !== "object") continue;
        const entry: Partial<RuleConfig> = {};
        if (typeof change.enabled === "boolean") entry.enabled = change.enabled;
        if (typeof change.threshold === "number") {
          entry.threshold = Math.min(100, Math.max(1, Math.round(change.threshold)));
        }
        // How many to keep in stock, for keep-food and keep-salves.
        if (typeof change.amount === "number") entry.amount = Math.min(500, Math.max(1, Math.round(change.amount)));
        // Crystal the buying switches leave alone (keep salves, keep a tool).
        if (typeof change.floor === "number") entry.floor = Math.min(1_000_000, Math.max(0, Math.round(change.floor)));
        // What a switch is aimed at: a gathering switch's sources, or the tools
        // the keep-a-tool switch keeps. An empty string clears it rather than
        // being stored.
        if (typeof change.target === "string") entry.target = change.target.trim();
        // Where a job switch works: "" here, "quietest", or a space id.
        if (typeof change.zone === "string") entry.zone = change.zone.trim().slice(0, 80);
        // Keep tool's helpers: our agents asked first for a kept tool, in order. An empty string clears them.
        if (typeof change.from === "string") {
          entry.from = [...new Set(change.from.split(",").map((s) => s.trim()).filter((s) => s && s !== agentId))].slice(0, 12).join(",");
        }
        if (Object.keys(entry).length) clean[rule] = entry;
      }
      return NextResponse.json(
        await setAutomation(agentId, clean as Parameters<typeof setAutomation>[1]),
      );
    }

    // A pause and a resume rather than an on and an off: see pauseEverything.
    if (body.op === "automation-all") {
      return NextResponse.json(
        body.on === true ? await resumeEverything(agentId) : await pauseEverything(agentId),
      );
    }

    // Past the game's hundred-a-time ceiling: the server feeds the orders.
    if (body.op === "craft-queue") {
      const recipeId = typeof body.recipeId === "string" ? body.recipeId : "";
      const batches = Math.floor(Number(body.batches ?? 0));
      if (!recipeId || !Number.isFinite(batches) || batches < 1) {
        return NextResponse.json({ error: "Pick a recipe and an amount." }, { status: 400 });
      }
      try {
        // With a job at work, it waits its turn; with none, it starts.
        const { job, queued } = await craftOrQueue(agentId, recipeId, batches);
        return NextResponse.json({ craftJob: job, queued, craftQueue: await craftQueueView(agentId) });
      } catch (err) {
        return NextResponse.json(
          { error: err instanceof Error ? err.message : "Could not queue that." },
          { status: 400 },
        );
      }
    }
    // Stop pauses what waits behind it; skip goes on to the next.
    if (body.op === "craft-queue-stop") {
      return NextResponse.json({ craftJob: await stopCraftJob(agentId) });
    }
    if (body.op === "craft-queue-skip") {
      await skipCraftJob(agentId);
      return NextResponse.json({ craftQueue: await craftQueueView(agentId) });
    }
    if (body.op === "craft-queue-resume") {
      await resumeQueue(agentId);
      return NextResponse.json({ craftQueue: await craftQueueView(agentId) });
    }
    if (body.op === "craft-queue-clear") {
      await clearQueue(agentId);
      return NextResponse.json({ craftQueue: await craftQueueView(agentId) });
    }
    if (body.op === "craft-queue-remove" || body.op === "craft-queue-move") {
      const itemId = typeof body.itemId === "string" ? body.itemId : "";
      if (!itemId) return NextResponse.json({ error: "Which one?" }, { status: 400 });
      try {
        if (body.op === "craft-queue-remove") await removeQueued(agentId, itemId);
        else await moveQueued(agentId, itemId, body.by === -1 ? -1 : 1);
      } catch (err) {
        return NextResponse.json({ error: err instanceof Error ? err.message : "It failed." }, { status: 400 });
      }
      return NextResponse.json({ craftQueue: await craftQueueView(agentId) });
    }

    if (body.op === "presets") {
      try {
        return NextResponse.json({ presets: await setPresets(agentId, body.presets) });
      } catch (err) {
        return NextResponse.json(
          { error: err instanceof Error ? err.message : "Could not save those lines." },
          { status: 400 },
        );
      }
    }

    if (body.op === "pins") {
      if (!Array.isArray(body.pins)) {
        return NextResponse.json({ error: "pins must be an array" }, { status: 400 });
      }
      return NextResponse.json({ pins: await setPins(agentId, body.pins as string[]) });
    }

    return NextResponse.json({ error: `Unknown op: ${String(body.op)}` }, { status: 400 });
  } catch (err) {
    return fail(err);
  }
}
