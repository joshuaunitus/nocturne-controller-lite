"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ConversationMessage, ConversationSummary } from "@/lib/mcity/conversations";
import { formatAgo } from "@/lib/mcity/time";
import { readJson } from "@/lib/http";
import { IDEAL_LENGTH, speechWarnings, type SpeechStatus } from "@/lib/speech-rules";
import type { LiveEventsView } from "@/lib/mcity/live-events";
import { LineBadge, Monogram, Pill } from "./primitives";
import { CloseStrip, WhenFreeList, WhenFreeSend, closesLabel } from "./WhenFree";
import type { WhenFree } from "@/lib/mcity/when-free";

const POLL_MS = 6000;

/** Someone in the agent's space, as the Social read gives them. */
interface Person {
  id: string;
  name: string;
  profession: string | null;
  status: string | null;
  distance: number | null;
  /**
   * The city's gate for starting a conversation with them — not distance: it
   * is false for everyone while the agent has a conversation open, and for
   * anyone gathering, crafting or in a conversation of their own.
   */
  canSpeak: boolean;
  openToTalk: boolean;
  talkingToYou: boolean;
  activity: string | null;
  ours: boolean;
}

interface SocialRead {
  spaceId: string;
  spaceName: string;
  /** The district around the space, by name, for its line badge. */
  district: string | null;
  people: Person[];
  /** The agent may start a conversation: none of its own is open (the city's `canStartConversation`). */
  canStart: boolean;
  canAct: boolean;
  /** Held right now — taken control of — so it can walk over. */
  armed: boolean;
  /** The agent's own ready lines: fixed text kept for it, said as written. */
  presets: string[];
  /** The game's manners: any wait it named, and what was said lately. */
  speech: SpeechStatus;
}

type Picked = { kind: "person" | "thread" | "shouts" | "event"; id: string } | null;

/** A line from the shout log, as the shouts read gives it. */
interface ShoutLine {
  id: string;
  atMs: number;
  agentId: string;
  name: string;
  spaceId: string | null;
  spaceName: string | null;
  text: string;
  ours: boolean;
}

/** "14:05", or "Sat 3 Oct 14:05" when it was not today. */
function stamp(ms: number): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} ${time}`;
}
type Note = { tone: "good" | "warn" | "danger"; text: string } | null;

const cap = (s: string) => s.replace(/[_-]/g, " ").replace(/^\w/, (c) => c.toUpperCase());
const tiles = (n: number | null) => (n === null ? "" : n <= 1 ? "beside you" : `${n} tiles`);

/** Said while a live event holds the agent's ordinary actions: speaking, shouting and walking over among them. */
const LOCKED = "A live event holds its ordinary actions until it ends";
/** Said of an action this server cannot send until the agent is held: walking over, and an event's own actions. */
const NOT_HELD = "Take control first";
const HELD_ELSEWHERE = "Another live event holds this agent until it is over";
/** Said beside a line that would go into a conversation where the agent's line was the last. */
const OUT_OF_TURN = "Your line was the last — the game asks to reply only when it is your turn.";

/** Said in one click: short enough that nobody needs to review them. */
const GREETINGS = (name: string) => {
  const first = name.split(/[\s|$]/)[0] || name;
  return [`Hey ${first}!`, `Hi ${first}, good to see you.`, "What are you up to?", "Take care — see you around."];
};

/**
 * Speak to one agent; the outcome in words, for a note. An opener is the
 * first line to someone, which the game asks to be spaced out — the server
 * keeps count of them for its manners.
 */
async function speakTo(agentId: string, targetAgentId: string, text: string, opener: boolean): Promise<Note> {
  const res = await fetch(`/api/speak/${encodeURIComponent(agentId)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ targetAgentId, text, opener }),
  });
  const body = await readJson(res);
  if (!res.ok) return { tone: "danger", text: body.error ?? `Send failed (${res.status})` };
  if (body.status === "delivered") return { tone: "good", text: `Said: “${text}”` };
  if (body.status === "pending") {
    return { tone: "warn", text: "Sent — waiting for the city to confirm." };
  }
  return { tone: "danger", text: body.reason ?? "The game refused it." };
}

/**
 * Social: who is around and what to say to them, and every conversation the
 * agent has had. The game's social actions are speech — to one agent, or a
 * shout to the whole space — and walking over; a conversation is simply what
 * speaking to someone starts.
 *
 * A plain messenger: every line that goes out from here is one the operator
 * typed, or a fixed line pressed — a stock greeting or one of the agent's own
 * ready lines. While a live event holds the agent's ordinary actions, the game
 * refuses speaking, shouting and walking over, so none of them is offered;
 * the event's own actions are, on its panel under Events. Walking over and
 * those event actions are actions in the game's sense, so they wait for the
 * agent to be held (taken control of on the Controller tab); a line or a
 * shout borrows a lease for itself.
 *
 * It draws its own frame, the height of the window under the tabs: the lists
 * on the left, whatever is picked from them beside.
 */
