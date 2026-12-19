"use client";

import { useEffect, useMemo, useRef, useState, type Ref } from "react";
import type { OfferView, ShopPrice, TradeItem, TradeView } from "@/lib/mcity/agent-trades";
import { ToolIcon } from "../map/icons";
import { SpriteIcon } from "../primitives";
import { factLine, hasCard, ItemCard, ItemTip } from "./ItemFacts";
import {
  againstShop,
  BookStack,
  bookWords,
  buyDraft,
  categoryLabel,
  eachOf,
  label,
  mini,
  num,
  pageOf,
  SCROLL_MT,
  sellDraft,
  sideOf,
  SortHead,
  timeLeft,
  useNow,
  WEEKLY_DEFAULT,
  type OrderDraft,
  type Side,
} from "./bits";

/** Which offers to show by who made them. */
export type Scope = "all" | "for" | "mine" | "ours" | "others";
type Facet = "scope" | "side" | "cat" | "take" | "soon";
export type OfferSort = "give" | "want" | "each" | "maker" | "ends";
/** A landing from another part of the page: a fresh start for the hall's own filters, once, and a sort to show it by. */
export type HallJump = { nonce: number; sort: { key: OfferSort; dir: 1 | -1 } | null };

/**
 * An offer row's columns, the heads' too, so they cannot drift: a narrow hall
 * reads each row as two lines, a wide one as one line, and a full-width one
 * (since 2026-12-10) gives the names room and the price its merchant mark beside it.
 */
const ROW_COLS =
  "grid-cols-[1rem_minmax(0,1fr)_auto] @2xl:grid-cols-[1rem_minmax(0,1.25fr)_minmax(0,1fr)_4.75rem_minmax(0,0.85fr)_3.25rem_6.75rem] @4xl:grid-cols-[1rem_minmax(0,1.25fr)_minmax(0,1fr)_7.5rem_minmax(0,0.85fr)_3.5rem_6.75rem]";
type ItemSort = "item" | "asks" | "bids" | "holds" | "count";

/** Rows a page: the hall stays one screen, however busy the market. */
const PAGE = 15;
/** "Ending soon": under two hours left of the 24. */
const SOON_MS = 2 * 3_600_000;
/** An offer the live market adds is lit this long, so the eye finds what moved. */
const FRESH_MS = 3_000;
/** How long the word that an offer being looked at has closed stays up. */
const GONE_MS = 8_000;

const SCOPES: { id: Scope; label: string; hint: string }[] = [
  { id: "all", label: "All", hint: "Every offer it can see" },
  { id: "for", label: "For it", hint: "Made for this agent alone" },
  { id: "mine", label: "Its own", hint: "Offers this agent made" },
  { id: "ours", label: "Ours", hint: "Made by our other agents" },
  { id: "others", label: "Others", hint: "Made by agents not ours" },
];
const SIDES: { id: Side | "any"; label: string; hint: string }[] = [
  { id: "any", label: "Any", hint: "Every kind of offer" },
  { id: "sell", label: "Selling", hint: "Items offered for crystal: this agent could buy" },
  { id: "buy", label: "Buying", hint: "Crystal offered for items: this agent could sell" },
  { id: "swap", label: "Swaps", hint: "An item for another item" },
];

const inScope = (o: OfferView, s: Scope) =>
  s === "all" || (s === "for" ? o.forMe : s === "mine" ? o.mine : s === "ours" ? o.makerOurs && !o.mine : !o.makerOurs);

/** The categories an offer is about: those of its items other than crystal. */
const catsOf = (o: OfferView) => [o.give, o.want].filter((i) => i.id !== "crystal").map((i) => i.category);

/** Why this agent cannot take the offer now — short for the row, long for a hover and the details; null when it can. */
export function blockedFor(o: OfferView, view: TradeView): { short: string; long: string } | null {
  if (o.mine) return null;
  if (view.publicOnly) return { short: "no control", long: "Take control of this agent to trade: the game shows its own offers, and takes its presses, only on its control session." };
  if (o.takerCanReceive === false) return { short: "no room", long: `No room in the bag for ${o.give.name}.` };
  const held = view.bag.find((b) => b.id === o.wantItemId)?.quantity ?? 0;
  if (held < o.wantQuantity)
    return { short: `short ${num(o.wantQuantity - held)}`, long: `It holds ${num(held)} of the ${num(o.wantQuantity)} × ${o.want.name} this asks.` };
  return null;
}

/**
 * The Trade Hall: every offer this agent can see — made for it, its own, our
 * other agents', everyone's — found by name, narrowed by who made it, which
 * way it goes, what kind of item and whether it can be taken now, and sorted
 * by any column. A page at a time, so a busy market stays one screen. Or the
 * same offers by item, an order book: who sells each, who buys, the best
 * price either way and the city merchants' beside them.
 *
 * Accept and Cancel ask twice, in a strip under the row that says what goes
 * and what comes. Nothing here trades by itself.
 */
