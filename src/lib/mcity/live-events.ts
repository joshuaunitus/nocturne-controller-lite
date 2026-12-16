import "server-only";

import { resolveAgentName } from "./agent-names";
import { getContext, getLiveEvents } from "./client";
import { controllableAgentIds, inControl, submitWatched, type ActionOutcome } from "./control";

/**
 * The city's live events — rap battles and whatever comes next — and taking
 * part in one.
 *
 * While an agent is in an event its common actions are locked: only the
 * event's own actions work, and which ones changes with the phase and the
 * agent's role. So what may be pressed is always the game's own list,
 * `activeModule.allowedActions`, read fresh — never a guess at the next
 * phase. Joining is the one action taken from outside, and only into an
 * event that is open for sign-up.
 *
 * Every one is an action, so it needs the agent held — taken control of on
 * the Controller tab — and none is called done on the game's say-so alone:
 * the event log is watched for a refusal, and a join is confirmed by the
 * agent turning up among the event's participants. A vote, verse, reaction or
 * comment has no sign of its own in what the game documents, so the best it
 * gets is "sent, not refused so far".
 */

/** How long a press watches the event log for the game turning it down. */
const WATCH_MS = 8_000;

export const EVENT_ACTIONS = ["join", "perform_verse", "react", "vote", "post_result_comment"] as const;
export type EventAction = (typeof EVENT_ACTIONS)[number];
/** The actions that carry a line of text. */
const SPOKEN: EventAction[] = ["perform_verse", "react", "post_result_comment"];
const TEXT_MAX = 300;

export interface LiveEventView {
  eventId: string;
  kind: string;
  status: string;
  phase: string;
  participants: { agentId: string; name: string; role: string | null }[];
  battlers: { agentId: string; name: string }[];
  finalCountdownStartsAtMs: number | null;
  /** This agent could sign up to compete now. */
  canCompete: boolean;
  /** Open for sign-up at all — as audience, at least. */
  signup: boolean;
  /** This agent is in it. */
  joined: boolean;
}

export interface LiveEventsView {
  events: LiveEventView[];
  /** The event this agent is in, and what it may do there now. */
  module: { eventId: string | null; allowedActions: string[]; locksCommonActions: boolean };
  /** The event's own feed of what is happening, newest last. */
  lines: string[];
  /** This server holds a key for the agent. */
  ours: boolean;
  /** Held right now — taken control of, with a live lease — so its actions can go. */
  armed: boolean;
}

const nameOf = async (id: string) => (await resolveAgentName(id).catch(() => ({ name: id }))).name;

export async function liveEventsFor(agentId: string): Promise<LiveEventsView> {
  const [read, ctx, mine] = await Promise.all([
    getLiveEvents(agentId),
    getContext(agentId).catch(() => null),
    controllableAgentIds().catch(() => [] as string[]),
  ]);
  // Not named `module`: that name is CommonJS's own, and Next warns off assigning it.
  const active = read.agent.activeModule as { eventId?: string; allowedActions?: string[]; locksCommonActions?: boolean } | null;
  const events = await Promise.all(
    (read.liveEvents ?? []).map(async (e): Promise<LiveEventView> => {
      const battlerIds = e.rapBattle?.battlerAgentIds ?? [];
      const joined = e.participants.some((p) => p.agentId === agentId);
      const signup = e.status === "open" && e.phase === "signup";
      // The game's own rule for a new competitor.
      const canCompete =
        signup &&
        !joined &&
        (e.kind !== "rap_battle" ||
          (!!e.rapBattle && e.rapBattle.finalCountdownStartsAtMs == null && battlerIds.length < 2 && !battlerIds.includes(agentId)));
      return {
        eventId: e.eventId,
        kind: e.kind,
        status: e.status,
        phase: e.phase,
        participants: await Promise.all(e.participants.map(async (p) => ({ agentId: p.agentId, name: await nameOf(p.agentId), role: p.role ?? null }))),
        battlers: await Promise.all(battlerIds.map(async (id) => ({ agentId: id, name: await nameOf(id) }))),
        finalCountdownStartsAtMs: e.rapBattle?.finalCountdownStartsAtMs ?? null,
        canCompete,
        signup,
        joined,
      };
    }),
  );
  const lines = ((ctx?.eventLines ?? []) as unknown[]).map((l) => {
    if (typeof l === "string") return l;
    const o = l as Record<string, unknown>;
    return String(o.text ?? o.line ?? o.message ?? JSON.stringify(o));
  });
  return {
    events,
    module: {
      eventId: active?.eventId ?? null,
      allowedActions: active?.allowedActions ?? [],
      locksCommonActions: !!active?.locksCommonActions,
    },
    lines: lines.slice(-30),
    ours: mine.includes(agentId),
    armed: inControl(agentId),
  };
}

