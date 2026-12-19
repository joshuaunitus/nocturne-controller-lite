"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { ItemFacts, TradeItem, TradeView } from "@/lib/mcity/agent-trades";
import { titleCase as cap } from "@/lib/text";
import { SpriteIcon } from "../primitives";
import { categoryLabel, eachOf, num, sideOf } from "./bits";

/**
 * What an item is, said in the Trade Hall itself, so checking it takes no trip to another tab: what goes into it,
 * the numbers on a weapon or a piece of armour, what a meal or a medicine gives back. A line under the name in a row, a card on a hover, and the same card in an opened row. All
 * from the game's static content (TradeView.facts), and the market and merchant prices the hall already holds.
 */

/** The four numbers gear carries, shortest first for a row and whole for a card. */
const STATS = [
  ["attack", "Atk", "Attack"],
  ["defence", "Def", "Defence"],
  ["ranged", "Rng", "Ranged"],
  ["vitality", "Vit", "Vitality"],
] as const;

const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${num(Math.abs(n))}`;

/**
 * An item's numbers in one short line for its row: "Weapon · Atk +18 · Rng +4", "+24 health · −30 hunger",
 * "Mining tool · +10% work". Null for an item with none: a material, whose recipe is on its card.
 */
export function factLine(f: ItemFacts | undefined): string | null {
  if (!f) return null;
  const parts: string[] = [];
  if (f.gear) {
    parts.push(cap(f.gear.slot));
    for (const [key, short] of STATS) if (f.gear[key]) parts.push(`${short} ${signed(f.gear[key])}`);
  }
  if (f.use) {
    if (f.use.health > 0) parts.push(`+${num(f.use.health)} health`);
    if (f.use.hunger > 0) parts.push(`−${num(f.use.hunger)} hunger`);
  }
  if (f.tool) {
    parts.push(`${cap(f.tool.skill)} tool`);
    if (f.tool.work) parts.push(`${signed(f.tool.work)}% work`);
    if (f.tool.yield) parts.push(`${signed(f.tool.yield)}% yield`);
  }
  return parts.length ? parts.join(" · ") : null;
}

/**
 * Whether an item has a card to show on a hover: its facts, a merchant's price, or a page in the recipe book. An item
 * with one leaves its own hover words to the card (the hall's items: one pop-up, not two).
 */
export function hasCard(item: Pick<TradeItem, "id">, view: TradeView): boolean {
  if (item.id === "crystal") return false;
  const f = view.facts?.[item.id];
  return !!(f && (f.gear || f.use || f.tool || f.recipe)) || !!view.shops[item.id] || !!view.book?.[item.id];
}

/** The cheapest each among the offers selling an item for crystal, and the most among those buying it. */
function marketFor(itemId: string, view: TradeView) {
  let ask: number | null = null;
  let bid: number | null = null;
  for (const o of view.offers) {
    const e = eachOf(o);
    if (!e || e.itemId !== itemId) continue;
    if (sideOf(o) === "sell" && (ask === null || e.each < ask)) ask = e.each;
    if (sideOf(o) === "buy" && (bid === null || e.each > bid)) bid = e.each;
  }
  return { ask, bid };
}

/**
 * Everything the hall knows of one item, on a card: what kind it is and how many this agent carries; for gear, its
 * slot, its numbers and the level that wears it; what using it gives back; a tool's bonuses; the recipe the book shows,
 * each input with how many this agent holds; and the prices — the market's best either way and the merchants'.
 */
export function ItemCard({
  item,
  view,
  action,
  className = "",
}: {
  item: TradeItem;
  view: TradeView;
  /** What pressing the item does, at the card's foot: said on a hover, where the item's own hover words used to say it. */
  action?: string;
  className?: string;
}) {
  const f = view.facts?.[item.id];
  const page = view.book?.[item.id];
  const shop = view.shops[item.id];
  const { ask, bid } = marketFor(item.id, view);
  const head = "font-mono text-[10.5px] uppercase tracking-[0.12em] text-ink-soft";
  return (
    <div className={`space-y-2 text-[12.5px] leading-snug ${className}`}>
      <div className="flex items-start gap-2">
        {item.icon ? <SpriteIcon icon={item.icon} size={28} /> : <span className="h-7 w-7 shrink-0 rounded-sm border border-rule/60" />}
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] text-ink">{item.name}</p>
          <p className="truncate text-[11.5px] text-ink-soft">
            {categoryLabel(item.category)}
            {f?.gear ? ` · ${cap(f.gear.slot)} slot` : ""}
          </p>
        </div>
        {f ? (
          <span className="shrink-0 text-right font-mono text-[11.5px] text-ink-soft tabular-nums" title="How many this agent carries in its bag">
            holds <span className={f.holds ? "text-ink" : ""}>{num(f.holds)}</span>
          </span>
        ) : null}
      </div>

      {f?.gear ? (
        <div>
          <div className="flex flex-wrap gap-1">
            {STATS.filter(([key]) => f.gear![key]).map(([key, , word]) => (
              <span key={key} className="inline-flex items-baseline gap-1 rounded border border-rule/60 bg-panel-2/50 px-1.5 py-0.5">
                <span className="text-[11.5px] text-ink-soft">{word}</span>
                <span className="font-mono text-[12.5px] text-ink tabular-nums">{signed(f.gear![key])}</span>
              </span>
            ))}
            {STATS.every(([key]) => !f.gear![key]) ? <span className="text-ink-soft">No attack, defence, ranged or vitality.</span> : null}
          </div>
          <p className="mt-1 text-[11.5px] text-ink-soft">
            Worn from {cap(f.gear.skill)} {f.gear.level}
          </p>
        </div>
      ) : null}

      {f?.use ? (
        <p className="text-ink">
          {[f.use.health > 0 ? `Restores ${num(f.use.health)} health` : null, f.use.hunger > 0 ? `Takes ${num(f.use.hunger)} off hunger` : null]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}

      {f?.tool ? (
        <p className="text-ink">
          {cap(f.tool.skill)} tool: {signed(f.tool.work)}% work, {signed(f.tool.yield)}% yield, {num(f.tool.wear)}% wear a use
          <span className="block text-[11.5px] text-ink-soft">
            Works from {cap(f.tool.skill)} {f.tool.level}
          </span>
        </p>
      ) : null}

      {f?.recipe ? (
        <div>
          <p className={head}>
            Recipe · {cap(f.recipe.skill)} {f.recipe.level}
            {f.recipe.station ? ` · ${f.recipe.station}` : ""}
            {f.recipe.makes !== 1 ? ` · makes ${num(f.recipe.makes)}` : ""}
          </p>
          <ul className="mt-1 space-y-0.5">
            {f.recipe.inputs.map((i) => (
              <li key={i.id} className="flex items-center gap-1.5">
                {i.icon ? <SpriteIcon icon={i.icon} size={16} /> : <span className="h-4 w-4 shrink-0 rounded-sm border border-rule/60" />}
                <span className="shrink-0 font-mono tabular-nums">{num(i.quantity)}</span>
                <span className="min-w-0 flex-1 truncate">{i.name}</span>
                <span
                  className={`shrink-0 font-mono text-[11.5px] tabular-nums ${i.holds >= i.quantity ? "text-forest-deep" : "text-ink-soft"}`}
                  title={`This agent holds ${num(i.holds)}`}
                >
                  holds {num(i.holds)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : page?.gathered ? (
        <p className="text-ink-soft">Gathered, not crafted.</p>
      ) : page?.quest ? (
        <p className="text-ink-soft">A quest reward, not crafted.</p>
      ) : null}

      {f?.usedIn?.length ? (
        <div>
          <p className={head}>
            Goes into{f.usedInCount > f.usedIn.length ? ` · ${num(f.usedInCount)} recipes` : ""}
          </p>
          <ul className="mt-1 space-y-0.5">
            {f.usedIn.map((u) => (
              <li key={u.makes.id} className="flex items-center gap-1.5">
                {u.makes.icon ? <SpriteIcon icon={u.makes.icon} size={16} /> : <span className="h-4 w-4 shrink-0 rounded-sm border border-rule/60" />}
                <span className="min-w-0 flex-1 truncate">{u.makes.name}</span>
                <span className="shrink-0 font-mono text-[11.5px] text-ink-soft tabular-nums" title={`Takes ${num(u.takes)} × ${item.name}; made at ${cap(u.skill)} ${u.level}`}>
                  ×{num(u.takes)} · {cap(u.skill)} {u.level}
                </span>
              </li>
            ))}
          </ul>
          {f.usedInCount > f.usedIn.length ? (
            <p className="mt-0.5 text-[11.5px] text-ink-soft">and {num(f.usedInCount - f.usedIn.length)} more, in the recipe book</p>
          ) : null}
        </div>
      ) : null}

      {ask !== null || bid !== null || shop?.sells !== undefined || shop?.pays !== undefined ? (
        <p className="border-t border-rule/40 pt-1.5 font-mono text-[11.5px] text-ink-soft tabular-nums">
          {[
            ask !== null ? `offers from ${num(ask)}` : null,
            bid !== null ? `bids up to ${num(bid)}` : null,
            shop?.sells !== undefined ? `merchant sells ${num(shop.sells)}` : null,
            shop?.pays !== undefined ? `merchant pays ${num(shop.pays)}` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}

      {action ? <p className="border-t border-rule/40 pt-1.5 text-[11.5px] text-forest-deep">{action}</p> : null}
    </div>
  );
}

/** How long a pointer rests on an item before its card shows: long enough that passing over the rows shows nothing. */
const SHOW_AFTER_MS = 280;
/** The card's width, to keep it on the screen. */
const CARD_W = 320;

/**
 * An item that shows its card while a mouse rests on it or the keyboard is on it. The card is drawn over the page (a
 * portal), so the hall's own edges never cut it off, below the item or above it, whichever has more room. A touch
 * shows nothing: an opened row has the same card. Nothing in the card can be pressed.
 */
export function ItemTip({
  item,
  view,
  action,
  children,
}: {
  item: TradeItem;
  view: TradeView;
  /** What pressing the item does: the card says it, so the item has no hover words of its own. */
  action?: string;
  children: ReactNode;
}) {
  const [at, setAt] = useState<DOMRect | null>(null);
  const wrap = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const show = () => {
    stop();
    timer.current = setTimeout(() => setAt(wrap.current?.getBoundingClientRect() ?? null), SHOW_AFTER_MS);
  };
  const hide = () => {
    stop();
    setAt(null);
  };
  useEffect(() => stop, []);
  // A card left where its item was would point at nothing once the page moves.
  useEffect(() => {
    if (!at) return;
    const off = () => setAt(null);
    window.addEventListener("scroll", off, true);
    window.addEventListener("resize", off);
    return () => {
      window.removeEventListener("scroll", off, true);
      window.removeEventListener("resize", off);
    };
  }, [at]);

  if (!hasCard(item, view)) return <>{children}</>;

  let style: CSSProperties | null = null;
  if (at && typeof window !== "undefined") {
    const left = Math.max(8, Math.min(at.left, window.innerWidth - CARD_W - 8));
    const below = window.innerHeight - at.bottom >= at.top;
    style = below
      ? { left, top: at.bottom + 6, maxHeight: window.innerHeight - at.bottom - 14 }
      : { left, bottom: window.innerHeight - at.top + 6, maxHeight: at.top - 14 };
  }

  return (
    <span
      ref={wrap}
      className="inline-flex min-w-0 max-w-full"
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") show();
      }}
      onPointerLeave={hide}
      onFocus={(e) => {
        if (e.target instanceof HTMLElement && e.target.matches(":focus-visible")) show();
      }}
      onBlur={hide}
      onKeyDown={(e) => {
        if (e.key === "Escape") hide();
      }}
    >
      {children}
      {at && style
        ? createPortal(
            <div
              role="tooltip"
              style={{ ...style, width: CARD_W }}
              className="pointer-events-none fixed z-50 overflow-hidden rounded-md border border-rule bg-panel p-3 shadow-[0_8px_28px_rgba(0,0,0,0.35)]"
            >
              <ItemCard item={item} view={view} action={action} />
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}