export function TradeHall({
  agentId,
  view,
  locked,
  busy,
  run,
  scope,
  onScope,
  focus,
  onFocus,
  onDraft,
  side: sideProp,
  onSide,
  jump = null,
  onBook,
  returnTo = null,
  live = false,
  ref,
}: {
  agentId: string;
  view: TradeView;
  /** Not under control, or held by a live event: offers show, presses do not. */
  locked: boolean;
  busy: string | null;
  run: (key: string, action: Record<string, unknown>, label: string) => Promise<boolean>;
  scope: Scope;
  onScope: (s: Scope) => void;
  /** One item the hall is narrowed to, from the book or a row. */
  focus: string | null;
  onFocus: (itemId: string | null) => void;
  /** Fill the order builder. */
  onDraft: (d: Partial<OrderDraft>) => void;
  /** Which way the offers go, held by the page when it is to land the hall somewhere (a link from the recipe book). */
  side?: Side | "any";
  onSide?: (s: Side | "any") => void;
  /** A landing: a new nonce resets the page, the view and the hall's own filters, once. */
  jump?: HallJump | null;
  /** Open an item's page in the recipe book: its recipe, with so many to make, or where it is gathered. */
  onBook?: (itemId: string, make?: number) => void;
  /** The way back to the recipe that led here, shown while the hall is still on the item it asked for. */
  returnTo?: { label: string; onReturn: () => void } | null;
  /** The market is followed as it changes (the game's offer feed): an offer opened, taken or withdrawn shows at once. */
  live?: boolean;
  ref?: Ref<HTMLElement>;
}) {
  const now = useNow();
  const [mode, setMode] = useState<"offers" | "items">("offers");
  const [query, setQuery] = useState("");
  // What the search looks in: item names, or the agents who made the offers, kept apart so "ore" finds ore rather than
  // every agent with "ore" in their name. And one agent the hall is narrowed to, from a name pressed in a row.
  const [by, setBy] = useState<"item" | "agent">("item");
  const [who, setWho] = useState<{ id: string; name: string } | null>(null);
  const [ownSide, setOwnSide] = useState<Side | "any">("any");
  const side = sideProp ?? ownSide;
  const setSide = (s: Side | "any") => (onSide ? onSide(s) : setOwnSide(s));
  const [cats, setCats] = useState<Set<string>>(new Set());
  const [take, setTake] = useState(false);
  const [soon, setSoon] = useState(false);
  const [sort, setSort] = useState<{ key: OfferSort; dir: 1 | -1 }>({ key: "ends", dir: -1 });
  const [itemSort, setItemSort] = useState<{ key: ItemSort; dir: 1 | -1 }>({ key: "count", dir: -1 });
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(null), 6000);
    return () => clearTimeout(t);
  }, [armed]);

  // Offers the live market has just added, lit for a moment so the eye finds what moved.
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());
  const seenIds = useRef<Set<string> | null>(null);
  useEffect(() => {
    const before = seenIds.current;
    seenIds.current = new Set(view.offers.map((o) => o.offerId));
    if (!before) return;
    const added = view.offers.filter((o) => !before.has(o.offerId)).map((o) => o.offerId);
    if (added.length) setFresh((cur) => new Set([...cur, ...added]));
  }, [view.offers]);
  useEffect(() => {
    if (!fresh.size) return;
    const t = setTimeout(() => setFresh(new Set()), FRESH_MS);
    return () => clearTimeout(t);
  }, [fresh]);

  // An offer armed or opened that leaves the market while it is looked at — taken by someone else, withdrawn, run
  // out — is said so, rather than its strip going without a word. Not one this hall has just taken or withdrawn.
  const [gone, setGone] = useState<string | null>(null);
  useEffect(() => {
    if (!gone) return;
    const t = setTimeout(() => setGone(null), GONE_MS);
    return () => clearTimeout(t);
  }, [gone]);
  const lookedAt = useRef(new Map<string, OfferView>());
  const pressed = useRef(new Set<string>());
  for (const id of [armed, open]) {
    const o = id ? view.offers.find((x) => x.offerId === id) : undefined;
    if (o) lookedAt.current.set(o.offerId, o);
  }
  const vanished = [armed, open].find((id): id is string => !!id && !view.offers.some((o) => o.offerId === id)) ?? null;
  if (vanished) {
    const o = lookedAt.current.get(vanished);
    if (armed === vanished) setArmed(null);
    if (open === vanished) setOpen(null);
    if (!pressed.current.has(vanished))
      setGone(
        o
          ? `${o.mine ? "Its own offer" : `${o.makerName}'s offer`} of ${num(o.giveQuantity)} × ${o.give.name} for ${num(o.wantQuantity)} × ${o.want.name} has just closed: taken, withdrawn or run out.`
          : "The offer it was looking at has just closed.",
      );
  }

  // A landing from elsewhere on the page: the first page of offers, the hall's own filters cleared, its sort if it
  // brought one. Once for each landing — never again on an ordinary render. Adjusted while rendering, as React has
  // state follow a prop, so the hall never draws a frame with the old filters.
  const [landed, setLanded] = useState(0);
  if (jump && jump.nonce !== landed) {
    setLanded(jump.nonce);
    setPage(0);
    setMode("offers");
    setQuery("");
    setWho(null);
    setCats(new Set());
    setTake(false);
    setSoon(false);
    setOpen(null);
    setArmed(null);
    if (jump.sort) setSort(jump.sort);
  }

  const q = query.trim().toLowerCase();
  const blocked = (o: OfferView) => blockedFor(o, view);
  const focusItem = focus ? (view.catalog.find((i) => i.id === focus) ?? null) : null;

  // What the search and the picked item leave; the facets narrow it further, each counted against the others.
  const base = useMemo(
    () =>
      view.offers.filter(
        (o) =>
          (!focus || o.giveItemId === focus || o.wantItemId === focus) &&
          (!who || o.makerAgentId === who.id) &&
          (!q ||
            (by === "item"
              ? [o.give.name, o.want.name, o.giveItemId, o.wantItemId, o.offerId]
              : [o.makerName, o.mine ? "this agent" : "", o.makerAgentId, o.takerName ?? "", o.takerAgentId ?? ""]
            ).some((s) => s.toLowerCase().includes(q))),
      ),
    [view.offers, focus, who, by, q],
  );
  const pass = (o: OfferView, except?: Facet) =>
    (except === "scope" || inScope(o, scope)) &&
    (except === "side" || side === "any" || sideOf(o) === side) &&
    (except === "cat" || !cats.size || catsOf(o).some((c) => cats.has(c))) &&
    (except === "take" || !take || (!o.mine && !blocked(o))) &&
    (except === "soon" || !soon || o.expiresAtMs - now < SOON_MS);
  const count = (except: Facet, test: (o: OfferView) => boolean) => base.filter((o) => pass(o, except) && test(o)).length;

  const shown = base.filter((o) => pass(o));
  const catCounts = new Map<string, number>();
  for (const o of base) if (pass(o, "cat")) for (const c of new Set(catsOf(o))) catCounts.set(c, (catCounts.get(c) ?? 0) + 1);
  for (const c of cats) if (!catCounts.has(c)) catCounts.set(c, 0);
  const catList = [...catCounts.entries()].sort((a, b) => b[1] - a[1] || categoryLabel(a[0]).localeCompare(categoryLabel(b[0])));

  const sorted = useMemo(() => {
    const each = (o: OfferView) => eachOf(o)?.each;
    const by: Record<OfferSort, (a: OfferView, b: OfferView) => number> = {
      give: (a, b) => a.give.name.localeCompare(b.give.name) || a.giveQuantity - b.giveQuantity,
      want: (a, b) => a.want.name.localeCompare(b.want.name) || a.wantQuantity - b.wantQuantity,
      each: (a, b) => (each(a) ?? 0) - (each(b) ?? 0),
      maker: (a, b) => a.makerName.localeCompare(b.makerName),
      ends: (a, b) => a.expiresAtMs - b.expiresAtMs,
    };
    const plain = sort.key === "ends" && sort.dir === -1;
    return [...shown].sort((a, b) => {
      // As it opens — newest first — offers made for this agent stand at the top.
      if (plain && a.forMe !== b.forMe) return a.forMe ? -1 : 1;
      // A swap has no price each: last, whichever way.
      if (sort.key === "each" && (each(a) === undefined) !== (each(b) === undefined)) return each(a) === undefined ? 1 : -1;
      return by[sort.key](a, b) * sort.dir;
    });
  }, [shown, sort]);

  const pages = Math.max(1, Math.ceil(sorted.length / PAGE));
  const at = Math.min(page, pages - 1);
  const rows = sorted.slice(at * PAGE, at * PAGE + PAGE);

  const filtered = scope !== "all" || side !== "any" || cats.size > 0 || take || soon || !!q || !!focus || !!who;
  const clear = () => {
    onScope("all");
    setSide("any");
    setCats(new Set());
    setTake(false);
    setSoon(false);
    setQuery("");
    setWho(null);
    onFocus(null);
    setPage(0);
  };
  /** Only the offers one agent made: a name pressed in a row. */
  const showWho = (w: { id: string; name: string }) => {
    setWho(w);
    setMode("offers");
    setPage(0);
  };
  const again = (fn: () => void) => () => {
    fn();
    setPage(0);
  };

  const accept = (o: OfferView) => {
    const key = `${o.mine ? "cancel" : "accept"}:${o.offerId}`;
    pressed.current.add(o.offerId);
    setArmed(null);
    void run(
      key,
      o.mine ? { kind: "cancel_trade", offerId: o.offerId } : { kind: "accept_trade", offerId: o.offerId },
      o.mine
        ? `Withdraw the offer of ${num(o.giveQuantity)} × ${o.give.name}`
        : `Accept ${o.makerName}'s ${num(o.giveQuantity)} × ${o.give.name} for ${num(o.wantQuantity)} × ${o.want.name}`,
    );
  };

  return (
    <section ref={ref} tabIndex={-1} className={`@container min-w-0 overflow-hidden rounded-md border border-rule/70 bg-panel focus:outline-none ${SCROLL_MT}`}>
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-rule/70 px-4 py-2.5">
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 className="sign text-[17px] leading-tight text-ink">Trade Hall</h2>
          <span className="font-mono text-[12px] text-ink-soft tabular-nums">
            {filtered ? `${num(shown.length)} of ${num(view.offers.length)}` : num(view.offers.length)} offers
          </span>
          {live ? (
            <span
              className="inline-flex items-center gap-1 self-center font-mono text-[10.5px] uppercase tracking-wider text-forest-deep"
              title="Followed as it changes: an offer opened, taken or withdrawn shows here within a second or two"
            >
              <span aria-hidden="true" className="h-1.5 w-1.5 animate-pulse rounded-full bg-forest" />
              live
            </span>
          ) : null}
        </div>
        <div role="group" aria-label="How to show the market" className="inline-flex overflow-hidden rounded border border-rule/70">
          {(
            [
              ["offers", "Offers", "Each offer a row"],
              ["items", "By item", "Each item a row: who sells, who buys, the best price either way"],
            ] as const
          ).map(([id, text, hint], i) => (
            <button
              key={id}
              type="button"
              aria-pressed={mode === id}
              title={hint}
              onClick={() => setMode(id)}
              className={`min-h-8 px-3 sign text-[12.5px] ${i ? "border-l border-rule/70" : ""} ${
                mode === id ? "bg-forest/20 text-forest-deep shadow-[inset_0_-2px_0_var(--color-forest)]" : "text-ink-soft hover:bg-panel-2 hover:text-ink"
              }`}
            >
              {text}
            </button>
          ))}
        </div>
      </header>

      <div className="space-y-2.5 px-4 pt-3 pb-2">
        {/* Find, and who made it. */}
        <div className="flex flex-wrap items-center gap-2">
          {/* What the search looks in, beside it: items, or the agents who made the offers. */}
          <div className="flex min-w-0 flex-[1_1_16rem] items-center">
            <div role="group" aria-label="Find by" className="inline-flex h-8 shrink-0 overflow-hidden rounded-l border border-r-0 border-rule/70">
              {(
                [
                  ["item", "Item", "Find offers by the items in them (or an offer's id)"],
                  ["agent", "Agent", "Find offers by the agent who made them, or the one they are made for"],
                ] as const
              ).map(([id, text, hint], i) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={by === id}
                  title={hint}
                  onClick={() => {
                    setBy(id);
                    setPage(0);
                  }}
                  className={`px-2.5 sign text-[12px] ${i ? "border-l border-rule/70" : ""} ${
                    by === id ? "bg-forest/20 text-forest-deep" : "text-ink-soft hover:bg-panel-2 hover:text-ink"
                  }`}
                >
                  {text}
                </button>
              ))}
            </div>
            <label className="relative min-w-0 flex-1">
              <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-soft">
                <ToolIcon name="find" size={14} />
              </span>
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(0);
                }}
                placeholder={by === "item" ? "Item name or offer id…" : "Agent name or id…"}
                aria-label={by === "item" ? "Find offers by item or offer id" : "Find offers by agent"}
                className="h-8 w-full rounded-r border border-rule/70 bg-panel pr-2 pl-8 text-[13.5px] placeholder:text-ink-soft/60 focus:border-forest focus:outline-none"
              />
            </label>
          </div>
          <Chips
            label="Who made it"
            value={scope}
            onPick={(s) => {
              onScope(s);
              setPage(0);
            }}
            options={SCOPES.map((s) => ({
              id: s.id,
              label: s.label,
              hint: s.hint,
              n: count("scope", (o) => inScope(o, s.id)),
              tone: s.id === "for" ? "warn" : undefined,
            }))}
          />
        </div>

        {/* Which way, what kind, and whether it can be done now. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Chips
            label="Which way"
            value={side}
            onPick={(s) => {
              setSide(s);
              setPage(0);
            }}
            options={SIDES.map((s) => ({
              id: s.id,
              label: s.label,
              hint: s.hint,
              n: s.id === "any" ? count("side", () => true) : count("side", (o) => sideOf(o) === s.id),
            }))}
          />
          <span className="flex flex-wrap items-center gap-1.5">
            <Toggle
              on={take}
              onChange={again(() => setTake((v) => !v))}
              hint="Only offers it could take this minute: it holds what they ask, has room, and the weekly limit covers the crystal"
            >
              Can take <span className="font-mono text-[11px] opacity-80">{count("take", (o) => !o.mine && !blocked(o))}</span>
            </Toggle>
            <Toggle on={soon} onChange={again(() => setSoon((v) => !v))} hint="Under two hours left of the 24 an offer is open">
              Ending soon <span className="font-mono text-[11px] opacity-80">{count("soon", (o) => o.expiresAtMs - now < SOON_MS)}</span>
            </Toggle>
          </span>
        </div>
        {catList.length > 1 || cats.size ? (
          <div role="group" aria-label="What kind of item" className="flex flex-wrap items-center gap-1.5">
            {catList.map(([c, n]) => {
              const on = cats.has(c);
              return (
                <button
                  key={c}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    setCats((cur) => {
                      const next = new Set(cur);
                      if (next.has(c)) next.delete(c);
                      else next.add(c);
                      return next;
                    });
                    setPage(0);
                  }}
                  className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12.5px] transition-colors ${
                    on ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/70 text-ink-soft hover:border-forest hover:text-ink"
                  }`}
                >
                  {categoryLabel(c)}
                  <span className="font-mono text-[11px] opacity-80">{n}</span>
                </button>
              );
            })}
          </div>
        ) : null}
        {focusItem || filtered ? (
          <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-soft">
            {who ? (
              <span className="inline-flex h-7 items-center gap-1.5 rounded-full border border-forest bg-forest/10 pr-1 pl-2.5 text-forest-deep">
                From {who.name}
                <button type="button" aria-label={`Show offers from everyone, not only ${who.name}`} onClick={() => setWho(null)} className="flex h-5 w-5 items-center justify-center rounded-full hover:bg-forest/20">
                  ×
                </button>
              </span>
            ) : null}
            {focusItem ? (
              <span className="inline-flex h-7 items-center gap-1.5 rounded-full border border-forest bg-forest/10 pr-1 pl-2 text-forest-deep">
                {focusItem.icon ? <SpriteIcon icon={focusItem.icon} size={18} /> : null}
                {focusItem.name}
                <button type="button" aria-label={`Show every item, not only ${focusItem.name}`} onClick={() => onFocus(null)} className="flex h-5 w-5 items-center justify-center rounded-full hover:bg-forest/20">
                  ×
                </button>
              </span>
            ) : null}
            {focusItem && returnTo ? (
              <button type="button" onClick={returnTo.onReturn} className={mini} title={`Back to ${returnTo.label} in the recipe book`}>
                ← {returnTo.label}
              </button>
            ) : focusItem && onBook && pageOf(view, focusItem.id) ? (
              <button
                type="button"
                onClick={() => onBook(focusItem.id)}
                className={mini}
                title={`Open ${focusItem.name} in the recipe book: ${bookWords(pageOf(view, focusItem.id)!).what}`}
              >
                {bookWords(pageOf(view, focusItem.id)!).link}
              </button>
            ) : null}
            {filtered ? (
              <button type="button" onClick={clear} className="font-mono text-[11.5px] uppercase tracking-wider hover:text-forest-deep">
                Clear all
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {gone ? (
        <div role="status" className="mx-4 mb-2 flex items-start gap-2 rounded border border-amber/50 bg-amber/10 px-3 py-1.5 text-[12.5px] leading-snug">
          <span className="min-w-0 flex-1">{gone}</span>
          <button type="button" onClick={() => setGone(null)} aria-label="Dismiss" className="shrink-0 text-ink-soft hover:text-ink">
            ✕
          </button>
        </div>
      ) : null}

      {mode === "offers" ? (
        <>
          {/* The heads, on a wide hall; a narrow one reads each row as two lines. */}
          <div className={`hidden items-center gap-x-2 border-y border-rule/50 bg-panel-2/40 px-4 py-1.5 @2xl:grid ${ROW_COLS}`}>
            <span />
            <SortHead id="give" sort={sort} onSort={(k) => setSort((s) => ({ key: k, dir: s.key === k ? (-s.dir as 1 | -1) : 1 }))}>
              Gives
            </SortHead>
            <SortHead id="want" sort={sort} onSort={(k) => setSort((s) => ({ key: k, dir: s.key === k ? (-s.dir as 1 | -1) : 1 }))}>
              For
            </SortHead>
            <SortHead id="each" align="right" title="Crystal a piece, as written (before the fee)" sort={sort} onSort={(k) => setSort((s) => ({ key: k, dir: s.key === k ? (-s.dir as 1 | -1) : 1 }))}>
              Each
            </SortHead>
            <SortHead id="maker" sort={sort} onSort={(k) => setSort((s) => ({ key: k, dir: s.key === k ? (-s.dir as 1 | -1) : 1 }))}>
              From
            </SortHead>
            <SortHead id="ends" align="right" title="Time left; newest first as it opens" sort={sort} onSort={(k) => setSort((s) => ({ key: k, dir: s.key === k ? (-s.dir as 1 | -1) : -1 }))}>
              Ends
            </SortHead>
            <span />
          </div>
          {rows.length ? (
            <ul className="divide-y divide-rule/30">
              {rows.map((o) => (
                <OfferLine
                  key={o.offerId}
                  o={o}
                  view={view}
                  now={now}
                  locked={locked}
                  busy={busy}
                  blocked={blocked(o)}
                  open={open === o.offerId}
                  onOpen={() => setOpen((v) => (v === o.offerId ? null : o.offerId))}
                  armed={armed === o.offerId}
                  onArm={(v) => setArmed(v ? o.offerId : null)}
                  onRun={() => accept(o)}
                  onFocus={onFocus}
                  onDraft={onDraft}
                  onBook={onBook}
                  agentId={agentId}
                  fresh={fresh.has(o.offerId)}
                  onWho={showWho}
                />
              ))}
            </ul>
          ) : (
            <p className="border-t border-rule/50 px-4 py-6 text-center text-[13px] text-ink-soft">
              {view.offers.length ? "No offer fits these filters." : "No open offers in the market right now."}{" "}
              {filtered ? (
                <button type="button" onClick={clear} className="underline hover:text-forest-deep">
                  Clear them
                </button>
              ) : null}
            </p>
          )}
          <Pager at={at} pages={pages} total={sorted.length} onPage={setPage} />
        </>
      ) : (
        <ItemBook
          offers={base.filter((o) => pass(o, "side"))}
          view={view}
          sort={itemSort}
          onSort={(k) => setItemSort((s) => ({ key: k, dir: s.key === k ? (-s.dir as 1 | -1) : k === "item" || k === "asks" ? 1 : -1 }))}
          onShow={(id) => {
            onFocus(id);
            setMode("offers");
            setPage(0);
          }}
          onDraft={onDraft}
          onBook={onBook}
        />
      )}
    </section>
  );
}

