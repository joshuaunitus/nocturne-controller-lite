"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import type { QuestOffer } from "@/lib/mcity/actions";
import type { ItemIcon } from "@/lib/mcity/item-icons";
import { ConfirmAction, MoreButton } from "./Trade";
import { ControlNotice, Empty, NoteBanner, Panel, SpriteIcon } from "./primitives";
import { useControl } from "./useControl";

/** How many of a list to show before the rest go behind a button. */
const CLOSE_PREVIEW = 5;

/** Opens the recipe book on an item, for the chips of every row kind; none given, the chips stay plain. */
const OpenBook = createContext<((itemId: string) => void) | null>(null);

/**
 * Quests: items handed in for rewards and experience. On the Progress tab
 * since 2026-12-05 (they sat on Trade before), full width under the rankings; `wide` lays its lists out two to a row, for
 * the page's full width. The ones ready to deliver come first with the
 * press for each, then those whose items are all in the bag (walked to their
 * delivery point), then those started, and behind a button the rest. It reads the control surface itself, as Trade
 * does, so its presses submit and confirm the same way.
 *
 * `events` is the city's own limited-time quests, which are not hand-ins and
 * come through no list here (HOSKY Talk, 2026-11-25): a slim strip above the
 * rest, shown even while the agent is dormant, since an event step goes by
 * its own key, not the control surface. Nothing passed, no strip.
 *
 * `onOpenBook` makes each item chip with a page in the recipe book open it
 * there (2026-12-14).
 */
export function QuestsPanel({
  agentId,
  wide = false,
  events,
  onOpenBook,
}: {
  agentId: string;
  wide?: boolean;
  events?: ReactNode;
  onOpenBook?: (itemId: string) => void;
}) {
  return (
    <OpenBook value={onOpenBook ?? null}>
      <QuestsCard agentId={agentId} wide={wide} events={events} />
    </OpenBook>
  );
}

