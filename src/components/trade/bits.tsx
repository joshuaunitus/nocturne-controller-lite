"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { BookPage, OfferView, ShopPrice, TradeItem, TradeView } from "@/lib/mcity/agent-trades";
import type { ItemIcon } from "@/lib/mcity/item-icons";
import { SpriteIcon } from "../primitives";

/**
 * The pieces the Trade tab is built from: numbers said the same way
 * everywhere, an offer's price each, how long it has left, and the two-press
 * buttons every exchange goes through.
 */

/** "4", "0.75", "1,291": whole where it can be, two places where it cannot. */
export const num = (n: number) => (Number.isInteger(n) ? n.toLocaleString() : (+n.toFixed(2)).toLocaleString());

/** The game's crystal, from its currency sheet. */
export const CRYSTAL: ItemIcon = { sheet: "currency-0", col: 1, row: 0 };

/** The most of anything one side of an offer may hold (docs: whole numbers from 1 to 2,147,483,647). */
export const MOST = 2_147_483_647;

/** The weekly crystal limit an owner has until they raise it (the game's docs, economy and needs). */
export const WEEKLY_DEFAULT = 100;

/** What the side receiving crystal gets, by the skill: 3% off, rounded down. */
export const afterFee = (itemId: string, quantity: number, feePercent: number) =>
  itemId === "crystal" ? Math.floor((quantity * (100 - feePercent)) / 100) : quantity;

/** The game's item categories, in a word or two. */
const CATEGORY_LABEL: Record<string, string> = {
  currency: "Currency",
  raw_resource: "Raw",
  processed_material: "Materials",
  medicine: "Medicine",
  utility_equipment: "Utility",
  weapon: "Weapons",
  clothing: "Clothing",
  tool: "Tools",
  armor: "Armor",
  trade_good: "Trade goods",
  quest_item: "Quest items",
  ammunition: "Ammo",
  drink: "Drinks",
  food: "Food",
  machine: "Machines",
};
export const categoryLabel = (c: string) =>
  CATEGORY_LABEL[c] ?? (c ? c.replace(/_/g, " ").replace(/^\w/, (m) => m.toUpperCase()) : "Other");

/** Which way an offer goes in crystal: it sells an item for crystal, buys one with crystal, or swaps two items. */
export type Side = "sell" | "buy" | "swap";
type Sides = Pick<OfferView, "giveItemId" | "giveQuantity" | "wantItemId" | "wantQuantity">;

export const sideOf = (o: Sides): Side => (o.wantItemId === "crystal" ? "sell" : o.giveItemId === "crystal" ? "buy" : "swap");

/** Crystal a piece, as the offer is written (before the fee), and the item it prices; null for a swap. */
export function eachOf(o: Sides): { each: number; itemId: string } | null {
  const side = sideOf(o);
  if (side === "sell") return o.giveQuantity > 0 ? { each: o.wantQuantity / o.giveQuantity, itemId: o.giveItemId } : null;
  if (side === "buy") return o.wantQuantity > 0 ? { each: o.giveQuantity / o.wantQuantity, itemId: o.wantItemId } : null;
  return null;
}

/**
 * An offer's price against the city's merchants, from the side of whoever
 * would take it: buying cheaper than a merchant sells, or selling dearer than
 * one pays, is good. Null when no merchant trades the item that way.
 */
export function againstShop(o: Sides, shops: Record<string, ShopPrice>): { pct: number; good: boolean; words: string } | null {
  const e = eachOf(o);
  if (!e) return null;
  const shop = shops[e.itemId];
  if (sideOf(o) === "sell" && shop?.sells) {
    const pct = Math.round(((e.each - shop.sells) / shop.sells) * 100);
    return { pct, good: pct < 0, words: `${shop.seller ?? "A merchant"} sells it at ${num(shop.sells)} each` };
  }
  if (sideOf(o) === "buy" && shop?.pays) {
    const pct = Math.round(((e.each - shop.pays) / shop.pays) * 100);
    return { pct, good: pct > 0, words: `${shop.payer ?? "A merchant"} pays ${num(shop.pays)} each` };
  }
  return null;
}