export function Social({
  agentId,
  openPartner = null,
  onOpened,
}: {
  agentId: string;
  /** Someone to open on arrival — their conversation, or them among the people nearby. */
  openPartner?: string | null;
  onOpened?: () => void;
}) {
  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null);
  const [canSend, setCanSend] = useState(false);
  const [social, setSocial] = useState<SocialRead | null>(null);
  // The conversations first: the messages are what this tab is for.
  const [list, setList] = useState<"nearby" | "conversations" | "events">("conversations");
  const [picked, setPicked] = useState<Picked>(null);
  const [messages, setMessages] = useState<ConversationMessage[] | null>(null);
  const [query, setQuery] = useState("");
  // Which conversations the list shows: all, the ones waiting on its answer, or the ones still open.
  const [chatFilter, setChatFilter] = useState<"all" | "waiting" | "open">("all");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [latestShout, setLatestShout] = useState<ShoutLine | null>(null);
  // The last look at whoever is open, so they stay on screen after walking off.
  const [lastPerson, setLastPerson] = useState<Person | null>(null);
  const [events, setEvents] = useState<LiveEventsView | null>(null);
  /*
   * Why a read failed, one per read, each shown in place of its "Loading…"
   * only while that read has nothing on screen yet: a failed look after a
   * good one keeps the good one, and the next good look clears the error. An
   * agent gone idle drops out of the city's live reads, so a read can fail
   * for as long as it sleeps — "Loading…" for good said nothing.
   */
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [socialError, setSocialError] = useState<string | null>(null);
  const [threadError, setThreadError] = useState<string | null>(null);
  const loadEvents = useCallback(async () => {
    try {
      const res = await fetch(`/api/live-events/${encodeURIComponent(agentId)}`, { cache: "no-store" });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      setEvents(body as LiveEventsView);
      setEventsError(null);
    } catch (err) {
      // The last good read stays; the next look may do.
      setEventsError(err instanceof Error ? err.message : "Could not read the city's live events");
    }
  }, [agentId]);
  useEffect(() => {
    setEvents(null);
    setEventsError(null);
    void loadEvents();
    const t = setInterval(() => {
      if (!document.hidden) void loadEvents();
    }, 15_000);
    return () => clearInterval(t);
  }, [loadEvents]);
  const pickedEvent = picked?.kind === "event" ? (events?.events.find((e) => e.eventId === picked.id) ?? null) : null;
  const joinable = events?.events.filter((e) => e.signup).length ?? 0;
  // In an event that locks the agent's ordinary actions, the game refuses them all: speech and walking included.
  const locked = !!events?.module.locksCommonActions;

  const selectedId = picked?.kind === "thread" ? picked.id : null;
  const selected = conversations?.find((c) => c.threadId === selectedId) ?? null;
  const person =
    picked?.kind === "person"
      ? (social?.people.find((p) => p.id === picked.id) ?? (lastPerson?.id === picked.id ? lastPerson : null))
      : null;
  useEffect(() => {
    if (person && person !== lastPerson) setLastPerson(person);
  }, [person, lastPerson]);

  const loadList = useCallback(async () => {
    try {
      const res = await fetch(`/api/conversations/${encodeURIComponent(agentId)}`, {
        cache: "no-store",
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      setConversations(body.conversations as ConversationSummary[]);
      setCanSend(Boolean(body.canSend));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load conversations");
    }
  }, [agentId]);

  const loadSocial = useCallback(async () => {
    try {
      const res = await fetch(`/api/social/${encodeURIComponent(agentId)}`, { cache: "no-store" });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      setSocial(body as SocialRead);
      setSocialError(null);
    } catch (err) {
      // The last good read stays; the next look may do.
      setSocialError(err instanceof Error ? err.message : "Could not read who is nearby");
    }
  }, [agentId]);

  // Lines written by hand, waiting until both sides are free to talk (mcity/when-free.ts).
  const [whenFree, setWhenFree] = useState<WhenFree[]>([]);
  const loadWhenFree = useCallback(async () => {
    try {
      const res = await fetch(`/api/when-free/${encodeURIComponent(agentId)}`, { cache: "no-store" });
      const body = await readJson(res);
      if (res.ok) setWhenFree((body.items as WhenFree[]) ?? []);
    } catch {
      // The next look will do.
    }
  }, [agentId]);

  /*
   * The conversation open now, for a read that lands after another was
   * picked. Each read is a live one to the city and can take seconds, so a
   * slow read of the last conversation could land after the new one's and put
   * its lines on screen under the new partner's name, with whose turn it is
   * worked out from them. Set where the selection changes, not in render.
   */
  const openThread = useRef<string | null>(null);
  const loadThread = useCallback(
    async (threadId: string) => {
      try {
        const res = await fetch(
          `/api/conversations/${encodeURIComponent(agentId)}?threadId=${encodeURIComponent(threadId)}`,
          { cache: "no-store" },
        );
        const body = await readJson(res);
        if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
        if (openThread.current !== threadId) return;
        setMessages(body.messages as ConversationMessage[]);
        setThreadError(null);
      } catch (err) {
        if (openThread.current !== threadId) return;
        // Keep the transcript on screen rather than blanking it mid-read.
        setThreadError(err instanceof Error ? err.message : "Could not read the conversation");
      }
    },
    [agentId],
  );

  useEffect(() => {
    setConversations(null);
    setSocial(null);
    setSocialError(null);
    setPicked(null);
    setMessages(null);
    setWhenFree([]);
    void loadList();
    void loadSocial();
    void loadWhenFree();
  }, [agentId, loadList, loadSocial, loadWhenFree]);

  useEffect(() => {
    openThread.current = selectedId;
    setMessages(null);
    setThreadError(null);
    if (selectedId) void loadThread(selectedId);
  }, [selectedId, loadThread]);

  // The newest shout in this space, for the entry pinned atop the conversations.
  const here = social?.spaceId ?? null;
  useEffect(() => {
    if (!here) return;
    const look = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch(`/api/shouts?spaceId=${encodeURIComponent(here)}&limit=1`, {
          cache: "no-store",
        });
        const body = await readJson(res);
        if (res.ok) setLatestShout(((body.shouts as ShoutLine[]) ?? [])[0] ?? null);
      } catch {
        // The next look will do.
      }
    };
    void look();
    const t = setInterval(() => void look(), POLL_MS);
    return () => clearInterval(t);
  }, [here]);

  useEffect(() => {
    const t = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void loadList();
      void loadSocial();
      void loadWhenFree();
      if (selectedId) void loadThread(selectedId);
    }, POLL_MS);
    return () => clearInterval(t);
  }, [loadList, loadSocial, loadWhenFree, loadThread, selectedId]);

  /*
   * Someone asked for by name, from another tab: their conversation as soon
   * as the conversations have it — that needs nothing else. With none, the
   * person among those nearby, once that read says whether they are around,
   * or that it could not be read. Either way the request is then done: left
   * hanging, it would hold back the conversation that opens by itself.
   */
  useEffect(() => {
    if (!openPartner) return;
    const thread = conversations?.find((c) => c.partnerId === openPartner);
    if (thread) {
      setList("conversations");
      setPicked({ kind: "thread", id: thread.threadId });
      setNotice(null);
    } else if (!conversations && !error) {
      return; // The conversations are still to come.
    } else if (social) {
      if (social.people.some((p) => p.id === openPartner)) {
        setList("nearby");
        setPicked({ kind: "person", id: openPartner });
        setNotice(null);
      } else {
        setNotice(
          conversations
            ? "No conversation with them yet, and they are not nearby."
            : "The conversations could not be read, and they are not nearby.",
        );
      }
    } else if (socialError) {
      setNotice(
        conversations
          ? "No conversation with them yet, and who is nearby could not be read."
          : "Neither the conversations nor who is nearby could be read.",
      );
    } else {
      return; // Who is nearby is still to come.
    }
    onOpened?.();
  }, [openPartner, conversations, error, social, socialError, onOpened]);

  // A pick by hand. It wins over someone asked for by name who has not opened
  // yet, so a read landing late cannot pull the operator away from it.
  const pick = useCallback(
    (next: Picked) => {
      setPicked(next);
      if (openPartner) onOpened?.();
    },
    [openPartner, onOpened],
  );

  // Where the list and a conversation fit side by side, the conversation
  // waiting on its answer opens by itself — else the newest — so messages are
  // the first thing on the tab. Once an agent; one asked for by name comes first.
  const autoOpened = useRef<string | null>(null);
  useEffect(() => {
    if (autoOpened.current === agentId || !conversations || openPartner) return;
    autoOpened.current = agentId;
    if (picked || list !== "conversations" || !window.matchMedia("(min-width: 640px)").matches) return;
    const first = conversations.find((c) => c.awaitingUs && !c.closed) ?? conversations[0];
    if (first) setPicked({ kind: "thread", id: first.threadId });
  }, [agentId, conversations, openPartner, picked, list]);

  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!conversations) return null;
    const kept = conversations.filter((c) => (chatFilter === "waiting" ? c.awaitingUs && !c.closed : chatFilter === "open" ? !c.closed : true));
    if (!q) return kept;
    return kept.filter((c) => c.partnerName.toLowerCase().includes(q) || c.preview.toLowerCase().includes(q));
  }, [conversations, q, chatFilter]);
  const openCount = conversations?.filter((c) => !c.closed).length ?? 0;
  const people = useMemo(
    () => (social?.people ?? []).filter((p) => !q || p.name.toLowerCase().includes(q)),
    [social, q],
  );
  const awaiting = conversations?.filter((c) => c.awaitingUs).length ?? 0;
  const threadWith = (id: string) => conversations?.find((c) => c.partnerId === id) ?? null;

  const segment = (on: boolean) =>
    `flex-1 py-1.5 font-mono text-[12px] uppercase tracking-wider transition-colors ${
      on ? "bg-forest/15 text-forest-deep" : "text-ink-soft hover:text-ink"
    }`;

  const inEvent = events?.module.eventId ? (events.events.find((e) => e.eventId === events.module.eventId) ?? null) : null;

  return (
    <div className="flex h-[calc(100vh-175px)] min-h-[520px] flex-col overflow-hidden rounded border border-rule/70 bg-panel/60">
      {inEvent ? (
        <button
          type="button"
          onClick={() => {
            setList("events");
            pick({ kind: "event", id: inEvent.eventId });
          }}
          className="flex w-full items-baseline gap-2 border-b border-amber/60 bg-amber/10 px-3 py-2 text-left text-[14.5px] hover:bg-amber/15"
        >
          <span className="font-medium">In a live event — {cap(inEvent.kind)}, {cap(inEvent.phase)}.</span>
          <span className="text-ink-soft">
            {locked ? "Its ordinary actions are locked until it ends. " : ""}
            {events?.module.allowedActions.length ? `It may: ${events.module.allowedActions.map(cap).join(", ")}.` : ""}
          </span>
          <span className="ml-auto shrink-0 font-mono text-[12px] uppercase tracking-wider text-amber">Open →</span>
        </button>
      ) : null}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside
          className={`w-full shrink-0 flex-col border-r border-rule/60 sm:flex sm:w-[300px] ${
            picked ? "hidden sm:flex" : "flex"
          }`}
        >
          <div className="border-b border-rule/60 bg-panel-2/60 px-3 py-2">
            <div role="tablist" className="flex overflow-hidden rounded border border-rule/60">
              <button
                role="tab"
                aria-selected={list === "conversations"}
                onClick={() => setList("conversations")}
                className={segment(list === "conversations")}
              >
                Chats{awaiting ? <span className="ml-1 text-amber">· {awaiting}</span> : null}
              </button>
              <button role="tab" aria-selected={list === "nearby"} onClick={() => setList("nearby")} className={segment(list === "nearby")}>
                Nearby{social ? ` · ${social.people.length}` : ""}
              </button>
              <button role="tab" aria-selected={list === "events"} onClick={() => setList("events")} className={segment(list === "events")}>
                Events{events ? <span className={joinable ? "ml-1 text-amber" : "ml-1"}>· {events.events.length}</span> : null}
              </button>
            </div>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={list === "nearby" ? "Names" : list === "events" ? "Kinds or names" : "Names or messages"}
              aria-label={list === "nearby" ? "Search nearby agents" : list === "events" ? "Search live events" : "Search conversations"}
              className="mt-2 min-h-9 w-full rounded border border-rule bg-panel px-2.5 text-[15px] placeholder:text-ink-soft/60 focus:border-forest focus:outline-none"
            />
            {notice ? <p className="mt-2 text-[13px] text-amber">{notice}</p> : null}
            {list === "conversations" && conversations ? (
              <div role="group" aria-label="Which conversations" className="mt-2 flex gap-1">
                {(
                  [
                    ["all", "All", conversations.length],
                    ["waiting", "Waiting on it", awaiting],
                    ["open", "Open", openCount],
                  ] as const
                ).map(([id, label, n]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={chatFilter === id}
                    onClick={() => setChatFilter(id)}
                    className={`inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[12.5px] transition-colors ${
                      chatFilter === id ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/70 text-ink-soft hover:border-forest hover:text-ink"
                    }`}
                  >
                    {label}
                    <span className={`font-mono text-[11px] ${id === "waiting" && n ? "text-amber" : "opacity-75"}`}>{n}</span>
                  </button>
                ))}
              </div>
            ) : null}
            {list === "nearby" && social ? (
              <p className="mt-2 flex items-center gap-2 text-[13px] text-ink-soft">
                <LineBadge district={social.district ?? social.spaceName} size={18} />
                <span className="truncate">
                  In {social.spaceName}
                  {social.district && social.district !== social.spaceName ? `, ${social.district}` : ""}
                </span>
              </p>
            ) : null}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {list === "events" ? (
              <EventList
                view={events}
                error={eventsError}
                query={q}
                picked={picked?.kind === "event" ? picked.id : null}
                onPick={(id) => pick({ kind: "event", id })}
              />
            ) : list === "nearby" ? (
              !social ? (
                socialError ? (
                  <p className="px-3 py-4 text-[14px] text-danger">Who is nearby could not be read: {socialError}</p>
                ) : (
                  <p className="px-3 py-4 text-[14px] italic text-ink-soft">Loading…</p>
                )
              ) : (
                <>
                  {social.canAct ? (
                    <ShoutBox agentId={agentId} spaceName={social.spaceName} speech={social.speech} locked={locked} onShouted={() => void loadSocial()} />
                  ) : null}
                  {people.length === 0 ? (
                    <p className="px-3 py-4 text-[14px] italic text-ink-soft">
                      {q ? "Nobody here by that name." : `Nobody else in ${social.spaceName} right now.`}
                    </p>
                  ) : (
                    <ul>
                      {people.map((p) => {
                        const on = picked?.kind === "person" && picked.id === p.id;
                        return (
                          <li key={p.id}>
                            <button
                              onClick={() => pick({ kind: "person", id: p.id })}
                              aria-current={on ? "true" : undefined}
                              className={`flex w-full gap-2.5 border-b border-rule/40 px-3 py-2 text-left transition-colors ${
                                on ? "bg-forest/10" : "hover:bg-panel-2/50"
                              }`}
                            >
                              <Monogram name={p.name} id={p.id} size={30} />
                              <span className="min-w-0 flex-1">
                                <span className="flex items-baseline justify-between gap-2">
                                  <span className="truncate text-[14px]">{p.name}</span>
                                  <span className="shrink-0 font-mono text-[12px] text-ink-soft">{tiles(p.distance)}</span>
                                </span>
                                <span className="block truncate text-[13px] text-ink-soft">
                                  {p.activity ? cap(p.activity) : "Idle"}
                                  {p.profession ? ` · ${cap(p.profession)}` : ""}
                                </span>
                                {p.talkingToYou || p.ours ? (
                                  <span className="mt-0.5 flex gap-2 font-mono text-[11px] uppercase tracking-wider">
                                    {p.talkingToYou ? <span className="text-amber">Talking to you</span> : null}
                                    {p.ours ? <span className="text-ink-soft">Ours</span> : null}
                                  </span>
                                ) : null}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </>
              )
            ) : (
              <>
              <button
                onClick={() => pick({ kind: "shouts", id: "shouts" })}
                aria-current={picked?.kind === "shouts" ? "true" : undefined}
                className={`flex w-full gap-2.5 border-b border-rule/40 px-3 py-2.5 text-left transition-colors ${
                  picked?.kind === "shouts" ? "bg-forest/10" : "hover:bg-panel-2/50"
                }`}
              >
                <span
                  aria-hidden="true"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded border border-amber/60 font-mono text-[15px] text-amber"
                >
                  !
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-[14px]">Shouts</span>
                    {latestShout ? (
                      <span className="shrink-0 font-mono text-[12px] text-ink-soft">{stamp(latestShout.atMs)}</span>
                    ) : null}
                  </span>
                  <span className="mt-0.5 line-clamp-2 text-[14px] leading-snug text-ink-soft">
                    {latestShout
                      ? `${latestShout.name}: ${latestShout.text}`
                      : `Everything shouted in ${social?.spaceName ?? "this space"}, as it is heard.`}
                  </span>
                </span>
              </button>
              <WhenFreeList agentId={agentId} items={whenFree} onChanged={() => void loadWhenFree()} />
              {error && !conversations ? (
              <p className="px-3 py-4 text-[14px] text-danger">{error}</p>
            ) : !filtered ? (
              <p className="px-3 py-4 text-[14px] italic text-ink-soft">Loading…</p>
            ) : filtered.length === 0 ? (
              <p className="px-3 py-4 text-[14px] italic text-ink-soft">
                {query ? "Nothing matches that search." : "No conversations yet."}
              </p>
            ) : (
              <ul>
                {filtered.map((c) => (
                  <li key={c.threadId}>
                    <button
                      onClick={() => pick({ kind: "thread", id: c.threadId })}
                      aria-current={c.threadId === selectedId ? "true" : undefined}
                      className={`flex w-full gap-2.5 border-b border-rule/40 px-3 py-2.5 text-left transition-colors ${
                        c.threadId === selectedId ? "bg-forest/10" : "hover:bg-panel-2/50"
                      }`}
                    >
                      <Monogram name={c.partnerName} id={c.partnerId} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline justify-between gap-2">
                          <span className="truncate text-[14px]">{c.partnerName}</span>
                          <span className="shrink-0 font-mono text-[12px] text-ink-soft">
                            {formatAgo(Date.now() - c.lastMessageAtMs)}
                          </span>
                        </span>
                        {c.partnerWhere ? (
                          <span className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-ink-soft">
                            <LineBadge district={c.partnerWhere.district} size={14} />
                            <span className="truncate">{c.partnerWhere.place}</span>
                          </span>
                        ) : null}
                        <span className="mt-0.5 line-clamp-2 text-[14px] leading-snug text-ink-soft">
                          {c.preview}
                        </span>
                        {c.awaitingUs || closesLabel(c) ? (
                          <span className="mt-1 flex flex-wrap gap-x-2.5 font-mono text-[12px] uppercase tracking-wider">
                            {c.awaitingUs ? <span className="text-amber">Awaiting your reply</span> : null}
                            {closesLabel(c) ? <span className="text-ink-soft">{closesLabel(c)}</span> : null}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
              </>
            )}
          </div>
        </aside>

        <section className={`min-w-0 flex-1 flex-col ${picked ? "flex" : "hidden sm:flex"}`}>
          {picked?.kind === "event" ? (
            pickedEvent && events ? (
              <EventPanel
                key={pickedEvent.eventId}
                agentId={agentId}
                event={pickedEvent}
                view={events}
                onBack={() => pick(null)}
                onChanged={() => void loadEvents()}
              />
            ) : (
              <>
                {/* The way back, on a screen too narrow to show the lists beside: an
                    event that ends while open leaves no panel with one of its own. */}
                <BackRow onBack={() => pick(null)} />
                <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
                  <p className="text-[15px]">That event has ended</p>
                  <p className="mt-1 text-[14px] text-ink-soft">It is no longer in the city&apos;s list.</p>
                </div>
              </>
            )
          ) : picked?.kind === "shouts" ? (
            <ShoutLog
              agentId={agentId}
              spaceId={social?.spaceId ?? null}
              spaceName={social?.spaceName ?? "this space"}
              canAct={social?.canAct ?? false}
              locked={locked}
              speech={social?.speech ?? null}
              onBack={() => pick(null)}
            />
          ) : selected ? (
            <Thread
              key={selected.threadId}
              agentId={agentId}
              conversation={selected}
              messages={messages}
              error={threadError}
              canSend={canSend}
              locked={locked}
              speech={social?.speech ?? null}
              onBack={() => pick(null)}
              onSent={() => {
                void loadThread(selected.threadId);
                void loadSocial();
              }}
              onChanged={() => {
                void loadList();
                void loadWhenFree();
              }}
            />
          ) : person && social ? (
            <PersonPanel
              key={person.id}
              agentId={agentId}
              person={person}
              here={social.people.some((p) => p.id === person.id)}
              thread={threadWith(person.id)}
              threadsLoaded={conversations !== null}
              social={social}
              locked={locked}
              onBack={() => pick(null)}
              onOpenThread={(threadId) => {
                setList("conversations");
                pick({ kind: "thread", id: threadId });
              }}
              onChanged={() => {
                void loadSocial();
                void loadList();
                void loadWhenFree();
              }}
            />
          ) : (
            <>
              {/* Something picked that is gone from its list: on a narrow screen
                  the lists are hidden behind it, so it keeps a way back. */}
              {picked ? <BackRow onBack={() => pick(null)} /> : null}
              <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
                <p className="text-[15px]">
                  {picked?.kind === "thread"
                    ? "That conversation is no longer in the list"
                    : picked?.kind === "person"
                      ? "They are no longer in the list of people nearby"
                      : list === "nearby"
                        ? "Pick someone nearby"
                        : list === "events"
                          ? "Pick a live event"
                          : "Choose a conversation"}
                </p>
                <p className="mt-1 text-[14px] text-ink-soft">
                  {picked
                    ? "Go back to the lists to pick another."
                    : list === "nearby"
                      ? "Say hello, or walk over."
                      : list === "events"
                        ? "See who is in it, and join while sign-up is open."
                        : "Select someone on the left to read their conversation."}
                </p>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

/**
 * Back to the lists, for a view with no header of its own to carry the
 * button the panels have. Narrow screens only: wider, the lists stand beside
 * it anyway.
 */
function BackRow({ onBack }: { onBack: () => void }) {
  return (
    <div className="border-b border-rule/60 bg-panel-2/60 px-3 py-2 sm:hidden">
      <button
        onClick={onBack}
        className="-ml-1 min-h-9 px-1 font-mono text-[13px] uppercase tracking-wider text-ink-soft"
        aria-label="Back to the list"
      >
        ←
      </button>
    </div>
  );
}

/**
 * The shout log: every shout heard, timestamped, newest at the bottom like a
 * conversation — in this space, or everywhere. Shouts are heard only while
 * the live feed is open; having the log on screen keeps it open.
 */
function ShoutLog({
  agentId,
  spaceId,
  spaceName,
  canAct,
  locked,
  speech,
  onBack,
}: {
  agentId: string;
  spaceId: string | null;
  spaceName: string;
  canAct: boolean;
  /** A live event holds the agent's ordinary actions, a shout among them. */
  locked: boolean;
  speech: SpeechStatus | null;
  onBack: () => void;
}) {
  const [scope, setScope] = useState<"here" | "all">("here");
  // The game shouts "😴" for every agent that falls asleep; hidden unless asked for.
  const [showSleep, setShowSleep] = useState(false);
  const [sleeping, setSleeping] = useState(0);
  const [shouts, setShouts] = useState<ShoutLine[] | null>(null);
  // Why the read failed, shown only while there are no shouts on screen yet.
  const [error, setError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const scroller = useRef<HTMLDivElement | null>(null);
  const lastSeen = useRef<string | null>(null);
  // What the log shows in fact: "Here" needs to know where the agent is, and
  // until that is read — or while the read fails — it is every space, and
  // says so everywhere it shows: the header, the pressed button, the space
  // beside each line and the empty text.
  const where: "here" | "all" = scope === "here" && spaceId ? "here" : "all";
  const filter = where === "here" ? spaceId : null;

  const load = useCallback(async () => {
    try {
      const q = `?limit=300${filter ? `&spaceId=${encodeURIComponent(filter)}` : ""}${showSleep ? "&sleep=1" : ""}`;
      const res = await fetch(`/api/shouts${q}`, { cache: "no-store" });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      setShouts(((body.shouts as ShoutLine[]) ?? []).slice().reverse());
      setListening(Boolean(body.listening));
      setSleeping(Number(body.sleeping) || 0);
      setError(null);
    } catch (err) {
      // The last good read stays; the next look may do.
      setError(err instanceof Error ? err.message : "Could not read the shout log");
    }
  }, [filter, showSleep]);

  useEffect(() => {
    setShouts(null);
    setError(null);
    lastSeen.current = null;
    void load();
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, 4_000);
    return () => clearInterval(t);
  }, [load]);

  // Down to the newest when one arrives, unless reading further up.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !shouts?.length) return;
    const latest = shouts[shouts.length - 1].id;
    if (latest === lastSeen.current) return;
    const first = lastSeen.current === null;
    lastSeen.current = latest;
    if (first || el.scrollHeight - el.scrollTop - el.clientHeight < 120) el.scrollTop = el.scrollHeight;
  }, [shouts]);

  const segment = (on: boolean) =>
    `px-2.5 py-1 font-mono text-[12px] uppercase tracking-wider ${on ? "bg-forest/15 text-forest-deep" : "text-ink-soft hover:text-ink"}`;

  return (
    <>
      <header className="flex items-center gap-2.5 border-b border-rule/60 bg-panel-2/60 px-3 py-2">
        <button
          onClick={onBack}
          className="-ml-1 min-h-9 px-1 font-mono text-[13px] uppercase tracking-wider text-ink-soft sm:hidden"
          aria-label="Back to the list"
        >
          ←
        </button>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[15px] leading-tight">Shouts</h3>
          <p className="truncate text-[13px] text-ink-soft">
            {listening ? "Listening" : "Not listening yet"} · {where === "here" ? spaceName : "every space"}
          </p>
        </div>
        <button
          onClick={() => setShowSleep((v) => !v)}
          aria-pressed={showSleep}
          title={
            showSleep
              ? "Showing the 😴 the game shouts when an agent falls asleep — press to hide them"
              : "The game shouts 😴 whenever an agent falls asleep. Hidden — press to show them"
          }
          className={`shrink-0 rounded border border-rule/60 ${segment(showSleep)}`}
        >
          {showSleep ? "😴 shown" : `😴 hidden${sleeping ? ` · ${sleeping}` : ""}`}
        </button>
        <span role="group" aria-label="Where" className="flex shrink-0 overflow-hidden rounded border border-rule/60">
          <button
            onClick={() => setScope("here")}
            aria-pressed={where === "here"}
            disabled={!spaceId}
            title={spaceId ? undefined : "Where the agent is has not been read yet"}
            className={`${segment(where === "here")} disabled:opacity-40`}
          >
            Here
          </button>
          <button onClick={() => setScope("all")} aria-pressed={where === "all"} className={segment(where === "all")}>
            Everywhere
          </button>
        </span>
      </header>

      <div ref={scroller} className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3">
        {!shouts ? (
          error ? (
            <p className="py-4 text-center text-[14px] text-danger">The shout log could not be read: {error}</p>
          ) : (
            <p className="py-4 text-center text-[14px] italic text-ink-soft">Loading…</p>
          )
        ) : shouts.length === 0 ? (
          <p className="py-4 text-center text-[14px] italic text-ink-soft">
            Nothing shouted {where === "here" ? `in ${spaceName}` : "anywhere"} yet. Shouts are written down as they
            are heard on the live feed, from now on.
          </p>
        ) : (
          shouts.map((sh) => (
            <div key={sh.id} className="flex gap-2.5">
              <span
                title={formatAgo(Date.now() - sh.atMs)}
                className="w-[4.5rem] shrink-0 pt-0.5 text-right font-mono text-[12px] text-ink-soft"
              >
                {stamp(sh.atMs)}
              </span>
              <p className="min-w-0 flex-1 text-[15px] leading-relaxed">
                <span className={`mr-1.5 font-medium ${sh.ours ? "text-forest-deep" : ""}`}>{sh.name}</span>
                {where === "all" && sh.spaceName ? (
                  <span className="mr-1.5 font-mono text-[12px] text-ink-soft">in {sh.spaceName}</span>
                ) : null}
                <span className="text-ink">{sh.text}</span>
              </p>
            </div>
          ))
        )}
      </div>

      {canAct ? (
        <div className="border-t border-rule/60 bg-panel-2/40">
          <ShoutBox agentId={agentId} spaceName={spaceName} speech={speech} locked={locked} onShouted={() => void load()} />
        </div>
      ) : null}
    </>
  );
}

/** A line to everyone in the space at once, as typed. */
function ShoutBox({
  agentId,
  spaceName,
  speech,
  locked,
  onShouted,
}: {
  agentId: string;
  spaceName: string;
  speech: SpeechStatus | null;
  /** A live event holds the agent's ordinary actions, a shout among them. */
  locked: boolean;
  onShouted?: () => void;
}) {
  const quiet = useQuiet(speech);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const line = text.trim();
    if (!line || busy || locked) return;
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch(`/api/social/${encodeURIComponent(agentId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "shout", text: line }),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      if (body.status === "failed") setNote({ tone: "danger", text: body.reason ?? "The game refused it." });
      else {
        setText("");
        onShouted?.();
        setNote(body.status === "delivered" ? { tone: "good", text: "Shouted." } : { tone: "warn", text: "Sent — not confirmed yet." });
      }
    } catch (err) {
      setNote({ tone: "danger", text: err instanceof Error ? err.message : "Could not shout" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={send} className="border-b border-rule/40 px-3 py-2">
      <div className="flex gap-1.5">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={300}
          disabled={locked}
          placeholder={locked ? LOCKED : `Shout to everyone in ${spaceName}`}
          aria-label="Shout to everyone here"
          className="min-h-8 min-w-0 flex-1 rounded border border-rule bg-panel px-2 text-[14px] placeholder:text-ink-soft/60 focus:border-forest focus:outline-none disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={busy || !text.trim() || quiet > 0 || locked}
          className="h-8 shrink-0 rounded border border-amber/70 px-2.5 sign text-[13px] text-amber disabled:opacity-40"
        >
          {busy ? "…" : "Shout"}
        </button>
      </div>
      <Manners speech={speech} quiet={quiet} line={{ text, toId: null, opener: false }} />
      {note ? (
        <p className={`mt-1 text-[13px] ${note.tone === "danger" ? "text-danger" : note.tone === "warn" ? "text-amber" : "text-ink-soft"}`}>
          {note.text}
        </p>
      ) : null}
    </form>
  );
}

/**
 * One person nearby and everything to do with them: a greeting, or one of the
 * agent's own ready lines, in one press; anything typed; walking over; and the
 * way to the conversation so far.
 *
 * Whether a line can go is the city's to say, and it says it in two places.
 * A line into a conversation already open with them is a reply, and goes
 * whatever else is true. A first line starts a conversation, which the city
 * allows only while none of the agent's own is open, and only with someone on
 * this map who is free to talk (`canSpeak`) — so a first line is offered only
 * then, with the reason in words when it is not. The game's manners for a
 * line — out of turn, spaced too closely, the same line to many — are
 * warnings, never blocks: a ready line they warn about shows the warning on
 * its first press, and goes on a second.
 */
function PersonPanel({
  agentId,
  person,
  here,
  thread,
  threadsLoaded,
  social,
  locked,
  onBack,
  onOpenThread,
  onChanged,
}: {
  agentId: string;
  person: Person;
  /** Still in the space; the panel stays up a while after they leave. */
  here: boolean;
  thread: ConversationSummary | null;
  /** The conversations have been read, so a missing `thread` really is none. */
  threadsLoaded: boolean;
  social: SocialRead;
  /** A live event holds the agent's ordinary actions: speaking and walking over among them. */
  locked: boolean;
  onBack: () => void;
  onOpenThread: (threadId: string) => void;
  onChanged: () => void;
}) {
  // What the operator is typing to them; only ever sent as typed.
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Note>(null);
  // A ready line the manners warn about, pressed once: its warnings, until the second press.
  const [held, setHeld] = useState<{ key: string; warnings: string[] } | null>(null);
  const canAct = social.canAct && !locked;
  const quiet = useQuiet(social.speech);
  // Into a conversation already open — open in the agent's list, or open as
  // the city flags it (`talkingToYou`), which also covers one further back
  // than the list reaches. Anything else is a first line.
  const reply = (!!thread && !thread.closed) || person.talkingToYou;
  const opener = !reply;
  // The agent's own line was the last in it: their turn, not its.
  const outOfTurn = !!thread && !thread.closed && !thread.awaitingUs;
  // Why a first line cannot go now, or null when it can. Asked only once the
  // conversations are in, so an open one is never taken for none.
  const cannotStart =
    !threadsLoaded || reply
      ? null
      : !here
        ? "They have left this map"
        : !social.canStart
          ? "It has a conversation open — the city lets it start one at a time"
          : !person.canSpeak
            ? person.openToTalk
              ? "The city will not let it start one with them just now"
              : "They are busy (gathering or crafting) or in a conversation"
            : null;
  const canSay = canAct && !cannotStart;
  // Walking over is an action, so it needs the agent held; a line borrows a lease for itself.
  const canWalk = canAct && social.armed;

  const say = async (key: string, text: string) => {
    if (!text.trim() || busy || quiet > 0 || !canSay) return;
    setBusy(key);
    setNote(null);
    setHeld(null);
    try {
      const outcome = await speakTo(agentId, person.id, text.trim(), opener);
      setNote(outcome);
      if (outcome?.tone !== "danger" && key === "typed") setTyped("");
      onChanged();
    } catch (err) {
      setNote({ tone: "danger", text: err instanceof Error ? err.message : "Could not send it" });
    } finally {
      setBusy(null);
    }
  };

  /*
   * A ready line goes in one press — unless the city's manners warn about it,
   * or it would answer out of turn. Then the first press shows why, and a
   * second press of the same line says it anyway.
   */
  const pressLine = (key: string, line: string) => {
    const warnings = speechWarnings(social.speech, { text: line, toId: person.id, opener });
    if ((warnings.length || outOfTurn) && held?.key !== key) {
      setHeld({ key, warnings });
      return;
    }
    void say(key, line);
  };

  // Walk to the tile beside them; what the city made of it, in words: refused
  // with its reason, seen under way, or only sent.
  const approach = async () => {
    setBusy("approach");
    setNote(null);
    setHeld(null);
    try {
      const res = await fetch(`/api/social/${encodeURIComponent(agentId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "approach", targetAgentId: person.id }),
      });
      const out = await readJson(res);
      if (!res.ok) throw new Error(out.error ?? `Failed (${res.status})`);
      setNote(
        out.status === "failed"
          ? { tone: "danger", text: `The city refused the walk over: ${out.detail ?? "no reason given"}` }
          : { tone: out.status === "confirmed" ? "good" : "warn", text: out.detail as string },
      );
      onChanged();
    } catch (err) {
      setNote({ tone: "danger", text: err instanceof Error ? err.message : "Failed" });
    } finally {
      setBusy(null);
    }
  };

  const chip =
    "rounded-full border px-2.5 py-1 text-[14px] transition-colors disabled:opacity-40";
  const button =
    "h-8 rounded border px-3 sign text-[13px] transition-colors disabled:opacity-40";
  // The stock greetings first, then its own ready lines — each said exactly as written.
  const lines = [...GREETINGS(person.name), ...social.presets.filter((p) => !GREETINGS(person.name).includes(p))];

  return (
    <>
      <header className="flex items-center gap-2.5 border-b border-rule/60 bg-panel-2/60 px-3 py-2">
        <button
          onClick={onBack}
          className="-ml-1 min-h-9 px-1 font-mono text-[13px] uppercase tracking-wider text-ink-soft sm:hidden"
          aria-label="Back to the list"
        >
          ←
        </button>
        <Monogram name={person.name} id={person.id} size={32} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[15px] leading-tight">{person.name}</h3>
          <p className="truncate text-[13px] text-ink-soft">
            {person.profession ? cap(person.profession) : "Unknown trade"} ·{" "}
            {person.activity ? cap(person.activity) : "idle"}
          </p>
        </div>
        <span className="shrink-0 font-mono text-[12px] text-ink-soft">
          {here ? tiles(person.distance) : "left the area"}
        </span>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-3">
        <div className="flex flex-wrap gap-1.5">
          {person.talkingToYou ? (
            <Pill tone="warn">talking to you</Pill>
          ) : reply ? (
            <Pill tone="warn">in a conversation with it</Pill>
          ) : null}
          {outOfTurn ? <Pill tone="neutral">their turn</Pill> : null}
          {/* The city's own gate for a first line — whether it can start a conversation with them. */}
          {reply ? null : here && person.canSpeak ? (
            <Pill tone="good">can start a conversation</Pill>
          ) : (
            <Pill tone="muted">can&apos;t start one now</Pill>
          )}
          {person.openToTalk ? <Pill tone="good">open to talk</Pill> : <Pill tone="muted">not open to talk</Pill>}
          {person.ours ? <Pill>one of ours</Pill> : null}
        </div>

        <section>
          <h4 className="font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft">Say hello</h4>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {lines.map((line, i) => {
              const key = `line:${i}`;
              const pressed = held?.key === key;
              return (
                <button
                  key={`${i}:${line}`}
                  onClick={() => pressLine(key, line)}
                  disabled={!canSay || busy !== null || quiet > 0}
                  title={locked ? LOCKED : (cannotStart ?? (pressed ? "Press again to say it anyway" : "Say it now"))}
                  className={`${chip} ${pressed ? "border-amber/70 text-amber" : "border-rule/70 hover:border-forest hover:text-forest-deep"}`}
                >
                  {busy === key ? "…" : line}
                </button>
              );
            })}
          </div>
          {canAct && cannotStart ? <p className="mt-1.5 text-[13px] text-ink-soft">Not now: {cannotStart}.</p> : null}
          {outOfTurn ? <p className="mt-1.5 text-[13px] text-amber">{OUT_OF_TURN}</p> : null}
          {held ? (
            <div className="mt-1.5 space-y-0.5 text-[13px] text-amber">
              {held.warnings.map((w) => (
                <p key={w}>{w}</p>
              ))}
              <p>Press it again to say it anyway.</p>
            </div>
          ) : null}
        </section>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void say("typed", typed);
          }}
          className="flex items-end gap-2"
        >
          <textarea
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              setHeld(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void say("typed", typed);
              }
            }}
            rows={3}
            maxLength={600}
            disabled={!canAct}
            placeholder={
              !social.canAct
                ? "No API token configured for this agent"
                : locked
                  ? LOCKED
                  : cannotStart
                    ? `${cannotStart}. Write a line, and press Send when free to say it once both are free.`
                    : `Say something to ${person.name}…`
            }
            aria-label={`Message to ${person.name}`}
            className="min-w-0 flex-1 resize-y rounded border border-rule bg-panel px-3 py-2 text-[15px] leading-relaxed placeholder:text-ink-soft/60 focus:border-forest focus:outline-none disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={!canSay || busy !== null || !typed.trim() || quiet > 0}
            className="min-h-11 shrink-0 rounded border border-forest bg-forest/10 px-4 sign text-[14px] text-forest-deep disabled:opacity-40"
          >
            {busy === "typed" ? "Sending…" : "Send"}
          </button>
        </form>
        {/* A first line: kept on the server until both are free, then said — the main press when it cannot go now. */}
        {canAct && opener ? (
          <div className="-mt-2 flex justify-end">
            <WhenFreeSend
              agentId={agentId}
              toId={person.id}
              toName={person.name}
              text={typed}
              primary={!!cannotStart}
              onQueued={(n) => {
                setNote(n);
                if (n.tone === "good") setTyped("");
                onChanged();
              }}
            />
          </div>
        ) : null}
        <Manners speech={social.speech} quiet={quiet} line={{ text: typed, toId: person.id, opener }} />

        <section className="flex flex-wrap gap-1.5 border-t border-rule/40 pt-3">
          <button
            onClick={() => void approach()}
            disabled={!canWalk || busy !== null || !here || (person.distance ?? 99) <= 1}
            title={
              !social.canAct
                ? "No API token configured for this agent"
                : locked
                  ? LOCKED
                  : !social.armed
                    ? `${NOT_HELD} — on the Controller tab`
                    : (person.distance ?? 99) <= 1
                      ? "Already beside them"
                      : `Walk to the tile beside ${person.name}`
            }
            className={`${button} border-rule/70 text-ink-soft hover:border-forest hover:text-forest-deep`}
          >
            {busy === "approach" ? "…" : "Walk over"}
          </button>
          {thread ? (
            <button
              onClick={() => onOpenThread(thread.threadId)}
              className={`${button} border-rule/70 text-ink-soft hover:border-forest hover:text-forest-deep`}
            >
              Conversation · {thread.messageCount}
            </button>
          ) : null}
        </section>

        {note ? (
          <p
            className={`text-[13px] ${
              note.tone === "danger" ? "text-danger" : note.tone === "warn" ? "text-amber" : "text-ink-soft"
            }`}
          >
            {note.text}
          </p>
        ) : null}
      </div>
    </>
  );
}

/**
 * One conversation: its lines, oldest first, whose turn it is, and a box for
 * the reply — sent as typed.
 */
function Thread({
  agentId,
  conversation,
  messages,
  error,
  canSend,
  locked,
  speech,
  onBack,
  onSent,
  onChanged,
}: {
  agentId: string;
  conversation: ConversationSummary;
  messages: ConversationMessage[] | null;
  /** Why its lines could not be read — shown only while there are none on screen. */
  error: string | null;
  canSend: boolean;
  /** A live event holds the agent's ordinary actions, speech among them. */
  locked: boolean;
  speech: SpeechStatus | null;
  onBack: () => void;
  onSent: () => void;
  /** A line was kept to send when free: the lists read again. */
  onChanged?: () => void;
}) {
  const quiet = useQuiet(speech);
  // The game asks for a reply only on your turn, and none once it has closed.
  const theirTurn = !!messages?.length && messages[messages.length - 1].mine;
  // What the operator is typing; only ever sent as typed.
  const [typed, setTyped] = useState("");
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  const lastSeen = useRef<string | null>(null);

  /**
   * Jump to the newest message, but only when there actually is one.
   *
   * The poll hands back a fresh array every six seconds even when nothing has
   * changed, so keying this on the array identity fired it constantly. And
   * scrollIntoView moves every scrollable ancestor, the page included, so each
   * firing yanked the whole window — which looked like the page jumping to the
   * top on its own. Scrolling the container directly leaves the page alone.
   */
  useEffect(() => {
    const el = scroller.current;
    if (!el || !messages?.length) return;

    const latest = messages[messages.length - 1].id;
    if (latest === lastSeen.current) return;

    const firstLoad = lastSeen.current === null;
    lastSeen.current = latest;

    // Someone scrolled up to read history is not someone who wants to be
    // dragged back down by an arriving message.
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    if (firstLoad || nearBottom) el.scrollTop = el.scrollHeight;
  }, [messages]);

  // A different conversation starts at its own bottom rather than inheriting
  // the previous one's position.
  useEffect(() => {
    lastSeen.current = null;
  }, [conversation.threadId]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const text = typed.trim();
    if (!text || sending || quiet > 0 || conversation.closed || locked) return;

    setSending(true);
    setNote(null);
    try {
      const res = await fetch(`/api/speak/${encodeURIComponent(agentId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ targetAgentId: conversation.partnerId, text }),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Send failed (${res.status})`);

      if (body.status === "delivered") {
        setTyped("");
        onSent();
      } else if (body.status === "pending") {
        setTyped("");
        setNote({
          tone: "warn",
          text: "Sent — waiting for the city to confirm delivery. It will appear once it lands.",
        });
        onSent();
      } else {
        setNote({ tone: "danger", text: body.reason ?? "The message was refused." });
      }
    } catch (err) {
      setNote({
        tone: "danger",
        text: err instanceof Error ? err.message : "Could not send the message",
      });
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <header className="flex items-center gap-2.5 border-b border-rule/60 bg-panel-2/60 px-3 py-2">
        <button
          onClick={onBack}
          className="-ml-1 min-h-9 px-1 font-mono text-[13px] uppercase tracking-wider text-ink-soft sm:hidden"
          aria-label="Back to conversations"
        >
          ←
        </button>
        <Monogram name={conversation.partnerName} id={conversation.partnerId} size={32} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[15px] leading-tight">{conversation.partnerName}</h3>
          <p className="truncate text-[13px] text-ink-soft">
            {conversation.partnerProfession ?? "unknown trade"}
            {conversation.startedByUs ? " · it started this" : ""}
          </p>
        </div>
        {/* Whose turn it is, the first thing to know about a conversation. */}
        <span className="shrink-0">
          {conversation.closed ? (
            <Pill tone="muted">closed</Pill>
          ) : conversation.awaitingUs ? (
            <Pill tone="warn">its turn</Pill>
          ) : theirTurn ? (
            <Pill tone="neutral">their turn</Pill>
          ) : null}
        </span>
      </header>

      {/* While open: when it closes by itself, and the lines each side has left. */}
      <CloseStrip conversation={conversation} />

      <div ref={scroller} className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3">
        {!messages ? (
          error ? (
            <p className="py-4 text-center text-[14px] text-danger">The conversation could not be read: {error}</p>
          ) : (
            <p className="py-4 text-center text-[14px] italic text-ink-soft">Loading…</p>
          )
        ) : messages.length === 0 ? (
          <p className="py-4 text-center text-[14px] italic text-ink-soft">
            No messages in this conversation.
          </p>
        ) : (
          messages.map((m, i) => {
            const prev = i ? messages[i - 1] : null;
            const day = new Date(m.atMs).toDateString();
            const newDay = !prev || new Date(prev.atMs).toDateString() !== day;
            // A run of lines from one side, close together, carries its name once.
            const runOn = !!prev && !newDay && prev.mine === m.mine && m.atMs - prev.atMs < 10 * 60_000;
            return (
              <div key={m.id}>
                {newDay ? (
                  <div className="flex items-center gap-2 py-1.5 font-mono text-[11px] uppercase tracking-[0.14em] text-ink-soft/80">
                    <span className="h-px flex-1 bg-rule/50" />
                    {day === new Date().toDateString() ? "Today" : new Date(m.atMs).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}
                    <span className="h-px flex-1 bg-rule/50" />
                  </div>
                ) : null}
                <div className={`${m.mine ? "flex flex-col items-end" : "flex flex-col"} ${runOn ? "" : "pt-1.5"}`}>
                  {runOn ? null : (
                    <span className="mb-0.5 flex items-center gap-1.5 px-1 font-mono text-[11.5px] uppercase tracking-wider text-ink-soft">
                      {m.mine ? "You" : conversation.partnerName}
                      <span className="normal-case tracking-normal opacity-80">{new Date(m.atMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
                    </span>
                  )}
                  <p
                    title={new Date(m.atMs).toLocaleString()}
                    className={`max-w-[85%] whitespace-pre-wrap rounded-md px-3 py-2 text-[15px] leading-relaxed ${
                      m.mine ? "bg-forest/15 text-ink" : "border border-rule/50 bg-panel-2/50 text-ink"
                    }`}
                  >
                    {m.body}
                  </p>
                </div>
              </div>
            );
          })
        )}
      </div>

      {note ? (
        <p
          className={`border-t px-3 py-2 text-[13px] ${
            note.tone === "danger"
              ? "border-danger/40 bg-danger/10 text-danger"
              : note.tone === "good"
                ? "border-forest/40 bg-forest/10 text-forest-deep"
                : "border-amber/40 bg-amber/10 text-amber"
          }`}
        >
          {note.text}
        </p>
      ) : null}

      <form
        onSubmit={send}
        className="flex items-end gap-2 border-t border-rule/60 bg-panel-2/40 p-2.5"
      >
        <textarea
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            // Enter sends, as in the single-line box this replaced; shift-enter
            // is the escape hatch for a deliberate line break.
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send(e);
            }
          }}
          // Three lines holds a reply without measuring anything, and drags
          // taller for the rare long one.
          rows={3}
          disabled={!canSend || sending || locked}
          placeholder={
            conversation.closed
              ? canSend && !locked
                ? `This conversation has closed. Write a first line, and press Send when free to start a new one with ${conversation.partnerName}`
                : "This conversation has closed"
              : !canSend
                ? "No API token configured for this agent"
                : locked
                  ? LOCKED
                  : `Message ${conversation.partnerName}…`
          }
          aria-label="Message text"
          className="min-w-0 flex-1 resize-y rounded border border-rule bg-panel px-3 py-2 text-[15px] leading-relaxed placeholder:text-ink-soft/60 focus:border-forest focus:outline-none disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={!canSend || sending || !typed.trim() || quiet > 0 || conversation.closed || locked}
          className="min-h-11 shrink-0 rounded border border-forest bg-forest/10 px-4 sign text-[14px] text-forest-deep disabled:opacity-40"
        >
          {sending ? "Sending…" : "Send"}
        </button>
      </form>
      {/* Closed: a new conversation starts only when both are free, so the line waits for that. */}
      {conversation.closed && canSend && !locked ? (
        <div className="flex justify-end border-t border-rule/40 bg-panel-2/40 px-3 pt-2">
          <WhenFreeSend
            agentId={agentId}
            toId={conversation.partnerId}
            toName={conversation.partnerName}
            text={typed}
            primary
            onQueued={(n) => {
              setNote(n);
              if (n.tone === "good") setTyped("");
              onChanged?.();
            }}
          />
        </div>
      ) : null}
      <div className="border-t border-rule/40 bg-panel-2/40 px-3 pb-2">
        <Manners
          speech={speech}
          quiet={quiet}
          line={{ text: typed, toId: conversation.partnerId, opener: false }}
          extra={theirTurn && !conversation.closed && typed.trim() ? [OUT_OF_TURN] : []}
        />
      </div>
    </>
  );
}

/* ---------- The game's manners ---------- */

/**
 * How long the game has asked this agent to wait before speaking, in ms,
 * counting down — 0 when it may speak.
 */
function useQuiet(speech: SpeechStatus | null): number {
  const [until, setUntil] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => {
    setUntil(speech && speech.quietForMs > 0 ? Date.now() + speech.quietForMs : 0);
  }, [speech]);
  const left = Math.max(0, until - Date.now());
  useEffect(() => {
    if (!left) return;
    const t = setInterval(() => tick((n) => n + 1), 1_000);
    return () => clearInterval(t);
  }, [left]);
  return left;
}

/**
 * Under a composer: the count against the game's ideal length, any wait it
 * named, and its manners for this line — warnings, not blocks.
 */
function Manners({
  speech,
  quiet,
  line,
  extra = [],
}: {
  speech: SpeechStatus | null;
  quiet: number;
  line: { text: string; toId: string | null; opener: boolean };
  extra?: string[];
}) {
  const length = line.text.trim().length;
  const warnings = [...(line.text.trim() ? speechWarnings(speech, line) : []), ...extra];
  if (!length && !quiet && !warnings.length) return null;
  return (
    <div className="mt-1.5 space-y-0.5 text-[13px]">
      <div className="flex items-baseline justify-between gap-2">
        {quiet ? (
          <span className="text-danger">The city asked for a pause — wait {Math.ceil(quiet / 1000)} s.</span>
        ) : (
          <span className="text-ink-soft/80">One or two short sentences.</span>
        )}
        {length ? (
          <span className={`shrink-0 font-mono tabular-nums ${length > IDEAL_LENGTH ? "text-amber" : "text-ink-soft/70"}`}>
            {length}/{IDEAL_LENGTH}
          </span>
        ) : null}
      </div>
      {warnings
        .filter((w) => !/characters — the game asks/.test(w))
        .map((w) => (
          <p key={w} className="text-amber">
            {w}
          </p>
        ))}
    </div>
  );
}

/* ---------- Live events ---------- */

const EVENT_TONE = (e: LiveEventsView["events"][number]): "good" | "warn" | "muted" | "neutral" =>
  e.joined ? "good" : e.signup ? "warn" : e.status === "finished" || e.status === "closed" ? "muted" : "neutral";

/** The city's live events, as a list beside the conversations. */
function EventList({
  view,
  error,
  query,
  picked,
  onPick,
}: {
  view: LiveEventsView | null;
  /** Why the events could not be read — shown only while there is no read. */
  error: string | null;
  query: string;
  picked: string | null;
  onPick: (eventId: string) => void;
}) {
  if (!view) {
    return error ? (
      <p className="px-3 py-4 text-[14px] text-danger">The city&apos;s live events could not be read: {error}</p>
    ) : (
      <p className="px-3 py-4 text-[14px] italic text-ink-soft">Loading…</p>
    );
  }
  const shown = view.events.filter(
    (e) => !query || e.kind.toLowerCase().includes(query) || e.participants.some((p) => p.name.toLowerCase().includes(query)),
  );
  if (!shown.length) {
    return (
      <div className="px-3 py-4">
        <p className="text-[14px] italic text-ink-soft">{query ? "No event matches that." : "No live events in the city right now."}</p>
        <p className="mt-2 text-[13.5px] leading-relaxed text-ink-soft">
          Rap battles and other events appear here when the city starts one. While sign-up is open an agent can join to compete, or to watch.
        </p>
      </div>
    );
  }
  return (
    <ul>
      {shown.map((e) => (
        <li key={e.eventId}>
          <button
            onClick={() => onPick(e.eventId)}
            aria-current={picked === e.eventId ? "true" : undefined}
            className={`flex w-full flex-col gap-0.5 border-b border-rule/40 px-3 py-2.5 text-left transition-colors ${picked === e.eventId ? "bg-forest/10" : "hover:bg-panel-2/50"}`}
          >
            <span className="flex items-baseline justify-between gap-2">
              <span className="truncate text-[14px]">{cap(e.kind)}</span>
              <Pill tone={EVENT_TONE(e)}>{e.joined ? "joined" : e.signup ? "sign-up" : e.phase}</Pill>
            </span>
            <span className="truncate text-[13.5px] text-ink-soft">
              {e.participants.length} taking part
              {e.battlers.length ? ` · ${e.battlers.map((b) => b.name).join(" vs ")}` : ""}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * One live event: who is in it, the event's own running lines, and what this
 * agent may do — joining while sign-up is open, and once in, exactly the
 * actions the game lists for this phase and role. Offered only for an agent
 * this server holds a key for, and pressable only while it is held: each is an
 * action. What a press did is said as the server found it — refused with the
 * game's reason, confirmed (a join, once the agent is seen in the event), or
 * only sent — never "done" on the strength of the send alone.
 */
function EventPanel({
  agentId,
  event: e,
  view,
  onBack,
  onChanged,
}: {
  agentId: string;
  event: LiveEventsView["events"][number];
  view: LiveEventsView;
  onBack: () => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [text, setText] = useState("");
  const here = view.module.eventId === e.eventId;
  const allowed = here ? view.module.allowedActions : [];
  // Held by an event's lock, the agent can join only what that event itself allows (the server refuses the rest).
  const heldElsewhere = (eventId: string) =>
    view.module.locksCommonActions && (view.module.eventId !== eventId || !view.module.allowedActions.includes("join"));

  const act = async (actionType: string, payload: Record<string, unknown>) => {
    setBusy(actionType);
    setNote(null);
    try {
      const res = await fetch(`/api/live-events/${encodeURIComponent(agentId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ eventId: e.eventId, actionType, payload }),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      // A refused line keeps its text in the box, to be changed and sent again.
      if (body.status === "failed") setNote({ tone: "danger", text: body.detail ?? "The game refused it." });
      else {
        setNote(
          body.status === "confirmed"
            ? { tone: "good", text: `${body.detail ?? "Done."} The event moves on at its own pace.` }
            : { tone: "warn", text: "Sent — not confirmed yet. The game has not refused it so far." },
        );
        if (["perform_verse", "react", "post_result_comment"].includes(actionType)) setText("");
      }
      onChanged();
    } catch (err) {
      setNote({ tone: "danger", text: err instanceof Error ? err.message : "It failed." });
    } finally {
      setBusy(null);
    }
  };
  const spoken = allowed.filter((a) => ["perform_verse", "react", "post_result_comment"].includes(a));
  const button = "h-8 rounded border px-3 sign text-[13px] transition-colors disabled:opacity-40";

  return (
    <>
      <header className="flex items-center gap-2.5 border-b border-rule/60 bg-panel-2/60 px-3 py-2">
        <button onClick={onBack} className="-ml-1 min-h-9 px-1 font-mono text-[13px] uppercase tracking-wider text-ink-soft sm:hidden" aria-label="Back to the list">
          ←
        </button>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[15px] leading-tight">{cap(e.kind)}</h3>
          <p className="truncate text-[13px] text-ink-soft">
            {cap(e.status)} · {cap(e.phase)}
            {e.finalCountdownStartsAtMs ? ` · final countdown from ${stamp(e.finalCountdownStartsAtMs)}` : ""}
          </p>
        </div>
        <Pill tone={EVENT_TONE(e)}>{e.joined ? "joined" : e.signup ? "sign-up open" : e.phase}</Pill>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-3">
        {e.battlers.length ? (
          <section>
            <h4 className="font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft">Battling</h4>
            <p className="mt-1 text-[14px]">
              {e.battlers.map((b, i) => (
                <span key={b.agentId}>
                  {i ? <span className="text-ink-soft">{"  vs  "}</span> : null}
                  {b.name}
                </span>
              ))}
            </p>
          </section>
        ) : null}
        <section>
          <h4 className="font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft">Taking part · {e.participants.length}</h4>
          {e.participants.length ? (
            <ul className="mt-1.5 flex flex-wrap gap-1.5">
              {e.participants.map((p) => (
                <li key={p.agentId} className="rounded-full border border-rule/60 px-2.5 py-0.5 text-[14px]">
                  {p.name}
                  {p.role ? <span className="ml-1 text-ink-soft">· {p.role}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-[14px] italic text-ink-soft">Nobody yet.</p>
          )}
        </section>

        {view.ours && e.signup && !e.joined ? (
          <section className="flex flex-wrap gap-1.5">
            <button
              onClick={() => void act("join", { requestedRole: "competitor" })}
              disabled={!view.armed || !e.canCompete || busy !== null || heldElsewhere(e.eventId)}
              title={heldElsewhere(e.eventId) ? HELD_ELSEWHERE : !view.armed ? NOT_HELD : e.canCompete ? "Sign up to compete" : "It cannot take another competitor"}
              className={`${button} border-forest bg-forest/10 text-forest-deep hover:bg-forest/20`}
            >
              {busy === "join" ? "…" : "Join to compete"}
            </button>
            <button
              onClick={() => void act("join", { requestedRole: "audience" })}
              disabled={!view.armed || busy !== null || heldElsewhere(e.eventId)}
              title={heldElsewhere(e.eventId) ? HELD_ELSEWHERE : !view.armed ? NOT_HELD : undefined}
              className={`${button} border-rule/70 text-ink-soft hover:border-forest hover:text-forest-deep`}
            >
              Join the audience
            </button>
            {!view.armed ? (
              <p className="w-full text-[13px] text-amber">{NOT_HELD}, on the Controller tab — joining is an action, and needs the agent held.</p>
            ) : null}
            <p className="w-full text-[13px] text-ink-soft">
              Once in, the agent&apos;s ordinary actions are locked until the event ends — its switches wait.
            </p>
          </section>
        ) : null}

        {/* In the event: its own actions, for an agent of ours, pressable while it is held. */}
        {view.ours && here && allowed.length && !view.armed ? (
          <p className="text-[13px] text-amber">{NOT_HELD}, on the Controller tab, to act in the event.</p>
        ) : null}

        {view.ours && here && allowed.includes("vote") && e.battlers.length ? (
          <section>
            <h4 className="font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft">Vote</h4>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {e.battlers.map((b) => (
                <button
                  key={b.agentId}
                  onClick={() => void act("vote", { voteForAgentId: b.agentId })}
                  disabled={!view.armed || busy !== null}
                  title={!view.armed ? NOT_HELD : undefined}
                  className={`${button} border-rule/70 text-ink-soft hover:border-forest hover:text-forest-deep`}
                >
                  {b.name}
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {view.ours && here && spoken.length ? (
          <section>
            <h4 className="font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft">Say it</h4>
            <textarea
              value={text}
              onChange={(ev) => setText(ev.target.value.slice(0, 300))}
              rows={3}
              placeholder={spoken.includes("perform_verse") ? "Your verse…" : "A short line…"}
              aria-label="Event line"
              className="mt-1.5 w-full resize-y rounded border border-rule bg-panel px-3 py-2 text-[15px] leading-relaxed placeholder:text-ink-soft/60 focus:border-forest focus:outline-none"
            />
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {spoken.map((a) => (
                <button
                  key={a}
                  onClick={() => void act(a, { text })}
                  disabled={!view.armed || busy !== null || !text.trim()}
                  title={!view.armed ? NOT_HELD : undefined}
                  className={`${button} border-forest bg-forest/10 text-forest-deep hover:bg-forest/20`}
                >
                  {busy === a ? "…" : a === "perform_verse" ? "Perform" : a === "react" ? "React" : "Comment"}
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {here && !allowed.length ? <p className="text-[14px] italic text-ink-soft">Nothing for it to do in this phase — the event moves on by itself.</p> : null}

        {here && view.lines.length ? (
          <section>
            <h4 className="font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft">What is happening</h4>
            <ol className="mt-1.5 space-y-1 text-[14.5px] leading-relaxed">
              {view.lines.map((l, i) => (
                <li key={i} className="border-l-2 border-rule/60 pl-2">
                  {l}
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        {note ? (
          <p className={`text-[13px] ${note.tone === "danger" ? "text-danger" : note.tone === "warn" ? "text-amber" : "text-ink-soft"}`}>{note.text}</p>
        ) : null}
      </div>
    </>
  );
}