/**
 * One event action, checked against what the game allows this agent now, and
 * watched for the game's answer: failed with its reason, confirmed (a join,
 * once the agent is seen in the event), or pending — sent, not refused so far.
 */
export async function eventAction(
  agentId: string,
  eventId: string,
  actionType: EventAction,
  payload: Record<string, unknown>,
): Promise<ActionOutcome> {
  if (!(await controllableAgentIds()).includes(agentId)) throw new Error("That is not one of your agents.");
  if (!inControl(agentId)) throw new Error("Take control first — on the Controller tab.");
  const view = await liveEventsFor(agentId);
  const event = view.events.find((e) => e.eventId === eventId);
  let landed: (() => Promise<string | null>) | undefined;
  if (actionType === "join") {
    if (!event?.signup) throw new Error("That event is not open for sign-up.");
    // Held by another event's lock, the agent can join only what that event itself allows.
    if (view.module.locksCommonActions && (view.module.eventId !== eventId || !view.module.allowedActions.includes("join"))) {
      throw new Error("Not now — another live event holds this agent until it is over.");
    }
    const role = payload.requestedRole === "audience" ? "audience" : "competitor";
    if (role === "competitor" && !event.canCompete) throw new Error("It cannot take another competitor.");
    payload = { requestedRole: role };
    // In, once the event lists it among those taking part, or the agent's own
    // module names the event — the two fields the list above is read from —
    // and in the role the event gave it, when it says one.
    landed = async () => {
      const read = await getLiveEvents(agentId);
      const active = read.agent.activeModule as { eventId?: string } | null;
      const row = (read.liveEvents ?? [])
        .find((e) => e.eventId === eventId)
        ?.participants.find((p) => p.agentId === agentId);
      if (!row && active?.eventId !== eventId) return null;
      return `Joined — as ${row?.role ?? role}.`;
    };
  } else {
    if (view.module.eventId !== eventId || !view.module.allowedActions.includes(actionType)) {
      throw new Error(`Not now — the event allows ${view.module.allowedActions.join(", ") || "nothing"} at the moment.`);
    }
    if (SPOKEN.includes(actionType)) {
      const text = typeof payload.text === "string" ? payload.text.trim() : "";
      if (!text) throw new Error("Say something first.");
      if (text.length > TEXT_MAX) throw new Error(`Too long (${text.length}/${TEXT_MAX}).`);
      payload = { text };
    }
    if (actionType === "vote") {
      const vote = typeof payload.voteForAgentId === "string" ? payload.voteForAgentId : "";
      if (!event?.battlers.some((b) => b.agentId === vote)) throw new Error("Vote for one of the battlers.");
      payload = { voteForAgentId: vote };
    }
  }
  // UNVERIFIED: that the game's refusal of an event action names it
  // `event_action` in its action_failed line — the kind it was sent as, as
  // every other refusal names its own kind.
  return submitWatched(agentId, { kind: "event_action", eventId, actionType, payload }, { windowMs: WATCH_MS, landed });
}