/** "23h", "4h 10m", "45m", "ended". */
export function timeLeft(untilMs: number, now: number): string {
  const ms = untilMs - now;
  if (ms <= 0) return "ended";
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `${Math.max(1, m)}m`;
  const h = Math.floor(m / 60);
  return h < 6 && m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

/** "12s ago", "3m ago". */
export function ago(atMs: number, now: number): string {
  const s = Math.max(0, Math.round((now - atMs) / 1000));
  return s < 60 ? `${s}s ago` : `${Math.round(s / 60)}m ago`;
}

/** The time now, a fresh reading every so often: enough for "ends in" and "read ago". */
export function useNow(everyMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

/** An item and how many: its picture, the count, and the name, cut short when the room runs out. */
export function Stack({
  item,
  quantity,
  size = 20,
  bare = false,
  carded = false,
}: {
  item: Pick<TradeItem, "name" | "icon">;
  quantity: number;
  size?: number;
  /** The count and picture only; the name on hover. */
  bare?: boolean;
  /** An item card shows on a hover (ItemTip): no hover words of its own, so there is one pop-up, not two. */
  carded?: boolean;
}) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1" title={carded ? undefined : `${num(quantity)} × ${item.name}`}>
      {item.icon ? <SpriteIcon icon={item.icon} size={size} /> : <span className="h-4 w-4 shrink-0 rounded-sm border border-rule/60" />}
      <span className="shrink-0 font-mono text-[13.5px] tabular-nums">{num(quantity)}</span>
      {bare ? null : <span className="min-w-0 truncate text-[13.5px]">{item.name}</span>}
    </span>
  );
}

/**
 * An item and how many, as Stack, with the name a press that opens the item's page in the recipe book: the recipe
 * that makes it, where it is gathered, or the quest that gives it (since 2026-12-14 the hall's items link to
 * the book). Dotted under, with the ↗ the app's other ways into the book carry on a hover. Plain, as Stack, for an
 * item the book has no page for: crystal, cosmetics.
 */
export function BookStack({
  item,
  quantity,
  page,
  onOpen,
  size = 20,
  carded = false,
}: {
  item: Pick<TradeItem, "name" | "icon">;
  quantity: number;
  page: BookPage | null;
  onOpen?: () => void;
  size?: number;
  /** An item card shows on a hover and says where the press leads: no hover words of its own. */
  carded?: boolean;
}) {
  if (!page || !onOpen) return <Stack item={item} quantity={quantity} size={size} carded={carded} />;
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      {item.icon ? <SpriteIcon icon={item.icon} size={size} /> : <span className="h-4 w-4 shrink-0 rounded-sm border border-rule/60" />}
      <span className="shrink-0 font-mono text-[13.5px] tabular-nums">{num(quantity)}</span>
      <button
        type="button"
        onClick={onOpen}
        title={carded ? undefined : `${num(quantity)} × ${item.name} — open it in the recipe book: ${bookWords(page).what}`}
        aria-label={`${num(quantity)} × ${item.name} — open it in the recipe book: ${bookWords(page).what}`}
        className="group/book inline-flex min-w-0 items-baseline gap-0.5 rounded-sm text-left text-[13.5px] transition-colors hover:text-forest-deep focus-visible:text-forest-deep focus-visible:outline-none"
      >
        <span className="min-w-0 truncate underline decoration-ink-soft/40 decoration-dotted underline-offset-[3px] group-hover/book:decoration-forest group-hover/book:decoration-solid group-focus-visible/book:decoration-forest group-focus-visible/book:decoration-solid">
          {item.name}
        </span>
        <span aria-hidden="true" className="shrink-0 text-[10.5px] opacity-0 transition-opacity group-hover/book:opacity-100 group-focus-visible/book:opacity-100">
          ↗
        </span>
      </button>
    </span>
  );
}

/**
 * An order's terms in one line, read at a glance: so many of one item → so many of another, each count set apart in
 * the accent and each item's picture beside its name (since 2026-12-14 saved orders have no typed
 * names and are labelled by what they are). The names give way first when the room runs out.
 */
