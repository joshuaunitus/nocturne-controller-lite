"use client";

import type { ReactNode } from "react";
import type { TradeView } from "@/lib/mcity/agent-trades";
import { SpriteIcon } from "../primitives";
import { ago, CRYSTAL, label, num, timeLeft, WEEKLY_DEFAULT } from "./bits";

/**
 * The trading desk at a glance, across the top of the Trade tab: the balance,
 * the weekly crystal limit trades and sends both draw on, the agent's five
 * offer slots, offers made for it alone, and the market behind the hall. A
 * tile that leads somewhere is a press: For it narrows the hall to those
 * offers, Market reads it again now. The weekly limit is only said, not read:
 * no API key can read it (see SendLimitNote).
 */
export function DeskBar({
  view,
  error,
  crystal,
  bagWorth,
  now,
  onForIt,
  onRefresh,
  refreshing,
  live = false,
}: {
  view: TradeView | null;
  error: string | null;
  crystal: number;
  /** What the merchants would pay for all it can sell them. */
  bagWorth: number;
  now: number;
  onForIt: () => void;
  onRefresh: () => void;
  refreshing: boolean;
  /** The market is followed as it changes (the offer feed, and the page's stream of its changes). */
  live?: boolean;
}) {
  const own = view?.offers.filter((o) => o.mine) ?? [];
  const next = own.length ? Math.min(...own.map((o) => o.expiresAtMs)) : null;
  const forIt = view?.offers.filter((o) => o.forMe).length ?? 0;
  const items = view ? new Set(view.offers.flatMap((o) => [o.giveItemId, o.wantItemId]).filter((id) => id !== "crystal")).size : 0;

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
      <Tile title="Crystal">
        <span className="flex items-center gap-1.5 font-mono text-[21px] leading-tight tabular-nums">
          <SpriteIcon icon={CRYSTAL} size={22} />
          {num(crystal)}
        </span>
        <Sub>{bagWorth > 0 ? `+${num(bagWorth)} if it sold all to merchants` : "held now"}</Sub>
      </Tile>

      <Tile
        title="Weekly limit"
        hint={`Crystal an agent pays — sent, or in a trade — counts against its owner's weekly crystal limit: ${num(WEEKLY_DEFAULT)} by default, raised by the owner in the agent's room on midnight.city. Over it, the game drops a trade without a word. Only the owner can read it, signed in on midnight.city: no API key can.`}
      >
        <span className="text-[15px] leading-tight text-ink-soft">The owner&apos;s to set</span>
        <Sub>{num(WEEKLY_DEFAULT)} a week unless raised</Sub>
      </Tile>

      <Tile title="Its offers">
        {view && view.openOwn !== null ? (
          <>
            <span className="flex items-center gap-2">
              <span className="font-mono text-[21px] leading-tight tabular-nums">
                {view.openOwn}
                <span className="text-[13px] text-ink-soft"> / {view.rules.maxOpen}</span>
              </span>
              <span className="flex gap-1" aria-hidden="true">
                {Array.from({ length: view.rules.maxOpen }, (_, i) => (
                  <span key={i} className={`h-2.5 w-2.5 rounded-full border ${i < view.openOwn! ? "border-forest bg-forest" : "border-rule"}`} />
                ))}
              </span>
            </span>
            <Sub>{next ? `next ends in ${timeLeft(next, now)}` : "all slots free"}</Sub>
          </>
        ) : (
          <>
            <span className="text-[15px] leading-tight text-ink-soft">{view ? "—" : "…"}</span>
            <Sub>{view?.publicOnly ? "take control to see them" : ""}</Sub>
          </>
        )}
      </Tile>

      <Tile title="For it" onPress={forIt ? onForIt : undefined} tone={forIt ? "warn" : undefined} hint="Offers made for this agent alone: press to show only those">
        <span className={`font-mono text-[21px] leading-tight tabular-nums ${forIt ? "text-amber" : "text-ink-soft"}`}>{view ? num(forIt) : "…"}</span>
        <Sub>{forIt ? "made for it alone — show" : "none made for it"}</Sub>
      </Tile>

      <Tile
        title="Market"
        onPress={onRefresh}
        hint={
          live
            ? "The public market and this agent's own offers, followed as they change: an offer opened, taken or withdrawn shows within a second or two. Press to read them again now."
            : "The public market and this agent's own offers. Press to read them again now."
        }
      >
        <span className="font-mono text-[21px] leading-tight tabular-nums">
          {view ? num(view.offers.length) : "…"}
          <span className="text-[13px] text-ink-soft"> offers</span>
        </span>
        <Sub>
          {error ? (
            <span className="text-danger">{error}</span>
          ) : view ? (
            <>
              {num(items)} items ·{" "}
              {refreshing && !live ? (
                "reading…"
              ) : live ? (
                <span className="inline-flex items-center gap-1 text-forest-deep">
                  <span aria-hidden="true" className="h-1.5 w-1.5 animate-pulse rounded-full bg-forest" />
                  live
                </span>
              ) : (
                `read ${ago(view.market.readAtMs, now)}`
              )}
            </>
          ) : (
            "reading…"
          )}
        </Sub>
      </Tile>
    </div>
  );
}

function Tile({
  title,
  hint,
  onPress,
  tone,
  children,
}: {
  title: string;
  hint?: string;
  onPress?: () => void;
  tone?: "warn";
  children: ReactNode;
}) {
  const frame = `flex min-w-0 flex-col rounded-md border px-3 py-2 text-left ${tone === "warn" ? "border-amber/60 bg-amber/[0.06]" : "border-rule/70 bg-panel"}`;
  const body = (
    <>
      <span className={label}>{title}</span>
      <span className="mt-0.5 min-w-0">{children}</span>
    </>
  );
  return onPress ? (
    <button type="button" onClick={onPress} title={hint} className={`${frame} transition-colors hover:border-forest`}>
      {body}
    </button>
  ) : (
    <div title={hint} className={frame}>
      {body}
    </div>
  );
}

function Sub({ children }: { children: ReactNode }) {
  return <span className="mt-0.5 block truncate text-[12px] text-ink-soft">{children}</span>;
}
