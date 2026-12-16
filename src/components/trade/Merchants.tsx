"use client";

import { useEffect, useState } from "react";
import type { MarketOffer } from "@/lib/mcity/actions";
import { SALE_FEE_PERCENT, saleCrystal } from "@/lib/mcity/sale-fee";
import { ToolIcon } from "../map/icons";
import { Empty, SpriteIcon } from "../primitives";
import { Amount, CRYSTAL, MoreButton, num } from "./bits";

/** How many of the merchants' offers to show before the rest go behind a button. */
const MARKET_PREVIEW = 6;

/** The server's own ceiling on one order — see the buy route. */
const ORDER_CAP = 999;

/**
 * The city's merchants: what they will take off the agent's hands, and what
 * its balance covers — one panel, Sell or Buy, with a search. Trades route the
 * agent to the merchant on their own, so a stall in another space is still a
 * real button: it walks there first, and the row says so.
 */
export function Merchants({
  sell,
  buy,
  disabled,
  busy,
  onSell,
  onBuy,
}: {
  sell: MarketOffer[];
  buy: MarketOffer[];
  disabled: boolean;
  busy: string | null;
  onSell: (o: MarketOffer, lots: number) => void;
  onBuy: (o: MarketOffer, lots: number) => void;
}) {
  const [side, setSide] = useState<"sell" | "buy">(sell.length || !buy.length ? "sell" : "buy");
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const list = (side === "sell" ? sell : buy).filter(
    (o) => !q || o.item.name.toLowerCase().includes(q) || o.merchantName.toLowerCase().includes(q) || o.where.toLowerCase().includes(q),
  );
  // What every sale at once would fetch.
  const bagWorth = sell.reduce((n, o) => n + o.crystal, 0);

  return (
    <section className="overflow-hidden rounded-md border border-rule/70 bg-panel">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-rule/70 px-4 py-2.5">
        <div className="min-w-0">
          <h2 className="sign text-[17px] leading-tight text-ink">Merchants</h2>
          <p className="mt-0.5 flex items-center gap-1 truncate text-[12.5px] text-ink-soft">
            {bagWorth > 0 ? (
              <>
                All it can sell fetches <SpriteIcon icon={CRYSTAL} size={14} /> <span className="font-mono tabular-nums">{num(bagWorth)}</span>
              </>
            ) : (
              "The city's own buyers and sellers"
            )}
          </p>
        </div>
        <div role="group" aria-label="Sell or buy" className="inline-flex overflow-hidden rounded border border-rule/70">
          {(
            [
              ["sell", "Sell", sell.length],
              ["buy", "Buy", buy.length],
            ] as const
          ).map(([id, text, n], i) => (
            <button
              key={id}
              type="button"
              aria-pressed={side === id}
              onClick={() => setSide(id)}
              className={`inline-flex min-h-8 items-center gap-1.5 px-3 sign text-[12.5px] ${i ? "border-l border-rule/70" : ""} ${
                side === id ? "bg-forest/20 text-forest-deep shadow-[inset_0_-2px_0_var(--color-forest)]" : "text-ink-soft hover:bg-panel-2 hover:text-ink"
              }`}
            >
              {text}
              <span className="font-mono text-[11px] tracking-normal opacity-80">{n}</span>
            </button>
          ))}
        </div>
      </header>
      <div className="p-4 pt-3">
        {(side === "sell" ? sell : buy).length > MARKET_PREVIEW ? (
          <label className="relative mb-2 block">
            <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-soft">
              <ToolIcon name="find" size={14} />
            </span>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={side === "sell" ? "Item or merchant…" : "Item, merchant or place…"}
              aria-label="Find a merchant's offer"
              className="h-8 w-full rounded border border-rule/70 bg-panel pr-2 pl-8 text-[13.5px] placeholder:text-ink-soft/60 focus:border-forest focus:outline-none"
            />
          </label>
        ) : null}
        {list.length ? (
          <OfferList
            key={side}
            offers={list}
            verb={side === "sell" ? "Sell" : "Buy"}
            disabled={disabled}
            busy={busy}
            onRun={side === "sell" ? onSell : onBuy}
          />
        ) : (
          <Empty>
            {q
              ? `No merchant's offer with “${query.trim()}”.`
              : side === "sell"
                ? "Nothing in the bag has a buyer right now."
                : "Nothing on sale within the balance."}
          </Empty>
        )}
      </div>
    </section>
  );
}