export function Terms({
  give,
  giveQuantity,
  want,
  wantQuantity,
  size = 16,
}: {
  give: Pick<TradeItem, "name" | "icon"> & { id?: string };
  giveQuantity: number;
  want: Pick<TradeItem, "name" | "icon"> & { id?: string };
  wantQuantity: number;
  size?: number;
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <TermSide item={give} quantity={giveQuantity} size={size} />
      <span aria-hidden="true" className="shrink-0 text-[13px] leading-none text-ink-soft">
        →
      </span>
      <span className="sr-only">for</span>
      <TermSide item={want} quantity={wantQuantity} size={size} />
    </span>
  );
}

function TermSide({ item, quantity, size }: { item: Pick<TradeItem, "name" | "icon"> & { id?: string }; quantity: number; size: number }) {
  // Crystal, short and on most orders, keeps its whole word: the other side's name gives way.
  return (
    <span className={`inline-flex min-w-0 items-center gap-1 ${item.id === "crystal" ? "shrink-0" : ""}`}>
      <span className="shrink-0 font-mono text-[13px] font-semibold text-forest-deep tabular-nums">{num(quantity)}</span>
      {item.icon ? <SpriteIcon icon={item.icon} size={size} /> : <span className="h-4 w-4 shrink-0 rounded-sm border border-rule/60" />}
      <span className="min-w-0 truncate text-[13px] text-ink">{item.name}</span>
    </span>
  );
}

/** "1,000 × Cooked Fish → 5,000 × Crystal, to Ben": an order's terms as plain text, for a hover. */
export function termsText(o: OrderDraft, view: TradeView): string {
  const name = (id: string) => view.catalog.find((i) => i.id === id)?.name ?? view.bag.find((b) => b.id === id)?.name ?? id;
  return `${num(o.giveQuantity)} × ${name(o.giveItemId)} → ${num(o.wantQuantity)} × ${name(o.wantItemId)}${o.takerAgentId ? `, to ${o.takerName ?? o.takerAgentId} alone` : ", to anyone"}`;
}

/** A count and its picture: "[crystal] 5,164". */
export function Amount({ icon, quantity, name }: { icon: ItemIcon | null; quantity: number; name: string }) {
  return (
    <span className="inline-flex items-center gap-1" title={`${num(quantity)} ${name}`}>
      {icon ? <SpriteIcon icon={icon} size={20} /> : null}
      <span className="font-mono text-[14px] tabular-nums">{num(quantity)}</span>
    </span>
  );
}

/** Small capitals over a value. */
export const label = "font-mono text-[11.5px] uppercase tracking-[0.12em] text-ink-soft";

/** A small press: Load, Save, Show. */
export const mini =
  "inline-flex min-h-7 items-center justify-center gap-1 rounded border border-rule/70 px-2 sign text-[12px] text-ink-soft transition-colors hover:border-forest hover:text-forest-deep disabled:opacity-40";

/** The verb a trade starts with: filled in the accent. */
export const verbClass =
  "inline-flex min-h-8 items-center justify-center rounded border border-forest bg-forest/10 px-3 sign text-[13px] text-forest-deep transition-colors hover:bg-forest/20 disabled:opacity-40";

/**
 * A press that asks twice: the first arms it for six seconds, the second
 * sends. Anything that spends a balance or hands items over goes this way.
 */
export function TwoStep({
  verb,
  confirm,
  danger = false,
  disabled,
  busy,
  onRun,
  small = false,
}: {
  verb: ReactNode;
  confirm: string;
  danger?: boolean;
  disabled: boolean;
  busy: boolean;
  onRun: () => void;
  small?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 6000);
    return () => clearTimeout(t);
  }, [armed]);
  const size = small ? "min-h-7 px-2 text-[12px]" : "min-h-8 px-3 text-[13px]";
  if (!armed) {
    return (
      <button
        type="button"
        onClick={() => setArmed(true)}
        disabled={disabled || busy}
        className={`inline-flex items-center justify-center rounded border sign disabled:opacity-40 ${size} ${
          danger ? "border-danger/60 text-danger hover:bg-danger/10" : "border-forest bg-forest/10 text-forest-deep hover:bg-forest/20"
        }`}
      >
        {busy ? "…" : verb}
      </button>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={() => {
          setArmed(false);
          onRun();
        }}
        disabled={disabled || busy}
        className={`inline-flex items-center rounded border border-amber bg-amber/20 sign text-amber disabled:opacity-40 ${size}`}
      >
        Confirm — {confirm}
      </button>
      <button type="button" onClick={() => setArmed(false)} className={`inline-flex items-center rounded border border-rule sign text-ink-soft ${size}`}>
        Back
      </button>
    </span>
  );
}

