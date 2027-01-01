"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { OfferView, TradeView } from "@/lib/mcity/agent-trades";
import type { TransactionEvent } from "@/lib/mcity/ledger";
import type { SavedOrder } from "@/lib/mcity/trade-orders";
import { readJson } from "@/lib/http";
import { ControlNotice, Empty, NoteBanner, Panel } from "./primitives";
import { useControl } from "./useControl";
import { useEventStream } from "./useEventStream";
import { WakeButton } from "./WakeButton";
import {
  buyDraft,
  pageOf,
  reveal,
  sellDraft,
  useNow,
  type BookAsk,
  type OrderDraft,
  type Side,
  type TradeAsk,
} from "./trade/bits";
import { SendCrystal, SendLimitNote } from "./trade/Crystal";
import { DeskBar } from "./trade/DeskBar";
import { Ledger, OurMoves, type LedgerLinks } from "./trade/Ledger";
import { lookupOf, readLedger } from "./trade/ledger-read";
import { Merchants } from "./trade/Merchants";
import { OrderBar, type BuilderStart, type LiveDraft } from "./trade/OrderBar";
import { ShopKeeper } from "./trade/ShopKeeper";
import { TradeHall, type HallJump, type Scope } from "./trade/TradeHall";
import { WalletCard } from "./trade/Wallet";

// Quests.tsx presses through these; they live with the rest of the trade pieces now.
export { ConfirmAction, MoreButton } from "./trade/bits";

/**
 * The offers are read again at every change the market's stream tells of (api/trade-feed). Besides, this often while
 * the stream is heard — for the bag, and for offers named for this agent, which no feed carries — and more often while
 * it is not.
 */
const POLL_LIVE_MS = 30_000;
const POLL_MS = 10_000;
/** The stream says where things stand every 15 seconds: nothing heard for this long, it is taken as down. */
const STREAM_QUIET_MS = 40_000;
/** Saved orders kept for an agent, until the server says otherwise (trade-orders.ts). */
const ORDERS_MAX = 20;

/**
 * The Trade tab, a trading desk around the Trade Hall (since 2026-12-10).
 *
 * Across the top, the desk at a glance: the balance, a word on the weekly
 * crystal limit, the agent's five offer slots, offers made for it, the
 * market. Under it one long slim card for its orders: its open offers, one
 * cell a slot, then the builder for a new one on a single row, with its own
 * saved orders in a dropdown (each agent keeps its own). Then the hall at full
 * width — every offer it can see, searched, filtered and sorted, a page at a
 * time, or by item as an order book. Below them the long-standing parts, kept
 * whole and made smaller: the city's merchants (Sell and Buy as one panel),
 * crystal sent straight to an agent with a word on the weekly limit, the
 * wallet (shut until opened), and the ledger of what was done.
 *
 * Linked both ways with the recipe book: an item's recipe or where it is
 * gathered from the hall and the builder, and from a recipe, its offers, a
 * sale of what the bag holds, or a purchase of what a batch is short, each
 * with the way back.
 *
 * Every exchange is pressed by hand and asks twice; nothing here trades by
 * itself. Quests moved to the Progress tab on 2026-12-05 (Quests.tsx).
 *
 * Live since 2026-12-14 (until then the ledger said a trade had gone
 * through long before the hall and the slots did): the server keeps the market
 * current from the game's offer feed, and tells the tab of each change over a
 * stream, at which it reads its offers again.
 */
export function Trade(props: {
  agentId: string;
  transactions: TransactionEvent[];
  /** Sent from the recipe book: an item to show, sell or buy, with the way back. */
  ask?: TradeAsk | null;
  onAsked?: () => void;
  /** To the recipe book: a recipe or a material, with the way back here. */
  onOpenBook?: (ask: Omit<BookAsk, "nonce">) => void;
  /** Every agent this server holds a key for: a move to or from one of them is not a trade, and has its own list. */
  ours?: { id: string; name: string }[];
  /** One of our agents opened in place, on this tab. */
  onOurs?: (id: string) => void;
}) {
  // A desk an agent: another agent's tab starts clean — its filters, its builder, its reads.
  return <TradeDesk key={props.agentId} {...props} />;
}

const NO_AGENTS: { id: string; name: string }[] = [];