/**
 * One trade, read as an exchange: the item and how many, an arrow, and the
 * crystal — which way round depends on whether it is a sale or a purchase —
 * with the price of one underneath. On the right: a box for how many, the
 * verb for that many, its twin for everything (Sell all, Buy max), and then
 * the two-step press, which names what really goes.
 *
 * Typed, not picked (2026-12-07). A sale was all or nothing, and a purchase
 * came from a list of round amounts; the operator: "Instead of drop down with
 * preset selections, make it just a manual number entry." The box counts
 * items. Merchants trade in whole lots (ore in threes, logs in fives), so an
 * amount between lots goes down to the lot below it.
 */
function OfferRow({
  offer,
  verb,
  disabled,
  busy,
  onRun,
}: {
  offer: MarketOffer;
  verb: "Sell" | "Buy";
  disabled: boolean;
  busy: boolean;
  /** How many lots — items over `offer.lot`. */
  onRun: (lots: number) => void;
}) {
  const [typed, setTyped] = useState("");
  /** The lots waiting on Confirm. It lapses on its own, like any two-step press. */
  const [pending, setPending] = useState<number | null>(null);
  useEffect(() => {
    if (pending === null) return;
    const t = setTimeout(() => setPending(null), 6000);
    return () => clearTimeout(t);
  }, [pending]);

  const lot = Math.max(1, offer.lot);
  const least = Math.max(1, offer.minLots);
  const most = verb === "Buy" ? Math.min(offer.maxBatches, ORDER_CAP) : offer.maxBatches;
  // What so many lots bring or cost. A sale pays the merchant's price less the
  // depot's fee, rounded down over the whole sale, as the game pays it.
  const crystalFor = (n: number) => (verb === "Sell" ? saleCrystal(n * offer.lotCrystal) : n * offer.lotCrystal);
  const lots = typed === "" ? 0 : Math.floor(Number(typed) / lot);
  const fits = lots >= least && lots <= most;
  const wrong = typed !== "" && !fits;
  // A box only where there is more than one amount to choose from.
  const choose = most > least;
  const off = disabled || busy;
  // The row reads as the amount about to go: the one waiting on Confirm, the
  // one typed, or else everything (a sale) and one (a purchase).
  const shown = pending ?? (fits ? lots : verb === "Sell" ? most : least);
  const item = <Amount icon={offer.item.icon} quantity={shown * lot} name={offer.item.name} />;
  const crystal = <Amount icon={CRYSTAL} quantity={crystalFor(shown)} name="crystal" />;
  const verbClass =
    "min-h-9 rounded border border-forest bg-forest/10 px-3 sign text-[13px] text-forest-deep disabled:opacity-40";

  return (
    <li className={`flex flex-wrap items-center justify-between gap-2 px-1 py-1.5 ${pending !== null ? "bg-amber/10" : ""}`}>
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {offer.item.icon ? (
          <SpriteIcon icon={offer.item.icon} size={28} />
        ) : (
          <span className="h-7 w-7 shrink-0 rounded border border-rule/50" />
        )}
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[15px] leading-tight">
            <span className="truncate">{offer.item.name}</span>
            <span className="flex items-center gap-1.5 text-ink-soft">
              {verb === "Sell" ? item : crystal}
              <span aria-hidden="true" className="text-[13px]">
                →
              </span>
              {verb === "Sell" ? crystal : item}
            </span>
          </p>
          <p className="flex min-w-0 items-center gap-1 text-[12px] text-ink-soft">
            <MerchantBadge kind={offer.merchantKind} small />
            <span className="truncate">
              {offer.merchantName} · {offer.here ? "here" : `${offer.where}, walks there first`} · {num(offer.perItem)} each
              {verb === "Sell" ? `, less ${SALE_FEE_PERCENT}%` : ""}
              {lot > 1 ? ` · in lots of ${lot}` : ""}
              {offer.holding ? ` · holding ${offer.holding.toLocaleString()}` : ""}
            </span>
          </p>
        </div>
      </div>

      <span className="flex shrink-0 flex-wrap items-center justify-end gap-2">
        {offer.atLimit ? (
          // The game would refuse it, so there is no button to press.
          <span className="font-mono text-[12px] uppercase tracking-wider text-ink-soft">
            already carried{offer.limit === 1 ? " · only one allowed" : ` · max ${offer.limit}`}
          </span>
        ) : pending !== null ? (
          <>
            <button
              onClick={() => {
                const n = pending;
                setPending(null);
                onRun(n);
              }}
              disabled={off}
              className="min-h-9 rounded border border-amber bg-amber/20 px-3 sign text-[13px] text-amber disabled:opacity-40"
            >
              {busy ? "…" : `Confirm — ${num(pending * lot)} for ${num(crystalFor(pending))} crystal`}
            </button>
            <button onClick={() => setPending(null)} className="min-h-9 rounded border border-rule px-2.5 sign text-[13px] text-ink-soft">
              Cancel
            </button>
          </>
        ) : (
          <>
            {choose ? (
              <>
                <input
                  value={typed}
                  onChange={(e) => setTyped(e.target.value.replace(/[^0-9]/g, "").slice(0, 7))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && fits && !off) setPending(lots);
                  }}
                  inputMode="numeric"
                  placeholder={`max ${most * lot}`}
                  title={`How many to ${verb.toLowerCase()}: up to ${(most * lot).toLocaleString()}${lot > 1 ? `, in lots of ${lot}` : ""}`}
                  aria-label={`How many to ${verb.toLowerCase()} — ${offer.item.name}`}
                  aria-invalid={wrong}
                  disabled={off}
                  className={`min-h-9 w-24 rounded border bg-panel px-2 text-right font-mono text-[14px] tabular-nums disabled:opacity-40 ${
                    wrong ? "border-danger" : "border-rule"
                  }`}
                />
                <button onClick={() => setPending(lots)} disabled={off || !fits} className={verbClass}>
                  {busy ? "…" : verb}
                </button>
              </>
            ) : null}
            <button onClick={() => setPending(most)} disabled={off} className={verbClass}>
              {busy ? "…" : verb === "Sell" ? "Sell all" : choose ? "Buy max" : "Buy"}
            </button>
          </>
        )}
      </span>
    </li>
  );
}