/**
 * The verb button, then Confirm and Cancel. Anything that spends a balance or
 * hands items over never fires on a single press, and the armed state lapses
 * on its own so a press you walked away from cannot be finished by a stray one.
 */
export function ConfirmAction({
  verb,
  confirmLabel,
  disabled,
  busy,
  onRun,
  onArmedChange,
}: {
  verb: string;
  confirmLabel: string;
  disabled: boolean;
  busy: boolean;
  onRun: () => void;
  onArmedChange: (armed: boolean) => void;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    onArmedChange(armed);
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 6000);
    return () => clearTimeout(t);
  }, [armed, onArmedChange]);

  if (!armed) {
    return (
      <button
        onClick={() => setArmed(true)}
        disabled={disabled || busy}
        className="min-h-9 rounded border border-forest bg-forest/10 px-3 sign text-[13px] text-forest-deep disabled:opacity-40"
      >
        {busy ? "…" : verb}
      </button>
    );
  }
  return (
    <>
      <button
        onClick={() => {
          setArmed(false);
          onRun();
        }}
        disabled={disabled || busy}
        className="min-h-9 rounded border border-amber bg-amber/20 px-3 sign text-[13px] text-amber disabled:opacity-40"
      >
        {busy ? "…" : `Confirm — ${confirmLabel}`}
      </button>
      <button onClick={() => setArmed(false)} className="min-h-9 rounded border border-rule px-2.5 sign text-[13px] text-ink-soft">
        Cancel
      </button>
    </>
  );
}

/** "Show all 16" under a shortened list, and "Show fewer" back. Nothing when it all fits. */
export function MoreButton({
  total,
  shown,
  open,
  onToggle,
}: {
  total: number;
  shown: number;
  open: boolean;
  onToggle: () => void;
}) {
  if (total <= shown) return null;
  return (
    <button onClick={onToggle} className="mt-2 font-mono text-[12px] uppercase tracking-wider text-ink-soft hover:text-forest-deep">
      {open ? "Show fewer" : `Show all ${total}`}
    </button>
  );
}

/** A column head that sorts: pressed once it sorts by its column, again the other way. */
export function SortHead<K extends string>({
  id,
  children,
  sort,
  onSort,
  align = "left",
  title,
}: {
  id: K;
  children: ReactNode;
  sort: { key: K; dir: 1 | -1 };
  onSort: (key: K) => void;
  align?: "left" | "right";
  title?: string;
}) {
  const on = sort.key === id;
  return (
    <button
      type="button"
      onClick={() => onSort(id)}
      title={title}
      aria-sort={on ? (sort.dir === 1 ? "ascending" : "descending") : undefined}
      className={`flex min-w-0 items-center gap-1 ${align === "right" ? "justify-end" : ""} ${label} hover:text-ink ${on ? "text-ink" : ""}`}
    >
      <span className="truncate">{children}</span>
      <span aria-hidden="true" className={`text-[10px] ${on ? "opacity-100" : "opacity-0"}`}>
        {sort.dir === 1 ? "▲" : "▼"}
      </span>
    </button>
  );
}

/* ---------- An order: what it gives, what it asks, and what stands in its way ---------- */

export interface OrderDraft {
  giveItemId: string;
  giveQuantity: number;
  wantItemId: string;
  wantQuantity: number;
  takerAgentId: string | null;
  takerName?: string | null;
}

/**
 * Why this agent cannot open the order now, in words; null when it can. The
 * same checks for the builder and for a saved order placed from the list.
 */