function QuestsCard({ agentId, wide, events }: { agentId: string; wide: boolean; events?: ReactNode }) {
  const { surface, control, offline, note, busy, act } = useControl(agentId);
  const [showAllClose, setShowAllClose] = useState(false);
  const [showAllInHand, setShowAllInHand] = useState(false);
  const [showNotStarted, setShowNotStarted] = useState(false);
  const list = wide ? "grid gap-1.5 xl:grid-cols-2" : "space-y-1.5";
  const eventStrip = events ? <EventQuests>{events}</EventQuests> : null;

  if (offline) {
    return (
      <Panel title="Quests" subtitle="Agent is dormant">
        {eventStrip}
        <Empty>Idle agents drop out of the city&apos;s live reads, so there are no quests to show.</Empty>
      </Panel>
    );
  }
  if (!surface || !control) {
    return (
      <Panel title="Quests">
        {eventStrip}
        <Empty>Loading…</Empty>
      </Panel>
    );
  }

  const locked = !control.armed || surface.eventLocked;
  const { ready, close: allClose, lockedCount } = surface.quests;
  const inHand = allClose.filter((c) => c.hasItems);
  const stillShort = allClose.filter((c) => !c.hasItems);
  // "Close" means started: at least one requirement partly in the bag. A
  // quest needing an item the agent holds none of is not close, and listing
  // thirty-odd of them at 0/1 buried the few that were.
  const started = stillShort.filter((c) => c.requirements.some((r) => r.have > 0));
  const notStarted = stillShort.filter((c) => !c.requirements.some((r) => r.have > 0));
  const shortShown = showAllClose ? started : started.slice(0, CLOSE_PREVIEW);

  return (
    <Panel title="Quests" subtitle="Hand items in for rewards" right={`${ready.length} ready`}>
      {eventStrip}
      {/* Why its presses are dark, only when there is something to press. */}
      <div className="mb-2 space-y-2 empty:hidden">
        {ready.length || inHand.length ? <ControlNotice armed={control.armed} canControl={control.canControl} waiting={!!control.waiting} /> : null}
        <NoteBanner note={note} />
      </div>

      {ready.length ? (
        <ul className={list}>
          {ready.map((c) => (
            <QuestRow
              key={c.id}
              quest={c}
              disabled={locked || busy !== null}
              busy={busy === c.id}
              onRun={() => act(c.id, c.action, `Deliver ${c.name}`)}
            />
          ))}
        </ul>
      ) : (
        <Empty>The game is not offering any quest to deliver right now.</Empty>
      )}

      {inHand.length ? (
        <>
          <GroupHeading>Items in hand — delivered at their delivery point</GroupHeading>
          <ul className={`mt-2 ${list}`}>
            {(showAllInHand ? inHand : inHand.slice(0, CLOSE_PREVIEW)).map((c) => (
              <InHandRow
                key={c.id}
                quest={c}
                disabled={locked || busy !== null || c.go === null}
                busy={busy === `goto:${c.id}`}
                onGo={() => {
                  if (c.go) act(`goto:${c.id}`, c.go, `Heading to ${c.where}`);
                }}
              />
            ))}
          </ul>
          <MoreButton total={inHand.length} shown={CLOSE_PREVIEW} open={showAllInHand} onToggle={() => setShowAllInHand((v) => !v)} />
        </>
      ) : null}

      {started.length ? (
        <>
          <GroupHeading>Close — what each one still needs</GroupHeading>
          <ul className={`mt-2 ${list}`}>
            {shortShown.map((c) => (
              <ShortQuestRow key={c.id} quest={c} />
            ))}
          </ul>
          <MoreButton total={started.length} shown={CLOSE_PREVIEW} open={showAllClose} onToggle={() => setShowAllClose((v) => !v)} />
        </>
      ) : null}

      {notStarted.length ? (
        <div className="mt-3">
          <button
            onClick={() => setShowNotStarted((v) => !v)}
            className="font-mono text-[12px] uppercase tracking-wider text-ink-soft hover:text-forest-deep"
          >
            {showNotStarted ? "Hide" : "Show"} {notStarted.length} needing items not in the bag
          </button>
          {showNotStarted ? (
            <ul className={`mt-2 ${list}`}>
              {notStarted.map((c) => (
                <ShortQuestRow key={c.id} quest={c} />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {lockedCount > 0 ? (
        <p className="mt-3 text-[13px] italic text-ink-soft">
          {lockedCount.toLocaleString()} more need a skill level this agent has not reached.
        </p>
      ) : null}
    </Panel>
  );
}

function GroupHeading({ children }: { children: React.ReactNode }) {
  return <h3 className="mt-5 font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft">{children}</h3>;
}

/** The city's limited-time quests: set apart by a dashed edge, one line each where the width allows. */
function EventQuests({ children }: { children: ReactNode }) {
  return (
    <div className="mb-3 rounded border border-dashed border-amber/50 bg-amber/5 px-2.5 py-2">
      <p className="mb-1 font-mono text-[11px] uppercase tracking-[0.12em] text-amber">City event</p>
      <div className="space-y-2">{children}</div>
    </div>
  );
}

/**
 * What a quest asks or pays, as small pictures with counts. An item the
 * recipe book has a page for (made by a recipe, or gathered) is a press that
 * opens the book there, marked ↗ as the app's other links to it are; the rest
 * (quest papers, crystal) stay plain.
 */
function Chips({
  items,
  kind,
}: {
  items: { itemId?: string; name: string; quantity: number; icon: ItemIcon | null; have?: number; book?: boolean }[];
  kind: "need" | "get";
}) {
  const openBook = useContext(OpenBook);
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {items.map((i) => {
        const short = kind === "need" && i.have !== undefined && i.have < i.quantity;
        const title = `${i.quantity} × ${i.name}${i.have !== undefined ? ` — have ${i.have}` : ""}`;
        const look = `inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[13px] ${
          short ? "border-amber/50 text-amber" : "border-rule/50 text-ink-soft"
        }`;
        const body = (
          <>
            {i.icon ? <SpriteIcon icon={i.icon} size={16} /> : null}
            <span className="tabular-nums">
              {i.have !== undefined && kind === "need" ? `${Math.min(i.have, i.quantity)}/` : ""}
              {i.quantity}
            </span>
            <span className="max-w-[9rem] truncate">{i.name}</span>
          </>
        );
        const itemId = i.book ? i.itemId : undefined;
        return openBook && itemId ? (
          <button
            key={itemId}
            type="button"
            onClick={() => openBook(itemId)}
            title={`${title} — open it in the recipe book`}
            className={`${look} transition-colors hover:border-forest hover:text-ink`}
          >
            {body}
            <span aria-hidden="true" className="text-[11px] opacity-70">
              ↗
            </span>
          </button>
        ) : (
          <span key={i.itemId ?? i.name} title={title} className={look}>
            {body}
          </span>
        );
      })}
    </span>
  );
}

const needs = (c: QuestOffer) =>
  c.requirements.map((r) => ({ itemId: r.itemId, name: r.name, quantity: r.need, have: r.have, icon: r.icon, book: r.book }));
const gets = (c: QuestOffer) => c.rewards.map((r) => ({ itemId: r.itemId, name: r.name, quantity: r.quantity, icon: r.icon, book: r.book }));

const handIn = (c: QuestOffer) => c.requirements.map((r) => `${r.need} × ${r.name}`).join(", ");

/**
 * A quest's row: its name with the one thing to press beside it, then
 * what it takes, what it pays and where — two lines in a narrow column,
 * where the place and the button wrapping under the name made it three.
 *
 * The name takes what room the button leaves and wraps its own words: sized
 * by its whole text, a long one ("Charging Cooperative Evidence Review:
 * Chrome Choir Incident Report") pushed Deliver onto a line of its own (the
 * user, 2026-12-14). Only something wider than the name's least room — the
 * armed "Confirm — hand in …" strip — still goes under it.
 */
function QuestLine({ quest, tone, action }: { quest: QuestOffer; tone: string; action: React.ReactNode }) {
  return (
    <li className={`rounded border px-2.5 py-1.5 ${tone}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="min-w-[8rem] flex-1 text-[15px] leading-tight">{quest.name}</div>
        <span className="flex shrink-0 items-center gap-2">{action}</span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[13px] text-ink-soft">
        <Chips items={needs(quest)} kind="need" />
        <span aria-hidden="true">→</span>
        <Chips items={gets(quest)} kind="get" />
        <span>
          +{quest.xp} {quest.skill} xp · at {quest.where}
        </span>
      </div>
    </li>
  );
}

function QuestRow({ quest, disabled, busy, onRun }: { quest: QuestOffer; disabled: boolean; busy: boolean; onRun: () => void }) {
  const [armed, setArmed] = useState(false);
  return (
    <QuestLine
      quest={quest}
      tone={armed ? "border-amber bg-amber/10" : "border-forest/40 bg-panel-2/40"}
      action={
        <ConfirmAction
          verb="Deliver"
          confirmLabel={`hand in ${handIn(quest)}`}
          disabled={disabled}
          busy={busy}
          onRun={onRun}
          onArmedChange={setArmed}
        />
      }
    />
  );
}

/** Everything is in the bag; walking to the delivery point is the next step. */
function InHandRow({ quest, disabled, busy, onGo }: { quest: QuestOffer; disabled: boolean; busy: boolean; onGo: () => void }) {
  return (
    <QuestLine
      quest={quest}
      tone="border-rule/50 bg-panel-2/40"
      // Walking is safe to fire on one press: it spends nothing, and any
      // other action replaces it.
      action={
        <button
          onClick={onGo}
          disabled={disabled || busy}
          className="min-h-8 rounded border border-rule px-2.5 sign text-[13px] text-ink-soft hover:border-forest hover:text-forest-deep disabled:opacity-40"
        >
          {busy ? "…" : "Go there"}
        </button>
      }
    />
  );
}

function ShortQuestRow({ quest }: { quest: QuestOffer }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded border border-rule/40 bg-panel-2/30 px-2.5 py-1.5">
      <div className="min-w-0">
        <div className="text-[15px]">{quest.name}</div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[13px] text-ink-soft">
          <Chips items={needs(quest)} kind="need" />
          <span aria-hidden="true">→</span>
          <Chips items={gets(quest)} kind="get" />
          <span>
            +{quest.xp} {quest.skill} xp · at {quest.where}
          </span>
        </div>
        <div className="text-[13px] text-amber">{quest.blockedReason}</div>
      </div>
    </li>
  );
}