function TradeDesk({
  agentId,
  transactions,
  ask = null,
  onAsked,
  onOpenBook,
  ours = NO_AGENTS,
  onOurs,
}: {
  agentId: string;
  /** From the dashboard's snapshot poll, which already carries it. */
  transactions: TransactionEvent[];
  ask?: TradeAsk | null;
  onAsked?: () => void;
  onOpenBook?: (ask: Omit<BookAsk, "nonce">) => void;
  ours?: { id: string; name: string }[];
  onOurs?: (id: string) => void;
}) {
  const { surface, control, offline, note, setNote, busy, load, act, post } = useControl(agentId);
  const now = useNow(5_000);

  // The hall: the offers this agent can see, with its bag, the catalogue and the merchants' prices.
  const [view, setView] = useState<TradeView | null>(null);
  const [viewError, setViewError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const readOnce = useCallback(async () => {
    setReading(true);
    try {
      const res = await fetch(`/api/trades/${encodeURIComponent(agentId)}`, { cache: "no-store" });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `The offers could not be read (${res.status}).`);
      setView(body as TradeView);
      setViewError(null);
    } catch (err) {
      setViewError(err instanceof Error ? err.message : "The offers could not be read.");
    } finally {
      setReading(false);
    }
  }, [agentId]);
  /**
   * One read at a time, and one more after it for all the asks that came while it ran: a burst of changes costs two
   * reads, an older answer never lands after a newer one, and every ask is met by a read begun after it.
   */
  const reads = useRef<{ running: Promise<void> | null; next: Promise<void> | null }>({ running: null, next: null });
  const loadView = useCallback((): Promise<void> => {
    const r = reads.current;
    if (!r.running) {
      const run: Promise<void> = readOnce().finally(() => {
        if (r.running === run) r.running = null;
      });
      r.running = run;
      return run;
    }
    r.next ??= r.running.then(() => {
      r.next = null;
      return loadView();
    });
    return r.next;
  }, [readOnce]);

  // This agent's own saved orders. None for an agent the server holds no key for: it keeps none.
  const [orders, setOrders] = useState<SavedOrder[] | null>(null);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const [ordersOff, setOrdersOff] = useState(false);
  const [ordersMax, setOrdersMax] = useState(ORDERS_MAX);
  const ordersCall = useCallback(
    async (body?: Record<string, unknown>): Promise<{ order: SavedOrder | null; error: string | null }> => {
      try {
        const res = await fetch(
          `/api/trade-orders/${encodeURIComponent(agentId)}`,
          body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" },
        );
        const data = await readJson(res);
        if (res.status === 403) {
          // Not read: no count is claimed for it, and an order bound in the builder stays bound if the key comes back.
          setOrdersOff(true);
          setOrdersError(null);
          return { order: null, error: data.error ?? "This server holds no key for that agent." };
        }
        if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);
        setOrders((data.orders as SavedOrder[]) ?? []);
        if (typeof data.max === "number") setOrdersMax(data.max);
        setOrdersOff(false);
        setOrdersError(null);
        return { order: (data.order as SavedOrder | undefined) ?? null, error: null };
      } catch (err) {
        const error = err instanceof Error ? err.message : "The saved orders could not be read.";
        // A refused save is said where it was pressed; a failed read, on the list.
        if (!body || body.op !== "save") setOrdersError(error);
        return { order: null, error };
      }
    },
    [agentId],
  );

  useEffect(() => {
    setView(null);
    setViewError(null);
    void loadView();
  }, [loadView]);

  // The market's stream: every change it tells of is a fresh read of the offers. Its first word after (re)connecting
  // says only where things stand: read again then only if the count moved since the last word heard.
  const pulse = useRef<number | null>(null);
  const [heardAt, setHeardAt] = useState(0);
  const [feedLive, setFeedLive] = useState(false);
  useEventStream("/api/trade-feed", (data) => {
    const p = data as { version?: unknown; live?: unknown } | null;
    if (typeof p?.version !== "number") return;
    setHeardAt(Date.now());
    setFeedLive(p.live === true);
    const was = pulse.current;
    pulse.current = p.version;
    if (was !== null && p.version !== was) void loadView();
  });
  const live = feedLive && now - heardAt < STREAM_QUIET_MS;
  useEffect(() => {
    const t = setInterval(() => {
      if (!document.hidden) void loadView();
    }, live ? POLL_LIVE_MS : POLL_MS);
    return () => clearInterval(t);
  }, [loadView, live]);
  // Back in view after a while away: read at once rather than at the next look.
  useEffect(() => {
    const shown = () => {
      if (!document.hidden) void loadView();
    };
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, [loadView]);
  useEffect(() => {
    void ordersCall();
  }, [ordersCall]);
  // Asked again with each fresh read of the offers (every 20 s while the tab is in view) while they are off for want
  // of a key that the offers' read says the server holds (its key registry was still filling: right after a restart,
  // say), or while the list could not be read at all. Once a read, never in a loop.
  const keyed = !!view?.ours.some((a) => a.id === agentId);
  const askOrdersAgain = (ordersOff && keyed) || (orders === null && ordersError !== null);
  useEffect(() => {
    if (askOrdersAgain) void ordersCall();
  }, [askOrdersAgain, view, ordersCall]);

  const [scope, setScope] = useState<Scope>("all");
  const [focus, setFocus] = useState<string | null>(null);
  const [side, setSide] = useState<Side | "any">("any");
  const [jump, setJump] = useState<HallJump | null>(null);
  const [draft, setDraft] = useState<BuilderStart | null>(null);
  /** The recipe or material that sent the hall to an item: the way back to it. */
  const [from, setFrom] = useState<{ itemId: string; back: NonNullable<TradeAsk["from"]> } | null>(null);
  const [acceptingAs, setAcceptingAs] = useState<string | null>(null);
  const barRef = useRef<HTMLElement>(null);
  const hallRef = useRef<HTMLElement>(null);
  /** The builder's terms as they stand, and the saved order it is bound to (OrderBar tells each change): carried to the recipe book and back. */
  const liveOrder = useRef<LiveDraft | null>(null);
  const noteDraft = useCallback((d: LiveDraft | null) => {
    liveOrder.current = d;
  }, []);

  // Sent from the recipe book: land the hall on the item — sellers first, cheapest
  // first, for a purchase; buyers first, best first, for a sale; on the way back,
  // the way it looked when it was left — and start the builder from the market or
  // from the order brought back. Once for each ask, as soon as the offers are in.
  // Adjusted while rendering, so no frame shows the old hall; the parent hears
  // and the page moves after (the effect below).
  const [asked, setAsked] = useState(0);
  if (ask && view && ask.nonce !== asked) {
    setAsked(ask.nonce);
    const others = view.offers.filter((o) => !o.mine);
    const shop = view.shops[ask.itemId];
    const deals = (s: Side) => others.some((o) => (s === "sell" ? o.giveItemId : o.wantItemId) === ask.itemId && (s === "sell" ? o.wantItemId : o.giveItemId) === "crystal");
    const byPrice = (s: Side | "any"): HallJump["sort"] => (s === "sell" ? { key: "each", dir: 1 } : s === "buy" ? { key: "each", dir: -1 } : null);
    let landOn: Side | "any" = "any";
    if (ask.side) landOn = ask.side;
    else if (ask.go === "buy" && deals("sell")) landOn = "sell";
    else if (ask.go === "sell" && deals("buy")) landOn = "buy";
    const sort = byPrice(landOn);
    setScope("all");
    setFocus(ask.itemId);
    setSide(landOn);
    setJump({ nonce: ask.nonce, sort });
    const holds = view.bag.find((b) => b.id === ask.itemId)?.quantity ?? 0;
    const order =
      ask.go === "sell" && holds > 0
        ? sellDraft(ask.itemId, others, Math.min(holds, ask.quantity ?? holds), shop)
        : ask.go === "buy"
          ? buyDraft(ask.itemId, ask.quantity ?? 1, others, shop)
          : ask.go === "draft" && ask.order
            ? ask.order
            : null;
    if (order) setDraft({ nonce: ask.nonce, order, savedId: ask.go === "draft" ? ask.savedId : undefined });
    setFrom(ask.from ? { itemId: ask.itemId, back: ask.from } : null);
  }
  // Heard, and the page moved, only once the card and the hall are on the page: the control read can come in after
  // the offers, and until it does the tab shows only "Loading…".
  const ready = !!surface && !!control && !offline;
  useEffect(() => {
    if (!ask || ask.nonce !== asked || !ready) return;
    onAsked?.();
    // After the landing has rendered, and not cancelled on cleanup: onAsked clears the ask, which re-runs this at once.
    const toBar = ask.go !== "look";
    setTimeout(() => reveal(toBar ? barRef.current : hallRef.current), 60);
  }, [ask, asked, ready, onAsked]);

  // The ledger read into its parts, with the hall's items for their pictures, and split: a move to or from one of
  // our own agents is not a trade, and has a list of its own.
  const [trades, between] = useMemo(() => {
    const items = view ? [...view.catalog, ...view.bag, ...view.offers.flatMap((o) => [o.give, o.want])] : [];
    const rows = readLedger(transactions, lookupOf(items, ours));
    return [rows.filter((r) => !r.who?.ours), rows.filter((r) => r.who?.ours)];
  }, [transactions, view, ours]);

  if (offline) {
    return (
      <Panel title="Trade" subtitle="Agent is dormant">
        <p className="text-[15px] text-ink-soft">
          Idle agents drop out of the city&apos;s live reads, so there are no offers to show.
        </p>
        {control?.canControl ? (
          <div className="mt-4">
            <WakeButton agentId={agentId} onWoken={load} />
          </div>
        ) : null}
      </Panel>
    );
  }

  if (!surface || !control) {
    return (
      <Panel title="Trade">
        <Empty>Loading…</Empty>
      </Panel>
    );
  }

  const locked = !control.armed || surface.eventLocked;
  const { sell, buy, crystal } = surface.market;

  /** An agent trade by hand: the hall is read again after. */
  const run = async (key: string, action: Record<string, unknown>, label: string) => {
    const ok = await act(key, action, label);
    await loadView();
    return ok;
  };

  /** Accept an offer of this agent's as the one of ours it was made for — through that agent's own control. */
  const acceptAs = async (taker: { id: string; name: string }, o: OfferView) => {
    setAcceptingAs(o.offerId);
    setNote(null);
    const what = `${taker.name} accepts ${o.makerName}'s ${o.giveQuantity.toLocaleString()} × ${o.give.name} for ${o.wantQuantity.toLocaleString()} × ${o.want.name}`;
    try {
      const res = await fetch(`/api/control/${encodeURIComponent(taker.id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "action", action: { kind: "accept_trade", offerId: o.offerId } }),
      });
      const data = await readJson(res);
      if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);
      setNote({
        tone: data.status === "failed" ? "danger" : data.status === "pending" ? "warn" : "good",
        text: `${what} — ${data.status === "failed" ? `refused: ${data.detail}` : data.detail}`,
      });
    } catch (err) {
      setNote({ tone: "danger", text: `${what} — ${err instanceof Error ? err.message : "it failed"}` });
    } finally {
      setAcceptingAs(null);
      await loadView();
      void load();
    }
  };

  /** A prefill for the builder, from a hall row: it starts there, and the page moves up to it. */
  const toBuilder = (order: Partial<OrderDraft>) => {
    setDraft({ nonce: Date.now(), order });
    setTimeout(() => reveal(barRef.current), 30);
  };

  /**
   * The way back to this tab as it is: the hall on the item it shows (or the one asked about), looking the same way,
   * the builder holding the order it holds, and the recipe that first sent the hall here, if it is still on that item.
   */
  const backHere = (itemId: string, order?: Partial<OrderDraft> | null): Omit<TradeAsk, "nonce"> => {
    const live = liveOrder.current;
    const kept = order ?? live?.order ?? null;
    const at = focus ?? itemId;
    return {
      itemId: at,
      go: kept ? "draft" : "look",
      order: kept ?? undefined,
      savedId: kept ? (live?.savedId ?? undefined) : undefined,
      side,
      from: from && from.itemId === at ? from.back : undefined,
    };
  };

  /** An item's page in the recipe book — its recipe with so many to make, or where it is gathered — and the way back here. */
  const openBook = onOpenBook
    ? (itemId: string, make?: number, order?: Partial<OrderDraft>) => {
        const page = view ? pageOf(view, itemId) : null;
        onOpenBook({
          recipeId: page?.recipeId ?? undefined,
          itemId,
          make: page?.recipeId ? make : undefined,
          back: backHere(itemId, order),
        });
      }
    : undefined;

  const forIt = () => {
    setScope("for");
    setSide("any");
    setFocus(null);
    setJump({ nonce: Date.now(), sort: null });
    setTimeout(() => reveal(hallRef.current), 30);
  };

  /** Every offer with an item, in the hall: from the order bar, and from an item in the ledger. */
  const showInHall = (itemId: string) => {
    setScope("all");
    setSide("any");
    setFocus(itemId);
    setJump({ nonce: Date.now(), sort: null });
    setTimeout(() => reveal(hallRef.current), 30);
  };

  const ledgerLinks: LedgerLinks = { view, onItem: showInHall, onOurs };

  return (
    <div className="space-y-4">
      <ControlNotice armed={control.armed} canControl={control.canControl} waiting={!!control.waiting} />
      <NoteBanner note={note} />

      {/* The desk at a glance, then its orders, close under it: one group. */}
      <div className="space-y-2">
        <DeskBar
          view={view}
          error={viewError}
          crystal={crystal}
          bagWorth={sell.reduce((n, o) => n + o.crystal, 0)}
          now={now}
          onForIt={forIt}
          onRefresh={() => void loadView()}
          refreshing={reading}
          live={live}
        />
        <OrderBar
          ref={barRef}
          agentId={agentId}
          view={view}
          locked={locked}
          busy={busy}
          run={run}
          draft={draft}
          orders={orders}
          ordersError={ordersError}
          ordersOff={ordersOff}
          ordersMax={ordersMax}
          onSaveOrder={(o) => ordersCall({ op: "save", order: o })}
          onDeleteOrder={async (id) => {
            await ordersCall({ op: "delete", id });
          }}
          onUsedOrder={(id) => void ordersCall({ op: "used", id })}
          onAcceptAs={(taker, o) => void acceptAs(taker, o)}
          acceptingAs={acceptingAs}
          onFocus={showInHall}
          onBook={openBook}
          onDraftChange={noteDraft}
          onRetryOrders={() => void ordersCall()}
        />
      </div>

      {/* The agent's shop on nocturne.directory's Market, run by its keeper (lib/mcity/keeper.ts). */}
      <ShopKeeper agentId={agentId} agentName={ours.find((a) => a.id === agentId)?.name ?? "this agent"} />

      {view ? (
        <TradeHall
          ref={hallRef}
          agentId={agentId}
          view={view}
          locked={locked}
          busy={busy}
          run={run}
          scope={scope}
          onScope={setScope}
          focus={focus}
          onFocus={setFocus}
          side={side}
          onSide={setSide}
          jump={jump}
          onDraft={toBuilder}
          onBook={openBook}
          live={live}
          returnTo={
            from && focus === from.itemId && onOpenBook
              ? {
                  label: from.back.label,
                  onReturn: () =>
                    onOpenBook({
                      recipeId: from.back.recipeId,
                      itemId: from.back.itemId,
                      make: from.back.make,
                      back: backHere(from.itemId),
                    }),
                }
              : null
          }
        />
      ) : (
        <Panel title="Trade Hall">
          <Empty>{viewError ?? "Reading the market…"}</Empty>
        </Panel>
      )}

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Merchants
          sell={sell}
          buy={buy}
          disabled={locked || busy !== null}
          busy={busy}
          onSell={(o, lots) => act(o.id, { ...o.action, quantity: lots * o.lot }, `Sell ${lots * o.lot} × ${o.item.name}`)}
          onBuy={(o, lots) =>
            lots > 1
              ? post(o.id, { op: "buy", merchantName: o.action.merchantName, itemId: o.action.itemId, batches: lots }, `${o.summary} × ${lots}`)
              : act(o.id, o.action, o.summary)
          }
        />
        <div className="min-w-0 space-y-4">
          <SendCrystal
            key={agentId}
            agentId={agentId}
            crystal={crystal}
            locked={locked}
            busy={busy === "transfer"}
            anyBusy={busy !== null}
            onSend={(recipientAgentId, quantity, name) =>
              void post("transfer", { op: "transfer", recipientAgentId, quantity }, `Sent ${quantity.toLocaleString()} crystal to ${name}`)
            }
          >
            <SendLimitNote />
          </SendCrystal>
          <WalletCard agentId={agentId} />
        </div>
      </div>

      <Ledger rows={trades} links={ledgerLinks} />
      <OurMoves rows={between} links={ledgerLinks} />
    </div>
  );
}