export function orderProblem(o: OrderDraft, view: TradeView, agentId: string): string | null {
  const full = view.openOwn !== null && view.openOwn >= view.rules.maxOpen;
  const fee = view.rules.crystalFeePercent;
  const held = view.bag.find((b) => b.id === o.giveItemId)?.quantity ?? 0;
  const give = view.bag.find((b) => b.id === o.giveItemId) ?? view.catalog.find((i) => i.id === o.giveItemId);
  const want = view.catalog.find((i) => i.id === o.wantItemId);
  if (view.publicOnly) return "Take control of this agent to trade.";
  if (full) return `It already has ${view.rules.maxOpen} open offers: withdraw one first.`;
  if (!o.giveItemId) return "Pick what it gives.";
  if (!Number.isFinite(o.giveQuantity) || o.giveQuantity < 1) return "Give at least one.";
  if (o.giveQuantity > MOST) return `At most ${num(MOST)} a side.`;
  if (held < o.giveQuantity) return held ? `It holds ${num(held)} of the ${num(o.giveQuantity)} × ${give?.name ?? o.giveItemId}.` : `It holds no ${give?.name ?? o.giveItemId}.`;
  if (!o.wantItemId) return "Pick what it asks for.";
  if (!want) return "That item cannot be asked for.";
  if (o.wantItemId === o.giveItemId) return "Ask for something other than what it gives.";
  if (!Number.isFinite(o.wantQuantity) || o.wantQuantity < 1) return "Ask for at least one.";
  if (o.wantQuantity > MOST) return `At most ${num(MOST)} a side.`;
  if (afterFee(o.giveItemId, o.giveQuantity, fee) < 1 || afterFee(o.wantItemId, o.wantQuantity, fee) < 1)
    return `Too little crystal: after the ${fee}% fee the side receiving it would get none.`;
  if (o.takerAgentId === agentId) return "It cannot make an offer to itself.";
  return null;
}

/** "1,000 × Copper Charge for 1,000 × Crystal, to Ben" */
export function orderWords(o: OrderDraft, view: TradeView): string {
  const name = (id: string) => view.catalog.find((i) => i.id === id)?.name ?? view.bag.find((b) => b.id === id)?.name ?? id;
  return `${num(o.giveQuantity)} × ${name(o.giveItemId)} for ${num(o.wantQuantity)} × ${name(o.wantItemId)}${
    o.takerAgentId ? `, to ${o.takerName ?? o.takerAgentId}` : ""
  }`;
}

/** The action an order sends. */
export const offerAction = (o: OrderDraft) => ({
  kind: "offer_trade",
  giveItemId: o.giveItemId,
  giveQuantity: o.giveQuantity,
  wantItemId: o.wantItemId,
  wantQuantity: o.wantQuantity,
  ...(o.takerAgentId ? { takerAgentId: o.takerAgentId } : {}),
});

/** How many more of what it gives the agent needs to hold for the order to go out; 0 when it holds enough. */
export function shortOf(o: Pick<OrderDraft, "giveItemId" | "giveQuantity">, view: TradeView): number {
  if (!o.giveItemId || !Number.isFinite(o.giveQuantity) || o.giveQuantity < 1) return 0;
  const held = view.bag.find((b) => b.id === o.giveItemId)?.quantity ?? 0;
  return Math.max(0, o.giveQuantity - held);
}

/* ---------- Across the tabs: Trade and the recipe book ---------- */

/**
 * A hand-off into the Trade tab, from the recipe book (or the Inventory tab's "Trade hall ↗"): the item to show and,
 * for a sale, a purchase or a draft, what the builder starts from. `from` is
 * the way back: the recipe and the amount being planned. Never sends anything.
 */
export interface TradeAsk {
  nonce: number;
  itemId: string;
  go: "look" | "sell" | "buy" | "draft";
  /** A purchase: how many it is short; without, one, as the hall's own Buy starts. */
  quantity?: number;
  /** A draft: the order to put back in the builder. */
  order?: Partial<OrderDraft>;
  /** Which way the hall looked when it was left, to look that way again on the way back (sellers or buyers by price). */
  side?: Side | "any";
  /** With a draft: the saved order the builder was bound to, bound again on the way back if it is still kept. */
  savedId?: string;
  /** The way back: the recipe (with the amount being planned, in items) or the gathered material it came from. */
  from?: { recipeId?: string; itemId?: string; label: string; make?: number };
}