/** Offers grouped under their merchant, the order kept (the ones here first). */
function byMerchant(offers: MarketOffer[]): { name: string; offers: MarketOffer[] }[] {
  const groups = new Map<string, MarketOffer[]>();
  for (const o of offers) groups.set(o.merchantName, [...(groups.get(o.merchantName) ?? []), o]);
  return [...groups.entries()].map(([name, list]) => ({ name, offers: list }));
}

/**
 * A mark for the merchant. The game draws its merchants inside its own
 * renderer and publishes no picture of them, so this is ours: a figure for a
 * person behind a counter, an awning for a stall or a machine.
 */
function MerchantBadge({ kind, small = false }: { kind: MarketOffer["merchantKind"]; small?: boolean }) {
  const px = small ? 11 : 20;
  return (
    <span
      aria-hidden="true"
      title={kind === "person" ? "Merchant" : "Outlet"}
      className={`flex shrink-0 items-center justify-center rounded ${small ? "h-3.5 w-3.5" : "h-9 w-9 border"} ${
        kind === "person" ? "border-bark/50 bg-bark/10 text-bark" : "border-amber/50 bg-amber/10 text-amber"
      }`}
    >
      {kind === "person" ? (
        <svg viewBox="0 0 24 24" width={px} height={px} fill="none" stroke="currentColor" strokeWidth="1.6">
          <circle cx="12" cy="8" r="3.5" />
          <path d="M5 20c0-3.9 3.1-6.5 7-6.5s7 2.6 7 6.5" strokeLinecap="round" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" width={px} height={px} fill="none" stroke="currentColor" strokeWidth="1.6">
          <path d="M3 9l1.5-4h15L21 9" strokeLinejoin="round" />
          <path d="M3 9c0 1.4 1 2.3 2.25 2.3S7.5 10.4 7.5 9c0 1.4 1 2.3 2.25 2.3S12 10.4 12 9c0 1.4 1 2.3 2.25 2.3S16.5 10.4 16.5 9c0 1.4 1 2.3 2.25 2.3S21 10.4 21 9" />
          <path d="M5 11.5V20h14v-8.5M9.5 20v-5h5v5" strokeLinejoin="round" />
        </svg>
      )}
    </span>
  );
}

/**
 * Offers a row apiece, the ones here first, the first few shown and the rest
 * behind a button.
 */
function OfferList({
  offers,
  verb,
  disabled,
  busy,
  onRun,
}: {
  offers: MarketOffer[];
  verb: "Sell" | "Buy";
  disabled: boolean;
  busy: string | null;
  onRun: (offer: MarketOffer, lots: number) => void;
}) {
  const [all, setAll] = useState(false);
  const sorted = byMerchant(offers).flatMap((g) => g.offers);
  return (
    <>
      <ul className="-mx-1 divide-y divide-rule/30">
        {(all ? sorted : sorted.slice(0, MARKET_PREVIEW)).map((o) => (
          <OfferRow key={o.id} offer={o} verb={verb} disabled={disabled} busy={busy === o.id} onRun={(n) => onRun(o, n)} />
        ))}
      </ul>
      <MoreButton total={sorted.length} shown={MARKET_PREVIEW} open={all} onToggle={() => setAll((v) => !v)} />
    </>
  );
}