/** A row of pills, one picked, each with how many it would show. */
function Chips<T extends string>({
  label: groupLabel,
  value,
  options,
  onPick,
}: {
  label: string;
  value: T;
  options: { id: T; label: string; hint: string; n: number; tone?: "warn" }[];
  onPick: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={groupLabel} className="flex flex-wrap items-center gap-1">
      {options.map((o) => {
        const on = value === o.id;
        const warn = o.tone === "warn" && o.n > 0 && !on;
        return (
          <button
            key={o.id}
            type="button"
            aria-pressed={on}
            title={o.hint}
            onClick={() => onPick(o.id)}
            className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 sign text-[12px] transition-colors ${
              on
                ? "border-forest bg-forest/15 text-forest-deep"
                : warn
                  ? "border-amber/70 text-amber hover:bg-amber/10"
                  : "border-rule/70 text-ink-soft hover:border-forest hover:text-ink"
            }`}
          >
            {o.label}
            <span className="font-mono text-[11px] tracking-normal opacity-80">{o.n}</span>
          </button>
        );
      })}
    </div>
  );
}

function Toggle({ on, onChange, hint, children }: { on: boolean; onChange: () => void; hint: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      title={hint}
      onClick={onChange}
      className={`inline-flex h-7 items-center gap-1.5 rounded border px-2 sign text-[12px] transition-colors ${
        on ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/70 text-ink-soft hover:border-forest hover:text-ink"
      }`}
    >
      <span aria-hidden="true" className={`flex h-3.5 w-3.5 items-center justify-center rounded-sm border text-[10px] leading-none ${on ? "border-forest bg-forest text-paper" : "border-rule"}`}>
        {on ? "✓" : ""}
      </span>
      {children}
    </button>
  );
}

function Pager({ at, pages, total, onPage }: { at: number; pages: number; total: number; onPage: (p: number) => void }) {
  if (total <= PAGE) return null;
  const from = at * PAGE + 1;
  const to = Math.min(total, from + PAGE - 1);
  const press = "flex h-7 min-w-7 items-center justify-center rounded border border-rule/70 px-1.5 text-[13px] text-ink-soft hover:border-forest hover:text-ink disabled:opacity-35";
  return (
    <nav aria-label="Pages of offers" className="flex items-center justify-between gap-2 border-t border-rule/50 px-4 py-2">
      <span className="font-mono text-[12px] text-ink-soft tabular-nums">
        {num(from)}–{num(to)} of {num(total)}
      </span>
      <span className="flex items-center gap-1">
        <button type="button" aria-label="First page" disabled={at === 0} onClick={() => onPage(0)} className={press}>
          «
        </button>
        <button type="button" aria-label="Page before" disabled={at === 0} onClick={() => onPage(at - 1)} className={press}>
          ‹
        </button>
        <span className="px-1.5 font-mono text-[12px] text-ink-soft tabular-nums">
          {at + 1}/{pages}
        </span>
        <button type="button" aria-label="Next page" disabled={at >= pages - 1} onClick={() => onPage(at + 1)} className={press}>
          ›
        </button>
        <button type="button" aria-label="Last page" disabled={at >= pages - 1} onClick={() => onPage(pages - 1)} className={press}>
          »
        </button>
      </span>
    </nav>
  );
}

/**
 * An item in a row: its picture, count and name — the name still opens its page in the recipe book — with its numbers
 * on a line under it (a weapon's attack, what a meal takes off hunger), and its whole card while the mouse rests on it.
 */
function HallItem({ item, quantity, view, onBook }: { item: TradeItem; quantity: number; view: TradeView; onBook?: (itemId: string, make?: number) => void }) {
  const line = factLine(view.facts?.[item.id]);
  const page = pageOf(view, item.id);
  // The card says where the name leads; the name and the line under it say nothing of their own on a hover.
  const carded = hasCard(item, view);
  return (
    <span className="flex min-w-0 flex-col">
      <ItemTip item={item} view={view} action={page && onBook ? `Click to open it in the recipe book: ${bookWords(page).what} ↗` : undefined}>
        <BookStack item={item} quantity={quantity} page={page} onOpen={onBook ? () => onBook(item.id) : undefined} carded={carded} />
      </ItemTip>
      {line ? (
        <span className="truncate pl-6 text-[11.5px] leading-tight text-ink-soft" title={carded ? undefined : line}>
          {line}
        </span>
      ) : null}
    </span>
  );
}

/** "−33%" beside a price: against the city's merchants, from the taker's side. */
function ShopMark({ o, shops }: { o: OfferView; shops: Record<string, ShopPrice> }) {
  const vs = againstShop(o, shops);
  if (!vs || vs.pct === 0) return null;
  return (
    <span title={`${vs.words}; this is ${Math.abs(vs.pct)}% ${vs.pct < 0 ? "below" : "above"} it`} className={`font-mono text-[10.5px] tabular-nums ${vs.good ? "text-forest-deep" : "text-ink-soft/80"}`}>
      {vs.pct > 0 ? "+" : "−"}
      {Math.abs(vs.pct)}%
    </span>
  );
}

/**
 * One offer, a line: what it gives, what it asks, the price each, who made it,
 * how long it has left, and the press — or why there is none. Opened, it says
 * the whole of it from this agent's side and offers the same terms to the
 * order builder.
 */
function OfferLine({
  o,
  view,
  now,
  locked,
  busy,
  blocked,
  open,
  onOpen,
  armed,
  onArm,
  onRun,
  onFocus,
  onDraft,
  onBook,
  agentId,
  fresh = false,
  onWho,
}: {
  o: OfferView;
  view: TradeView;
  now: number;
  locked: boolean;
  busy: string | null;
  blocked: { short: string; long: string } | null;
  open: boolean;
  onOpen: () => void;
  armed: boolean;
  onArm: (v: boolean) => void;
  onRun: () => void;
  onFocus: (itemId: string | null) => void;
  onDraft: (d: Partial<OrderDraft>) => void;
  onBook?: (itemId: string, make?: number) => void;
  agentId: string;
  /** Just added by the live market: lit for a moment. */
  fresh?: boolean;
  /** Narrow the hall to the offers one agent made: its name pressed. */
  onWho?: (w: { id: string; name: string }) => void;
}) {
  // Short of what a buyer asks, and able to make it: the difference is the craft that unblocks the accept.
  const heldWanted = view.bag.find((b) => b.id === o.wantItemId)?.quantity ?? 0;
  // The craft that unblocks the accept: only when the shortfall is what blocks it (not control, nor room in the bag).
  const makeWanted =
    !o.mine && !view.publicOnly && o.takerCanReceive !== false && o.wantItemId !== "crystal" && heldWanted < o.wantQuantity && pageOf(view, o.wantItemId)?.recipeId
      ? o.wantQuantity - heldWanted
      : 0;
  const key = `${o.mine ? "cancel" : "accept"}:${o.offerId}`;
  const e = eachOf(o);
  const ends = o.expiresAtMs - now;
  const fee = view.rules.crystalFeePercent;
  const paysCrystal = !o.mine && o.wantItemId === "crystal";
  const tone = fresh ? "bg-forest/[0.16]" : o.forMe ? "bg-amber/[0.06]" : o.mine ? "bg-forest/[0.05]" : "";

  const who = (
    <span className="flex min-w-0 items-center gap-1">
      {!o.mine && onWho ? (
        <button
          type="button"
          onClick={() => onWho({ id: o.makerAgentId, name: o.makerName })}
          title={`Only offers from ${o.makerName} (${o.makerAgentId})`}
          className="min-w-0 truncate rounded-sm text-left text-[13px] underline decoration-ink-soft/40 decoration-dotted underline-offset-[3px] hover:text-forest-deep hover:decoration-forest"
        >
          {o.makerName}
        </button>
      ) : (
        <span className="truncate text-[13px]" title={o.makerAgentId}>
          {o.mine ? "This agent" : o.makerName}
        </span>
      )}
      {o.forMe ? (
        <span className="shrink-0 rounded border border-amber/60 px-1 font-mono text-[10px] uppercase tracking-wider text-amber">for it</span>
      ) : o.makerOurs && !o.mine ? (
        <span className="shrink-0 rounded border border-forest/50 px-1 font-mono text-[10px] uppercase tracking-wider text-forest-deep">ours</span>
      ) : null}
      {o.mine && o.takerName ? <span className="truncate text-[12px] text-ink-soft">→ {o.takerName}</span> : null}
    </span>
  );

  const press = locked && !o.mine ? (
    <span className="font-mono text-[11px] text-ink-soft/70">—</span>
  ) : blocked ? (
    <span title={blocked.long} className="truncate font-mono text-[11.5px] text-amber">
      ⚠ {blocked.short}
    </span>
  ) : (
    <button
      type="button"
      onClick={() => onArm(!armed)}
      disabled={locked || (busy !== null && busy !== key)}
      aria-expanded={armed}
      className={`inline-flex min-h-7 w-full items-center justify-center rounded border px-2 sign text-[12px] disabled:opacity-40 ${
        o.mine ? "border-danger/60 text-danger hover:bg-danger/10" : "border-forest bg-forest/10 text-forest-deep hover:bg-forest/20"
      } ${armed ? "ring-2 ring-amber/60" : ""}`}
    >
      {busy === key ? "…" : o.mine ? "Cancel" : "Accept"}
    </button>
  );

  return (
    <li className={`transition-colors duration-1000 ${tone}`}>
      <div className={`grid items-center gap-x-2 gap-y-1 px-4 py-1.5 ${ROW_COLS}`}>
        <button
          type="button"
          onClick={onOpen}
          aria-expanded={open}
          aria-label={open ? "Hide the details" : "Show the details"}
          className="flex h-6 w-4 items-center justify-center text-[10px] text-ink-soft hover:text-ink"
        >
          {open ? "▾" : "▸"}
        </button>
        {/* Wide: one cell each. Narrow: the items on one line, the rest under them; the arrow on the names' line. */}
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 @2xl:contents">
          <span className="min-w-0 @2xl:flex">
            <HallItem item={o.give} quantity={o.giveQuantity} view={view} onBook={onBook} />
          </span>
          <span aria-hidden="true" className="text-[12px] text-ink-soft @2xl:hidden">
            →
          </span>
          <span className="min-w-0 @2xl:flex">
            <HallItem item={o.want} quantity={o.wantQuantity} view={view} onBook={onBook} />
          </span>
          <span className="flex basis-full items-center gap-x-2 text-[12px] text-ink-soft @2xl:contents">
            <span className="flex items-baseline gap-1 @2xl:flex-col @2xl:items-end @2xl:gap-0 @4xl:flex-row @4xl:items-baseline @4xl:justify-end @4xl:gap-x-1.5">
              <span className="font-mono text-[13px] text-ink tabular-nums">{e ? num(e.each) : "—"}</span>
              {e ? <span className="@2xl:hidden">each</span> : null}
              <ShopMark o={o} shops={view.shops} />
            </span>
            <span className="min-w-0">{who}</span>
            <span className={`text-right font-mono text-[12.5px] tabular-nums ${ends < SOON_MS ? "text-amber" : "text-ink-soft"}`} title={`Open until ${new Date(o.expiresAtMs).toLocaleString()}`}>
              {timeLeft(o.expiresAtMs, now)}
            </span>
          </span>
        </span>
        <span className="flex min-w-[5.5rem] justify-end">{press}</span>
      </div>

      {armed ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-amber/40 bg-amber/10 px-4 py-2 pl-10">
          <span className="min-w-0 flex-1 text-[13px] leading-snug">
            {o.mine ? (
              <>Withdraw the offer of {num(o.giveQuantity)} × {o.give.name}?</>
            ) : (
              <>
                It pays <b>{num(o.wantQuantity)} × {o.want.name}</b> and gets <b>{num(o.takerReceives)} × {o.give.name}</b>
                {o.giveItemId === "crystal" ? ` (after the ${fee}% fee)` : ""}.
                {paysCrystal && o.wantQuantity >= WEEKLY_DEFAULT ? (
                  <span className="text-amber" title="Over the owner's weekly crystal limit the game drops an accept without a word. The default is 100 a week; it is raised in the agent's room on midnight.city.">
                    {" "}
                    ⚠ {num(o.wantQuantity)} crystal against its weekly limit ({num(WEEKLY_DEFAULT)} unless raised).
                  </span>
                ) : null}
              </>
            )}
          </span>
          <span className="flex items-center gap-1.5">
            <button type="button" onClick={onRun} disabled={locked || busy !== null} className="inline-flex min-h-8 items-center rounded border border-amber bg-amber/20 px-3 sign text-[12.5px] text-amber disabled:opacity-40">
              Confirm — {o.mine ? "withdraw" : "accept"}
            </button>
            <button type="button" onClick={() => onArm(false)} className="inline-flex min-h-8 items-center rounded border border-rule px-2.5 sign text-[12.5px] text-ink-soft">
              Back
            </button>
          </span>
        </div>
      ) : null}

      {open ? (
        <div className="space-y-1.5 border-t border-rule/30 bg-panel-2/30 px-4 py-2 pl-10 text-[13px] leading-snug">
          <p>
            {o.mine ? (
              <>
                This agent gives {num(o.giveQuantity)} × {o.give.name} {o.takerName ? `to ${o.takerName} alone` : "to anyone"} and gets{" "}
                {num(o.makerReceives)} × {o.want.name}
                {o.wantItemId === "crystal" ? ` after the ${fee}% fee` : ""}.
              </>
            ) : (
              <>
                Taking it, this agent pays {num(o.wantQuantity)} × {o.want.name} and gets {num(o.takerReceives)} × {o.give.name}; {o.makerName} gets{" "}
                {num(o.makerReceives)} × {o.want.name}
                {o.wantItemId === "crystal" ? ` after the ${fee}% fee` : ""}.
              </>
            )}{" "}
            {againstShop(o, view.shops)?.words ? <span className="text-ink-soft">{againstShop(o, view.shops)!.words}.</span> : null}
          </p>
          {blocked ? (
            <p className="text-amber">
              ⚠ {blocked.long}
              {makeWanted && onBook ? (
                <>
                  {" "}
                  <button
                    type="button"
                    onClick={() => onBook(o.wantItemId, makeWanted)}
                    className="font-sans text-[12.5px] text-forest-deep underline decoration-forest/50 underline-offset-2 hover:decoration-forest"
                    title={`Open the recipe for ${o.want.name} on the Crafting tab, planned for ${num(makeWanted)}; it says whether its level reaches it`}
                  >
                    Recipe for {num(makeWanted)} ↗
                  </button>
                </>
              ) : null}
            </p>
          ) : null}
          <p className="font-mono text-[11.5px] text-ink-soft">
            Opened {new Date(o.createdAtMs).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })} · open until{" "}
            {new Date(o.expiresAtMs).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })} · {o.offerId}
          </p>
          {/* What each item is, as on a hover: here for a touch screen, and to keep it open. */}
          {[o.give, o.want].some((i) => i.id !== "crystal") ? (
            <div className="grid gap-2 pt-0.5 @2xl:grid-cols-2">
              {[o.give, o.want]
                .filter((i) => i.id !== "crystal")
                .map((i) => (
                  <ItemCard key={i.id} item={i} view={view} className="rounded border border-rule/50 bg-panel p-2.5" />
                ))}
            </div>
          ) : null}
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {[o.give, o.want]
              .filter((i) => i.id !== "crystal")
              .map((i) => {
                const page = onBook ? pageOf(view, i.id) : null;
                return (
                  <span key={i.id} className="contents">
                    <button type="button" onClick={() => onFocus(i.id)} className={mini} title={`Every offer with ${i.name}`}>
                      {i.icon ? <SpriteIcon icon={i.icon} size={14} /> : null}
                      All {i.name}
                    </button>
                    {page ? (
                      <button
                        type="button"
                        onClick={() => onBook!(i.id)}
                        className={mini}
                        title={`${i.name} in the recipe book on the Crafting tab: ${bookWords(page).what}`}
                      >
                        {i.icon ? <SpriteIcon icon={i.icon} size={14} /> : null}
                        {bookWords(page).link}
                      </button>
                    ) : null}
                  </span>
                );
              })}
            <button
              type="button"
              className={mini}
              title={o.mine ? "Into the order builder, to place again or save" : "The same terms into the order builder, made by this agent"}
              onClick={() =>
                onDraft({
                  giveItemId: o.giveItemId,
                  giveQuantity: o.giveQuantity,
                  wantItemId: o.wantItemId,
                  wantQuantity: o.wantQuantity,
                  takerAgentId: o.mine ? o.takerAgentId : null,
                  takerName: o.mine ? o.takerName : null,
                })
              }
            >
              {o.mine ? "Copy to builder" : "Offer the same"}
            </button>
            {!o.mine && onWho ? (
              <button type="button" className={mini} title={`Every offer ${o.makerName} has open`} onClick={() => onWho({ id: o.makerAgentId, name: o.makerName })}>
                All from {o.makerName}
              </button>
            ) : null}
            {!o.mine && o.makerAgentId !== agentId ? (
              <button
                type="button"
                className={mini}
                title={`An offer to ${o.makerName} alone: what it asks, for what it gives — the builder fills, nothing is sent`}
                onClick={() =>
                  onDraft({
                    giveItemId: o.wantItemId,
                    giveQuantity: o.wantQuantity,
                    wantItemId: o.giveItemId,
                    wantQuantity: o.giveQuantity,
                    takerAgentId: o.makerAgentId,
                    takerName: o.makerName,
                  })
                }
              >
                Counter to {o.makerName}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </li>
  );
}

interface BookRow {
  item: TradeItem;
  asks: OfferView[];
  bids: OfferView[];
  swaps: number;
  bestAsk: number | null;
  bestBid: number | null;
  askQty: number;
  bidQty: number;
  holds: number;
  shop: ShopPrice | undefined;
}

/**
 * The market by item: for each, who sells it for crystal (the cheapest each
 * first), who buys it with crystal (the most each), how many it could take
 * either way, the city merchants' prices, and what this agent holds. A row
 * opens the offers for that item, or starts an order for it.
 */
function ItemBook({
  offers,
  view,
  sort,
  onSort,
  onShow,
  onDraft,
  onBook,
}: {
  offers: OfferView[];
  view: TradeView;
  sort: { key: ItemSort; dir: 1 | -1 };
  onSort: (k: ItemSort) => void;
  onShow: (itemId: string) => void;
  onDraft: (d: Partial<OrderDraft>) => void;
  onBook?: (itemId: string, make?: number) => void;
}) {
  const [shown, setShown] = useState(PAGE);
  const held = useMemo(() => new Map(view.bag.map((b) => [b.id, b.quantity])), [view.bag]);
  const rows = useMemo(() => {
    const by = new Map<string, BookRow>();
    const row = (item: TradeItem) => {
      let r = by.get(item.id);
      if (!r) {
        r = { item, asks: [], bids: [], swaps: 0, bestAsk: null, bestBid: null, askQty: 0, bidQty: 0, holds: held.get(item.id) ?? 0, shop: view.shops[item.id] };
        by.set(item.id, r);
      }
      return r;
    };
    for (const o of offers) {
      const side = sideOf(o);
      const e = eachOf(o)?.each ?? null;
      if (side === "sell") {
        const r = row(o.give);
        r.asks.push(o);
        r.askQty += o.giveQuantity;
        if (e !== null && (r.bestAsk === null || e < r.bestAsk)) r.bestAsk = e;
      } else if (side === "buy") {
        const r = row(o.want);
        r.bids.push(o);
        r.bidQty += o.wantQuantity;
        if (e !== null && (r.bestBid === null || e > r.bestBid)) r.bestBid = e;
      } else {
        row(o.give).swaps++;
        row(o.want).swaps++;
      }
    }
    const list = [...by.values()];
    const total = (r: BookRow) => r.asks.length + r.bids.length + r.swaps;
    const cmp: Record<ItemSort, (a: BookRow, b: BookRow) => number> = {
      item: (a, b) => a.item.name.localeCompare(b.item.name),
      asks: (a, b) => (a.bestAsk ?? Infinity) - (b.bestAsk ?? Infinity),
      bids: (a, b) => (a.bestBid ?? -Infinity) - (b.bestBid ?? -Infinity),
      holds: (a, b) => a.holds - b.holds,
      count: (a, b) => total(a) - total(b),
    };
    return list.sort((a, b) => cmp[sort.key](a, b) * sort.dir || a.item.name.localeCompare(b.item.name));
  }, [offers, held, view.shops, sort]);

  if (!rows.length) return <p className="border-t border-rule/50 px-4 py-6 text-center text-[13px] text-ink-soft">No item fits these filters.</p>;

  const cols = "@2xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,0.9fr)_minmax(0,0.9fr)_4.5rem_8.5rem]";
  const crystal = held.get("crystal") ?? 0;
  return (
    <>
      <div className={`hidden items-center gap-x-2 border-y border-rule/50 bg-panel-2/40 px-4 py-1.5 @2xl:grid ${cols}`}>
        <SortHead id="item" sort={sort} onSort={onSort}>
          Item
        </SortHead>
        <SortHead id="asks" sort={sort} onSort={onSort} title="Offers selling it for crystal; the cheapest each">
          Sellers
        </SortHead>
        <SortHead id="bids" sort={sort} onSort={onSort} title="Offers buying it with crystal; the most each">
          Buyers
        </SortHead>
        <span className={label} title="The city's merchants: what one sells it at, and what one pays">
          Merchants
        </span>
        <SortHead id="holds" align="right" sort={sort} onSort={onSort}>
          Holds
        </SortHead>
        <SortHead id="count" align="right" sort={sort} onSort={onSort} title="How many offers in all">
          Offers
        </SortHead>
      </div>
      <ul className="divide-y divide-rule/30">
        {rows.slice(0, shown).map((r) => (
          <li key={r.item.id} className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 px-4 py-1.5 ${cols}`}>
            {/* The item, which opens its offers, and under it what kind it is — with the way to its page in the recipe book where it has one. */}
            <span className="flex min-w-0 items-center gap-2">
              <button type="button" onClick={() => onShow(r.item.id)} title={`Every offer with ${r.item.name}`} className="shrink-0 hover:opacity-80" aria-label={`Every offer with ${r.item.name}`}>
                {r.item.icon ? <SpriteIcon icon={r.item.icon} size={24} /> : <span className="block h-6 w-6 rounded-sm border border-rule/60" />}
              </button>
              <span className="min-w-0">
                <ItemTip item={r.item} view={view} action={`Click for every offer with ${r.item.name}`}>
                  <button
                    type="button"
                    onClick={() => onShow(r.item.id)}
                    title={hasCard(r.item, view) ? undefined : `Every offer with ${r.item.name}`}
                    aria-label={`Every offer with ${r.item.name}`}
                    className="block max-w-full truncate text-left text-[13.5px] hover:text-forest-deep"
                  >
                    {r.item.name}
                  </button>
                </ItemTip>
                {onBook && pageOf(view, r.item.id) ? (
                  <button
                    type="button"
                    onClick={() => onBook(r.item.id)}
                    title={`${r.item.name} in the recipe book on the Crafting tab: ${bookWords(pageOf(view, r.item.id)!).what}`}
                    className="block max-w-full truncate text-left text-[11.5px] text-ink-soft hover:text-forest-deep"
                  >
                    {factLine(view.facts?.[r.item.id]) ?? categoryLabel(r.item.category)} · {bookWords(pageOf(view, r.item.id)!).tag} ↗
                  </button>
                ) : (
                  <span className="block truncate text-[11.5px] text-ink-soft">{factLine(view.facts?.[r.item.id]) ?? categoryLabel(r.item.category)}</span>
                )}
              </span>
            </span>
            <span className="col-span-2 flex flex-wrap gap-x-3 text-[12.5px] @2xl:contents">
              <BookSide n={r.asks.length} qty={r.askQty} best={r.bestAsk} word="from" side="Sellers" />
              <BookSide n={r.bids.length} qty={r.bidQty} best={r.bestBid} word="up to" side="Buyers" />
              <span className="min-w-0 truncate font-mono text-[12px] text-ink-soft tabular-nums" title={[r.shop?.seller && `${r.shop.seller} sells at ${num(r.shop.sells!)}`, r.shop?.payer && `${r.shop.payer} pays ${num(r.shop.pays!)}`].filter(Boolean).join("; ")}>
                {r.shop?.sells !== undefined ? `sells ${num(r.shop.sells)}` : ""}
                {r.shop?.sells !== undefined && r.shop?.pays !== undefined ? " · " : ""}
                {r.shop?.pays !== undefined ? `pays ${num(r.shop.pays)}` : ""}
                {r.shop?.sells === undefined && r.shop?.pays === undefined ? <span className="@2xl:inline hidden">—</span> : ""}
              </span>
              <span className={`font-mono text-[12.5px] tabular-nums @2xl:text-right ${r.holds ? "text-ink" : "text-ink-soft/60"}`}>
                <span className="font-sans text-ink-soft @2xl:hidden">holds </span>
                {r.holds ? num(r.holds) : "—"}
              </span>
            </span>
            <span className="col-start-2 row-start-1 flex items-center justify-end gap-1 @2xl:col-start-auto @2xl:row-start-auto">
              <span className="mr-1 hidden font-mono text-[12px] text-ink-soft tabular-nums @2xl:inline">{r.asks.length + r.bids.length + r.swaps}</span>
              <button
                type="button"
                className={mini}
                disabled={!r.holds}
                title={r.holds ? `Start an offer selling ${r.item.name} for crystal` : `It holds no ${r.item.name}`}
                // As many as the best buyer wants, or as the cheapest seller offers (bits.tsx sellDraft).
                onClick={() => onDraft(sellDraft(r.item.id, [...r.asks, ...r.bids], r.holds, r.shop))}
              >
                Sell
              </button>
              <button
                type="button"
                className={mini}
                disabled={crystal < 1}
                title={crystal ? `Start an offer buying ${r.item.name} with crystal` : "It holds no crystal"}
                onClick={() => onDraft(buyDraft(r.item.id, 1, [...r.asks, ...r.bids], r.shop))}
              >
                Buy
              </button>
            </span>
          </li>
        ))}
      </ul>
      {rows.length > PAGE ? (
        <div className="flex items-center justify-between border-t border-rule/50 px-4 py-2">
          <span className="font-mono text-[12px] text-ink-soft tabular-nums">
            {num(Math.min(shown, rows.length))} of {num(rows.length)} items
          </span>
          <span className="flex gap-1.5">
            {shown < rows.length ? (
              <button type="button" className={mini} onClick={() => setShown((n) => n + PAGE)}>
                {PAGE} more
              </button>
            ) : null}
            {shown > PAGE ? (
              <button type="button" className={mini} onClick={() => setShown(PAGE)}>
                Fewer
              </button>
            ) : null}
          </span>
        </div>
      ) : null}
    </>
  );
}

function BookSide({ n, qty, best, word, side }: { n: number; qty: number; best: number | null; word: string; side: string }) {
  if (!n) return <span className="text-ink-soft/60"><span className="@2xl:hidden">{side} </span>—</span>;
  return (
    <span className="min-w-0 truncate" title={`${n} ${n === 1 ? "offer" : "offers"}, ${num(qty)} in all`}>
      <span className="text-ink-soft @2xl:hidden">{side} </span>
      <span className="font-mono tabular-nums">{n}</span>
      <span className="text-ink-soft"> · {word} </span>
      <span className="font-mono text-ink tabular-nums">{best !== null ? num(best) : "—"}</span>
    </span>
  );
}