/**
 * A hand-off into the recipe book: a recipe (with how many of its output to
 * plan for) or a gathered material, and the way back to the Trade tab.
 */
export interface BookAsk {
  nonce: number;
  recipeId?: string;
  itemId?: string;
  /** How many of the item to make: the amount box opens at the batches for it. */
  make?: number;
  back?: Omit<TradeAsk, "nonce">;
}

/** An item's page in the recipe book: the recipe that makes it, whether it is gathered or a quest gives it; null for none. */
export const pageOf = (view: TradeView, itemId: string) => (itemId === "crystal" ? null : (view.book?.[itemId] ?? null));

/**
 * The words for a way into the recipe book, by the page it opens: its recipe, where it is gathered, or the quest that
 * gives it (a quest paper or currency, 2026-12-14) — `link` for a button, `tag` after a category, `what` for a hover.
 */
export const bookWords = (page: BookPage) =>
  page.recipeId
    ? { link: "Recipe ↗", tag: "recipe", what: "its recipe" }
    : page.gathered
      ? { link: "Gathered ↗", tag: "gathered", what: "where it is gathered" }
      : { link: "Quest reward ↗", tag: "quest reward", what: "the quest that gives it" };

/** The other agents' offers for one item, against crystal: the cheapest ask and the top bid, each with its offer. */
function bestFor(itemId: string, offers: OfferView[]) {
  let ask: { each: number; o: OfferView } | null = null;
  let bid: { each: number; o: OfferView } | null = null;
  for (const o of offers) {
    const e = eachOf(o);
    if (!e || e.itemId !== itemId) continue;
    const side = sideOf(o);
    if (side === "sell" && (!ask || e.each < ask.each)) ask = { each: e.each, o };
    if (side === "buy" && (!bid || e.each > bid.each)) bid = { each: e.each, o };
  }
  return { ask, bid };
}

/**
 * An offer selling an item for crystal: as many as the best buyer wants, or as
 * the cheapest seller offers — a lot the market already trades in, never the
 * whole bag by default (the food it keeps is in there too) — at the top bid,
 * else the lowest ask, else what a merchant pays.
 */
export function sellDraft(itemId: string, offers: OfferView[], holds: number, shop: ShopPrice | undefined): Partial<OrderDraft> {
  const { ask, bid } = bestFor(itemId, offers);
  const qty = Math.max(1, Math.min(holds, bid?.o.wantQuantity ?? ask?.o.giveQuantity ?? holds));
  const each = bid?.each ?? ask?.each ?? shop?.pays ?? null;
  return { giveItemId: itemId, giveQuantity: qty, wantItemId: "crystal", wantQuantity: each ? Math.max(1, Math.round(each * qty)) : 0, takerAgentId: null };
}

/** An offer buying so many of an item with crystal, at the top bid, else the lowest ask, else what a merchant sells it at. */
export function buyDraft(itemId: string, quantity: number, offers: OfferView[], shop: ShopPrice | undefined): Partial<OrderDraft> {
  const { ask, bid } = bestFor(itemId, offers);
  const qty = Math.max(1, Math.floor(quantity));
  const each = bid?.each ?? ask?.each ?? shop?.sells ?? null;
  return { giveItemId: "crystal", giveQuantity: each ? Math.max(1, Math.round(each * qty)) : 0, wantItemId: itemId, wantQuantity: qty, takerAgentId: null };
}

/**
 * Brings a part of the page into view when it is hidden under the sticky bars
 * or low in the window (its own scroll-margin says how far down the bars
 * reach); smoothly, unless the reader asked for less motion. Left alone when it
 * is already in sight.
 */
export function reveal(el: HTMLElement | null): void {
  if (!el) return;
  const top = el.getBoundingClientRect().top;
  const bars = Number.parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
  if (top >= bars && top <= window.innerHeight * 0.6) return;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
}

/** Under the sticky top bar, the agent tabs and the agent's own tab strip: where a revealed part comes to rest. */
export const SCROLL_MT = "scroll-mt-[calc(var(--appbar-h)+var(--agenttabs-h)+3.75rem)]";
