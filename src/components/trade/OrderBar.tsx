"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type Ref, type RefObject } from "react";
import type { OfferView, TradeItem, TradeView } from "@/lib/mcity/agent-trades";
import type { DirectoryAgent } from "@/lib/mcity/directory";
import type { SavedOrder } from "@/lib/mcity/trade-orders";
import { SpriteIcon } from "../primitives";
import { RecipientPicker } from "../RecipientPicker";
import {
  afterFee,
  bookWords,
  CRYSTAL,
  eachOf,
  mini,
  MOST,
  num,
  offerAction,
  orderProblem,
  orderWords,
  pageOf,
  SCROLL_MT,
  shortOf,
  sideOf,
  Stack,
  Terms,
  termsText,
  timeLeft,
  TwoStep,
  useNow,
  WEEKLY_DEFAULT,
  type OrderDraft,
} from "./bits";
import { ItemPicker } from "./ItemPicker";

type Run = (key: string, action: Record<string, unknown>, label: string) => Promise<boolean>;
/** Terms to start the builder from — a hall row's, a saved order's, a recipe's — new each time by its nonce. */
export type BuilderStart = { nonce: number; order: Partial<OrderDraft>; savedId?: string };
/** The builder's terms as they stand, and the saved order it is bound to: what a trip to the recipe book brings back. */
export type LiveDraft = { order: Partial<OrderDraft>; savedId: string | null };
/** Open an item's page in the recipe book; from the builder, with the order to bring back. */
type OnBook = (itemId: string, make?: number, order?: Partial<OrderDraft>) => void;

/** Under two hours left of the 24: said in amber. */
const SOON_MS = 2 * 3_600_000;
/** An armed press lapses on its own: a Place or a Cancel walked away from cannot be finished by a stray press. */
const ARMED_MS = 6_000;
const DELETE_ARMED_MS = 5_000;

const link = "font-sans text-forest-deep underline decoration-forest/50 underline-offset-2 hover:decoration-forest";
const caption = "sign text-[13.5px] text-ink";

/**
 * The orders card, one long slim card between the desk's tiles and the Trade
 * Hall (since 2026-12-10): the agent's five offer slots as
 * cells, then the order builder on one row, with this agent's saved orders in
 * a dropdown in its caption. Nothing here trades by itself: Offer, Place,
 * Cancel and Accept each ask twice.
 */
export function OrderBar({
  agentId,
  view,
  locked,
  busy,
  run,
  draft,
  orders,
  ordersError,
  ordersOff,
  ordersMax,
  onSaveOrder,
  onDeleteOrder,
  onUsedOrder,
  onAcceptAs,
  acceptingAs,
  onFocus,
  onBook,
  onDraftChange,
  onRetryOrders,
  ref,
}: {
  agentId: string;
  view: TradeView | null;
  locked: boolean;
  busy: string | null;
  run: Run;
  draft: BuilderStart | null;
  /** The builder's terms as they stand, each time they change (null when empty): what a trip to the recipe book brings back. */
  onDraftChange?: (d: LiveDraft | null) => void;
  /** Read this agent's saved orders again, after a failed read. */
  onRetryOrders?: () => void;
  /** This agent's saved orders; null while they are read. */
  orders: SavedOrder[] | null;
  ordersError: string | null;
  /** The server holds no key for this agent: it keeps no saved orders for it. */
  ordersOff: boolean;
  ordersMax: number;
  onSaveOrder: (o: OrderDraft & { id?: string }) => Promise<{ order: SavedOrder | null; error: string | null }>;
  onDeleteOrder: (id: string) => Promise<void>;
  onUsedOrder: (id: string) => void;
  /** Accept an offer of this agent's as the one of ours it was made for. */
  onAcceptAs: (taker: { id: string; name: string }, offer: OfferView) => void;
  acceptingAs: string | null;
  /** Narrow the hall to an item. */
  onFocus: (itemId: string) => void;
  onBook?: OnBook;
  ref?: Ref<HTMLElement>;
}) {
  /** When Clear was last pressed: a prefill from before it is set aside. */
  const [cleared, setCleared] = useState(0);
  const [loaded, setLoaded] = useState<BuilderStart | null>(null);
  // The newest of a prefill from outside and one loaded here starts the builder, unless Clear came after both.
  const start = [draft, loaded].filter((d) => !!d && d.nonce > cleared).sort((a, b) => b!.nonce - a!.nonce)[0] ?? null;
  /** On a phone the builder folds to its caption until it is wanted, so the hall stays in reach. */
  const [unfolded, setUnfolded] = useState(false);
  const givesRef = useRef<HTMLInputElement | null>(null);
  /** The builder's caption: where focus goes when Load or Clear starts it again, so a keyboard keeps its place. */
  const headRef = useRef<HTMLHeadingElement | null>(null);

  /**
   * The saved order the builder is bound to: the builder is headed "Saved order", Update changes it, a placed Offer
   * counts a use on it. Set by Load (or a trip to the recipe book and back), moved to the new order by As new, dropped
   * by Clear and "+ New offer", and gone with the order when it is deleted.
   */
  const [bound, setBound] = useState<string | null>(null);
  const savedId = bound && (orders === null || orders.some((o) => o.id === bound)) ? bound : null;
  const savedOrder = savedId ? (orders?.find((o) => o.id === savedId) ?? null) : null;

  // A new order in the builder: a short ring round it, so the eye finds where it went; on a phone it unfolds,
  // and its fold toggle can close it again.
  const [ringFor, setRingFor] = useState(0);
  const [ring, setRing] = useState(false);
  if (start && start.nonce !== ringFor) {
    setRingFor(start.nonce);
    setRing(true);
    setUnfolded(true);
    setBound(start.savedId ?? null);
  }
  useEffect(() => {
    if (!ring) return;
    const t = setTimeout(() => setRing(false), 1_200);
    return () => clearTimeout(t);
  }, [ring]);

  const agentName = view?.ours.find((a) => a.id === agentId)?.name ?? "this agent";
  const startBuilder = () => {
    // A new offer: whatever terms are in the builder stay, but no longer change the saved order they came from.
    bindGen.current += 1;
    setBound(null);
    setUnfolded(true);
    // After the unfold has rendered.
    setTimeout(() => givesRef.current?.focus(), 30);
  };
  /** Room for another saved order (a change to one already saved needs none). */
  const canSaveNew = !ordersOff && (orders?.length ?? 0) < ordersMax;
  /**
   * Bumped by every press that starts the builder again or unbinds it (Clear, Load, "+ New offer"): a save that
   * comes back after one of them is not bound to the builder as it is now.
   */
  const bindGen = useRef(0);
  const bindGenNow = useCallback(() => bindGen.current, []);

  return (
    // z-[1]: its dropdowns and item lists hang over the hall below, and stay under the sticky bars.
    <section
      ref={ref}
      tabIndex={-1}
      aria-labelledby={`orders-${agentId}`}
      className={`@container relative z-[1] rounded-md border border-rule/70 bg-panel focus:outline-none ${SCROLL_MT}`}
    >
      <h2 id={`orders-${agentId}`} className="sr-only">
        Orders
      </h2>
      {!view ? (
        <div className="px-3.5 py-2.5">
          <p className={caption}>Its offers</p>
          <p className="mt-1 text-[13px] text-ink-soft">Reading its offers…</p>
          <p className={`mt-3 border-t border-rule/70 pt-2 ${caption}`}>New offer</p>
        </div>
      ) : (
        <>
          <Slots
            view={view}
            locked={locked}
            busy={busy}
            run={run}
            onAcceptAs={onAcceptAs}
            acceptingAs={acceptingAs}
            orders={orders}
            canSave={canSaveNew && orders !== null}
            onSave={(o) =>
              onSaveOrder({
                giveItemId: o.giveItemId,
                giveQuantity: o.giveQuantity,
                wantItemId: o.wantItemId,
                wantQuantity: o.wantQuantity,
                takerAgentId: o.takerAgentId,
                takerName: o.takerName,
              })
            }
            onCopy={(o) =>
              setLoaded({
                nonce: Date.now(),
                order: {
                  giveItemId: o.giveItemId,
                  giveQuantity: o.giveQuantity,
                  wantItemId: o.wantItemId,
                  wantQuantity: o.wantQuantity,
                  takerAgentId: o.takerAgentId,
                  takerName: o.takerName,
                },
              })
            }
            onFocus={onFocus}
            onBook={onBook}
            onNew={startBuilder}
          />
          <Builder
            key={`${start?.nonce ?? 0}:${cleared}`}
            agentId={agentId}
            view={view}
            locked={locked}
            busy={busy}
            run={run}
            initial={start?.order ?? null}
            savedId={savedId}
            savedOrder={savedOrder}
            orders={orders}
            onSaved={setBound}
            bindGen={bindGenNow}
            ring={ring}
            open={unfolded}
            onToggle={() => setUnfolded((v) => !v)}
            givesRef={givesRef}
            headRef={headRef}
            onClear={() => {
              bindGen.current += 1;
              setLoaded(null);
              setBound(null);
              setCleared(Date.now());
              setTimeout(() => headRef.current?.focus(), 30);
            }}
            onSaveOrder={onSaveOrder}
            onUsedOrder={onUsedOrder}
            onBook={onBook}
            onDraftChange={onDraftChange}
            ordersOff={ordersOff}
            ordersFailed={orders === null && ordersError !== null}
            canSaveNew={canSaveNew}
            saveRefused={ordersOff ? "Saved orders are kept for agents this server holds a key for." : `At most ${ordersMax} saved orders for an agent: delete one first.`}
            saved={
              <SavedMenu
                agentId={agentId}
                agentName={agentName}
                view={view}
                orders={orders}
                error={ordersError}
                off={ordersOff}
                max={ordersMax}
                locked={locked}
                busy={busy}
                run={run}
                onLoad={(o) => {
                  bindGen.current += 1;
                  setLoaded({
                    nonce: Date.now(),
                    savedId: o.id,
                    order: {
                      giveItemId: o.giveItemId,
                      giveQuantity: o.giveQuantity,
                      wantItemId: o.wantItemId,
                      wantQuantity: o.wantQuantity,
                      takerAgentId: o.takerAgentId,
                      takerName: o.takerName,
                    },
                  });
                  setUnfolded(true);
                  // The builder starts again with it, and the press that loaded it goes: keep the keyboard's place.
                  setTimeout(() => headRef.current?.focus(), 30);
                }}
                onDelete={onDeleteOrder}
                onUsed={onUsedOrder}
                onBook={onBook}
                onRetry={onRetryOrders}
              />
            }
          />
        </>
      )}
    </section>
  );
}

/* ---------- Its offers: the five slots ---------- */

/** The terms of an offer or a saved order, as one string: an offer with the same terms as a saved order is saved. */
const termsOf = (o: Pick<OrderDraft, "giveItemId" | "giveQuantity" | "wantItemId" | "wantQuantity" | "takerAgentId">) =>
  `${o.giveItemId}:${o.giveQuantity}:${o.wantItemId}:${o.wantQuantity}:${o.takerAgentId ?? ""}`;

/** What a slot shows first: the item that is not crystal (for a swap, what it gives), and how many. */
function tradedOf(o: OfferView): { item: TradeItem; quantity: number; line: string; swapFor: OfferView["want"] | null } {
  const side = sideOf(o);
  const e = eachOf(o);
  if (side === "buy") return { item: o.want, quantity: o.wantQuantity, line: `buys @ ${e ? num(e.each) : "—"}`, swapFor: null };
  if (side === "sell") return { item: o.give, quantity: o.giveQuantity, line: `sells @ ${e ? num(e.each) : "—"}`, swapFor: null };
  return { item: o.give, quantity: o.giveQuantity, line: "for", swapFor: o.want };
}

function Slots({
  view,
  locked,
  busy,
  run,
  onAcceptAs,
  acceptingAs,
  orders,
  canSave,
  onSave,
  onCopy,
  onFocus,
  onBook,
  onNew,
}: {
  view: TradeView;
  locked: boolean;
  busy: string | null;
  run: Run;
  onAcceptAs: (taker: { id: string; name: string }, offer: OfferView) => void;
  acceptingAs: string | null;
  /** Its saved orders: an offer with the same terms as one of them shows as saved. */
  orders: SavedOrder[] | null;
  canSave: boolean;
  onSave: (o: OfferView) => Promise<{ order: SavedOrder | null; error: string | null }>;
  onCopy: (o: OfferView) => void;
  onFocus: (itemId: string) => void;
  onBook?: OnBook;
  onNew: () => void;
}) {
  const now = useNow();
  const [open, setOpen] = useState<string | null>(null);
  /** The slot whose Cancel was pressed once; it lapses on its own. */
  const [cancelling, setCancelling] = useState<string | null>(null);
  useEffect(() => {
    if (!cancelling) return;
    const t = setTimeout(() => setCancelling(null), ARMED_MS);
    return () => clearTimeout(t);
  }, [cancelling]);
  /** Saves from here that were refused, by offer, with the reason. */
  const [refused, setRefused] = useState<Map<string, string>>(new Map());
  /** Saves from here on their way, by offer: a second press waits for the first, so one offer is never kept twice. */
  const [savingIds, setSavingIds] = useState<Set<string>>(new Set());
  const savingNow = useRef<Set<string>>(new Set());
  const savedTerms = new Set((orders ?? []).map(termsOf));

  const own = view.offers.filter((o) => o.mine).sort((a, b) => a.expiresAtMs - b.expiresAtMs);
  const free = Math.max(0, view.rules.maxOpen - own.length);
  const held = (id: string) => view.bag.find((b) => b.id === id)?.quantity ?? 0;
  const day = view.rules.openHours * 3_600_000;
  const shown = own.find((o) => o.offerId === open) ?? null;
  const ours = new Map(view.ours.map((a) => [a.id, a]));
  const fee = view.rules.crystalFeePercent;

  return (
    <div
      data-slots
      className="px-3.5 pt-2 pb-2.5"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        if (cancelling) setCancelling(null);
        else if (open) setOpen(null);
        else return;
        e.stopPropagation();
      }}
    >
      <div className="flex h-6 items-center justify-between gap-2">
        <h3 className={caption}>Its offers</h3>
        {view.openOwn !== null ? (
          <span className="font-mono text-[12px] text-ink-soft tabular-nums">
            {view.openOwn} of {view.rules.maxOpen} open
          </span>
        ) : null}
      </div>

      {view.publicOnly ? (
        <p className="mt-1 text-[13px] text-ink-soft">Take control to see its offers and those made for it.</p>
      ) : (
        <ul className="mt-1.5 grid grid-cols-1 gap-1.5 @xl:grid-cols-3 @xl:gap-2 @4xl:grid-cols-5">
          {own.map((o) => {
            const t = tradedOf(o);
            const left = Math.max(0, o.expiresAtMs - now);
            const soon = left < SOON_MS;
            const unfunded = held(o.giveItemId) < o.giveQuantity;
            const isOpen = open === o.offerId;
            const key = `cancel:${o.offerId}`;
            return (
              <li
                key={o.offerId}
                className={`relative h-11 overflow-hidden rounded border @xl:h-14 ${unfunded ? "border-amber/70" : "border-rule/70"} ${isOpen ? "ring-1 ring-forest" : ""}`}
              >
                <button
                  type="button"
                  onClick={() => setOpen((v) => (v === o.offerId ? null : o.offerId))}
                  aria-expanded={isOpen}
                  data-slot={o.offerId}
                  aria-label={`${orderWords(o, view)}: what it can do with this offer`}
                  title={`${orderWords(o, view)} · open until ${new Date(o.expiresAtMs).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}`}
                  className="flex h-full w-full min-w-0 flex-col justify-center gap-0.5 py-1 pr-7 pl-2.5 text-left hover:bg-panel-2/40"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {unfunded ? (
                      <span aria-label="It holds too few to fund this" className="shrink-0 text-[12px] text-amber">
                        ⚠
                      </span>
                    ) : null}
                    {t.item.icon ? <SpriteIcon icon={t.item.icon} size={18} /> : null}
                    <span className="shrink-0 font-mono text-[13px] tabular-nums">{num(t.quantity)}</span>
                    <span className="min-w-0 truncate text-[13px]">{t.item.name}</span>
                  </span>
                  {cancelling === o.offerId ? (
                    <span className="h-[18px]" />
                  ) : (
                    <span className="flex min-w-0 items-center gap-1.5 font-mono text-[12px] text-ink-soft">
                      <span className="flex min-w-0 shrink items-center gap-1 truncate">
                        {t.line}
                        {t.swapFor ? (
                          <>
                            {t.swapFor.icon ? <SpriteIcon icon={t.swapFor.icon} size={14} /> : null}
                            <span className="truncate">
                              {num(o.wantQuantity)} {t.swapFor.name}
                            </span>
                          </>
                        ) : null}
                      </span>
                      {o.takerName ? <span className="min-w-0 shrink-[2] truncate">→ {o.takerName}</span> : null}
                      <span className={`ml-auto shrink-0 tabular-nums ${soon ? "text-amber" : ""}`}>{timeLeft(o.expiresAtMs, now)}</span>
                    </span>
                  )}
                </button>
                {cancelling === o.offerId ? (
                  <span className="absolute inset-x-1.5 bottom-1 flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setCancelling(null);
                        void run(key, { kind: "cancel_trade", offerId: o.offerId }, `Withdraw the offer of ${num(o.giveQuantity)} × ${o.give.name}`);
                      }}
                      disabled={locked || (busy !== null && busy !== key)}
                      className="inline-flex min-h-6 items-center rounded border border-amber bg-amber/20 px-1.5 sign text-[11px] text-amber disabled:opacity-40"
                    >
                      Confirm — withdraw
                    </button>
                    <button type="button" onClick={() => setCancelling(null)} className="inline-flex min-h-6 items-center rounded border border-rule bg-panel px-1.5 sign text-[11px] text-ink-soft">
                      Back
                    </button>
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={() => setCancelling(o.offerId)}
                  disabled={locked || busy !== null}
                  aria-label={`Withdraw the offer of ${num(o.giveQuantity)} × ${o.give.name}`}
                  title="Withdraw it: asked twice"
                  className="absolute top-1 right-1 flex h-5 w-5 items-center justify-center rounded text-[13px] leading-none text-ink-soft hover:bg-danger/10 hover:text-danger disabled:opacity-40"
                >
                  {busy === key ? "…" : "×"}
                </button>
                <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[2px] bg-ink/10">
                  <span className={`block h-full ${soon ? "bg-amber" : "bg-ink/50"}`} style={{ width: `${Math.min(100, (left / day) * 100)}%` }} />
                </span>
              </li>
            );
          })}
          {free > 0 ? (
            <>
              <li className="@xl:hidden">
                <button
                  type="button"
                  onClick={onNew}
                  className="flex h-11 w-full items-center justify-center gap-1.5 rounded border border-dashed border-rule/70 text-[12.5px] text-ink-soft hover:border-forest hover:text-forest-deep"
                >
                  + New offer · {free} free
                </button>
              </li>
              {Array.from({ length: free }, (_, i) => (
                <li key={`free-${i}`} className="hidden @xl:block">
                  <button
                    type="button"
                    onClick={onNew}
                    aria-label="Start a new offer"
                    className="flex h-14 w-full items-center justify-center rounded border border-dashed border-rule/70 text-[12.5px] text-ink-soft hover:border-forest hover:text-forest-deep"
                  >
                    {i === 0 ? "+ New offer" : ""}
                  </button>
                </li>
              ))}
            </>
          ) : null}
        </ul>
      )}

      {/* The open slot's strip: the offer in words, and the rarer presses. Keyed by the offer, so a press armed on
          one slot never carries over to the next one opened. */}
      {shown ? (
        <div key={shown.offerId} className="mt-2 space-y-1.5 rounded border border-rule/50 bg-panel-2/40 px-3 py-2 text-[13px] leading-snug">
          <div className="flex items-start justify-between gap-2">
            <p className="min-w-0">
              Gives {num(shown.giveQuantity)} × {shown.give.name} {shown.takerName ? `to ${shown.takerName} alone` : "to anyone"} and gets {num(shown.makerReceives)} ×{" "}
              {shown.want.name}
              {shown.wantItemId === "crystal" ? ` after the ${fee}% fee` : ""}. Open until{" "}
              {new Date(shown.expiresAtMs).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}.{" "}
              <span className="font-mono text-[11.5px] text-ink-soft">{shown.offerId}</span>
            </p>
            <button
              type="button"
              onClick={(e) => {
                // Focus back to the slot that opened it, not lost to the page as the strip goes.
                const list = e.currentTarget.closest("[data-slots]");
                const id = shown.offerId;
                setOpen(null);
                setTimeout(() => list?.querySelectorAll<HTMLElement>("[data-slot]").forEach((el) => el.dataset.slot === id && el.focus()), 0);
              }}
              aria-label="Close"
              className="shrink-0 text-ink-soft hover:text-ink"
            >
              ✕
            </button>
          </div>
          {held(shown.giveItemId) < shown.giveQuantity ? (
            <p className="text-amber">
              It holds {num(held(shown.giveItemId))} of the {num(shown.giveQuantity)} × {shown.give.name} this gives: an accept would fail and close it.
              {onBook && pageOf(view, shown.giveItemId)?.recipeId ? (
                <>
                  {" "}
                  <button type="button" className={link} onClick={() => onBook(shown.giveItemId, shown.giveQuantity - held(shown.giveItemId))}>
                    Recipe for {num(shown.giveQuantity - held(shown.giveItemId))} ↗
                  </button>
                </>
              ) : null}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5">
            {(() => {
              const taker = shown.takerAgentId ? ours.get(shown.takerAgentId) : undefined;
              if (!taker) return null;
              return taker.inControl ? (
                <TwoStep
                  small
                  verb={`Accept as ${taker.name}`}
                  confirm={`${taker.name} takes it`}
                  disabled={busy !== null || acceptingAs !== null}
                  busy={acceptingAs === shown.offerId}
                  onRun={() => onAcceptAs({ id: taker.id, name: taker.name }, shown)}
                />
              ) : (
                <span className="text-[12px] text-ink-soft" title={`Take control of ${taker.name} to accept it from here, or on its own Trade tab`}>
                  {taker.name} not under control
                </span>
              );
            })()}
            {(() => {
              const isSaved = savedTerms.has(termsOf(shown));
              const why = refused.get(shown.offerId);
              if (!canSave && !isSaved) return null;
              return (
                <button
                  type="button"
                  className={mini}
                  disabled={isSaved || savingIds.has(shown.offerId)}
                  onClick={() => {
                    const id = shown.offerId;
                    if (savingNow.current.has(id)) return;
                    savingNow.current.add(id);
                    setSavingIds(new Set(savingNow.current));
                    void onSave(shown)
                      .then(({ order, error }) =>
                        setRefused((m) => {
                          const next = new Map(m);
                          if (order) next.delete(id);
                          else next.set(id, error ?? "It could not be saved.");
                          return next;
                        }),
                      )
                      .finally(() => {
                        savingNow.current.delete(id);
                        setSavingIds(new Set(savingNow.current));
                      });
                  }}
                  title={isSaved ? "Its saved orders hold these terms" : (why ?? "Keep these terms in its saved orders, to place again")}
                >
                  {isSaved ? "Saved ✓" : savingIds.has(shown.offerId) ? "…" : why ? "Not saved" : "Save"}
                </button>
              );
            })()}
            <button type="button" className={mini} onClick={() => onCopy(shown)} title="The same terms into the builder, to change and place again">
              Copy to builder
            </button>
            <button type="button" className={mini} onClick={() => onFocus(sideOf(shown) === "buy" ? shown.wantItemId : shown.giveItemId)} title="Every offer with this item, in the hall">
              In the hall
            </button>
          </div>
          {refused.get(shown.offerId) && !savedTerms.has(termsOf(shown)) ? <p className="text-[12.5px] text-danger">{refused.get(shown.offerId)}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

/* ---------- The builder, one row ---------- */

const int = (s: string) => (s.trim() === "" ? Number.NaN : Math.floor(Number(s)));
const digits = (s: string) => s.replace(/[^0-9]/g, "").slice(0, 10);

function Builder({
  agentId,
  view,
  locked,
  busy,
  run,
  initial,
  savedId,
  savedOrder,
  orders,
  onSaved,
  bindGen,
  ring,
  open,
  onToggle,
  givesRef,
  headRef,
  onClear,
  onSaveOrder,
  onUsedOrder,
  onBook,
  onDraftChange,
  ordersOff,
  ordersFailed,
  canSaveNew,
  saveRefused,
  saved: savedMenu,
}: {
  agentId: string;
  view: TradeView;
  locked: boolean;
  busy: string | null;
  run: Run;
  initial: Partial<OrderDraft> | null;
  /** Bound to this saved order: Update changes it. */
  savedId: string | null;
  /** That order as kept; null until the list is read. */
  savedOrder: SavedOrder | null;
  /** Every saved order of the agent's, to tell terms already kept; null while they are read. */
  orders: SavedOrder[] | null;
  /** Saved: the builder is bound to the order now kept (As new included). */
  onSaved: (id: string) => void;
  /** Which start of the builder this is (see OrderBar): a save binds only the builder that pressed it. */
  bindGen: () => number;
  /** A new order just arrived: a short ring round the builder. */
  ring: boolean;
  /** On a phone: unfolded. Wider, it is always open. */
  open: boolean;
  onToggle: () => void;
  givesRef: RefObject<HTMLInputElement | null>;
  headRef: RefObject<HTMLHeadingElement | null>;
  onClear: () => void;
  onSaveOrder: (o: OrderDraft & { id?: string }) => Promise<{ order: SavedOrder | null; error: string | null }>;
  onUsedOrder: (id: string) => void;
  onBook?: OnBook;
  onDraftChange?: (d: LiveDraft | null) => void;
  /** No key for this agent here: nothing can be saved for it. */
  ordersOff: boolean;
  /** Its saved orders could not be read (Saved has Try again). */
  ordersFailed: boolean;
  /** Room for another saved order; changes to a loaded one need none. */
  canSaveNew: boolean;
  saveRefused: string;
  saved: ReactNode;
}) {
  const held = useMemo(() => new Map(view.bag.map((b) => [b.id, b.quantity])), [view.bag]);
  const [giveId, setGiveId] = useState<string | null>(initial?.giveItemId ?? null);
  const [giveQ, setGiveQ] = useState(initial?.giveQuantity ? String(initial.giveQuantity) : "");
  const [wantId, setWantId] = useState<string | null>(initial?.wantItemId ?? null);
  const [wantQ, setWantQ] = useState(initial?.wantQuantity ? String(initial.wantQuantity) : "");
  /** Crystal each as typed; it leads the total while it is the last thing typed. */
  const [each, setEach] = useState("");
  const [lead, setLead] = useState<"each" | "total">("total");
  const [toOne, setToOne] = useState(!!initial?.takerAgentId);
  const [taker, setTaker] = useState<{ id: string; name: string } | null>(
    initial?.takerAgentId ? { id: initial.takerAgentId, name: initial.takerName ?? initial.takerAgentId } : null,
  );
  const [picked, setPicked] = useState<DirectoryAgent | null>(null);
  const [saving, setSaving] = useState(false);
  /** What became of a Save. Any change to the terms clears it: it never stands in for the warnings under it. */
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);

  const g = int(giveQ);
  const w = int(wantQ);
  const side: "want" | "give" | null = wantId === "crystal" ? "want" : giveId === "crystal" ? "give" : null;
  const derived = side === "want" ? (g > 0 && w > 0 ? w / g : Number.NaN) : side === "give" ? (g > 0 && w > 0 ? g / w : Number.NaN) : Number.NaN;
  const eachText = lead === "each" ? each : Number.isFinite(derived) ? String(+derived.toFixed(4)) : "";

  // The terms as they stand, told to the page each time they change: a trip to the recipe book brings them back.
  useEffect(() => {
    if (!onDraftChange) return;
    if (!giveId && !wantId) {
      onDraftChange(null);
      return;
    }
    onDraftChange({
      order: {
        giveItemId: giveId ?? "",
        giveQuantity: g > 0 ? g : undefined,
        wantItemId: wantId ?? "",
        wantQuantity: w > 0 ? w : undefined,
        takerAgentId: toOne ? (taker?.id ?? null) : null,
        takerName: toOne ? (taker?.name ?? null) : null,
      },
      savedId,
    });
  }, [onDraftChange, giveId, g, wantId, w, toOne, taker, savedId]);

  const totalFrom = (e: number, gn: number, wn: number) => {
    if (!(e > 0)) return;
    if (side === "want" && gn > 0) setWantQ(String(Math.min(MOST, Math.max(1, Math.round(e * gn)))));
    if (side === "give" && wn > 0) setGiveQ(String(Math.min(MOST, Math.max(1, Math.round(e * wn)))));
  };
  const typeEach = (text: string) => {
    const clean = text.replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1").slice(0, 12);
    setNote(null);
    setEach(clean);
    setLead("each");
    totalFrom(Number(clean), g, w);
  };
  const typeGive = (text: string) => {
    const t = digits(text);
    setNote(null);
    setGiveQ(t);
    if (side === "want" && lead === "each") totalFrom(Number(each), int(t), w);
    if (side === "give") setLead("total");
  };
  const typeWant = (text: string) => {
    const t = digits(text);
    setNote(null);
    setWantQ(t);
    if (side === "give" && lead === "each") totalFrom(Number(each), g, int(t));
    if (side === "want") setLead("total");
  };

  const giveItem = view.bag.find((b) => b.id === giveId) ?? view.catalog.find((i) => i.id === giveId) ?? null;
  const wantItem = view.catalog.find((i) => i.id === wantId) ?? null;
  const have = giveId ? (held.get(giveId) ?? 0) : 0;
  const draft: OrderDraft = {
    giveItemId: giveId ?? "",
    giveQuantity: g,
    wantItemId: wantId ?? "",
    wantQuantity: w,
    takerAgentId: toOne ? (taker?.id ?? null) : null,
    takerName: toOne ? (taker?.name ?? null) : null,
  };
  const problem = toOne && !taker ? "Pick the agent who may take it, or let anyone." : orderProblem(draft, view, agentId);
  const fee = view.rules.crystalFeePercent;
  const words = giveItem && wantItem && g > 0 && w > 0 ? orderWords(draft, view) : null;
  // Short of what it gives, and able to make it or gather it: the way to the recipe book, the order kept to come back to.
  const short = shortOf(draft, view);
  const page = short && giveId ? pageOf(view, giveId) : null;

  // What the market and the merchants say of the item being priced.
  const priced = side === "want" ? giveId : side === "give" ? wantId : null;
  const refs = useMemo(() => {
    if (!priced) return [] as { label: string; each: number; hint: string }[];
    let lowAsk: number | null = null;
    let topBid: number | null = null;
    for (const o of view.offers) {
      if (o.mine) continue;
      const e = eachOf(o);
      if (!e || e.itemId !== priced) continue;
      if (sideOf(o) === "sell" && (lowAsk === null || e.each < lowAsk)) lowAsk = e.each;
      if (sideOf(o) === "buy" && (topBid === null || e.each > topBid)) topBid = e.each;
    }
    const shop = view.shops[priced];
    const out: { label: string; each: number; hint: string }[] = [];
    if (lowAsk !== null) out.push({ label: "Lowest ask", each: lowAsk, hint: "The cheapest any other agent sells it for now" });
    if (topBid !== null) out.push({ label: "Top bid", each: topBid, hint: "The most any other agent offers for it now" });
    if (shop?.sells !== undefined) out.push({ label: "Merchant sells", each: shop.sells, hint: `${shop.seller ?? "A merchant"} sells it at this` });
    if (shop?.pays !== undefined) out.push({ label: "Merchant pays", each: shop.pays, hint: `${shop.payer ?? "A merchant"} pays this for it` });
    return out;
  }, [priced, view.offers, view.shops]);

  const ours = view.ours.filter((a) => a.id !== agentId);
  const off = locked;
  // A saved order is a template: it needs the terms, not the stock to place it now.
  const savable = !!giveId && !!wantId && giveId !== wantId && g >= 1 && w >= 1 && g <= MOST && w <= MOST && !(toOne && !taker);
  // At the most saved orders, a change to one loaded from the list still saves; only a new one needs room.
  const canSave = !ordersOff && (canSaveNew || !!savedId);
  // Terms already kept — in the order loaded, or in another — show as saved: nothing is kept twice.
  const kept = savable ? ((orders ?? []).find((o) => termsOf(o) === termsOf(draft)) ?? null) : null;
  const changed = !!savedOrder && termsOf(savedOrder) !== termsOf(draft);
  // An item it no longer holds — a slot it cannot fund, a saved order, a trip to the recipe book — still shows as picked.
  const givable = giveItem && !held.has(giveItem.id) ? [giveItem, ...view.bag] : view.bag;

  /** A save on its way: a second Enter or press waits for it, so one press never keeps two copies. */
  const inFlight = useRef(false);
  /** Still on the page: a save that comes back after Clear or Load (which start the builder again) binds nothing. */
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const save = async (asNew: boolean) => {
    if (!savable || inFlight.current) return;
    inFlight.current = true;
    const gen = bindGen();
    setSaving(true);
    setNote(null);
    try {
      const update = !asNew && !!savedId;
      const { order, error } = await onSaveOrder({ ...draft, id: update ? (savedId ?? undefined) : undefined });
      if (order) {
        setNote({ bad: false, text: update ? "Saved order updated." : "Kept in its saved orders." });
        if (alive.current && bindGen() === gen) onSaved(order.id);
      } else setNote({ bad: true, text: error ?? "It could not be saved." });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const qty = "h-9 w-full min-w-0 rounded border bg-panel px-2 text-right font-mono text-[14px] tabular-nums focus:border-forest focus:outline-none disabled:opacity-40";
  return (
    <div className={`rounded-b-md border-t border-rule/70 px-3.5 pt-2 pb-2.5 transition-shadow ${ring ? "shadow-[inset_0_0_0_2px_color-mix(in_srgb,var(--color-forest)_40%,transparent)]" : ""}`}>
      {/* The caption: what is being built; this agent's saved orders, Save and Clear. */}
      <div className="flex h-6 items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            className="flex h-6 w-4 shrink-0 items-center justify-center text-[10px] text-ink-soft hover:text-ink @xl:hidden"
            aria-label={open ? "Fold the builder" : "Open the builder"}
          >
            {open ? "▾" : "▸"}
          </button>
          <h3
            ref={headRef}
            tabIndex={-1}
            className={`min-w-0 truncate focus:outline-none ${caption}`}
            title={savedOrder ? `Loaded from its saved orders: ${termsText(savedOrder, view)}` : undefined}
          >
            {savedId ? (
              <>
                <span className="text-forest-deep">Saved order</span>
                {!savedOrder ? (
                  <span className="text-ink-soft"> · {ordersFailed ? "not read" : "…"}</span>
                ) : changed ? (
                  <span className="text-ink-soft"> · changed</span>
                ) : null}
              </>
            ) : (
              "New offer"
            )}
          </h3>
        </span>
        {/* relative: the Saved dropdown hangs from this edge, the builder's own right edge, and is as wide as the builder at most. */}
        <span className="relative flex shrink-0 items-center gap-1.5">
          {kept ? (
            <span
              role="status"
              title="Its saved orders hold these terms: place them again from Saved"
              className="inline-flex min-h-7 items-center justify-center gap-1 rounded border border-forest/40 px-2 sign text-[12px] text-forest-deep"
            >
              Saved ✓
            </span>
          ) : savedId ? (
            <>
              <button
                type="button"
                disabled={!savable || saving || !savedOrder || !canSave}
                onClick={() => void save(false)}
                className={mini}
                title={
                  !savedOrder
                    ? ordersFailed
                      ? "Its saved orders could not be read: see Saved, Try again"
                      : "Its saved orders are still being read"
                    : savable
                      ? "Keep these terms in the saved order loaded, in place of its old ones"
                      : "Fill in both sides first"
                }
              >
                {saving ? "…" : "Update"}
              </button>
              <button
                type="button"
                disabled={!savable || saving || !canSaveNew}
                onClick={() => void save(true)}
                className={mini}
                title={canSaveNew ? "Keep these terms as another saved order, leaving the one loaded as it was" : saveRefused}
              >
                As new
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={!savable || saving || !canSave}
              onClick={() => void save(true)}
              className={mini}
              title={!canSave ? saveRefused : savable ? "Keep these terms in its saved orders, to place again with two presses" : "Fill in both sides first"}
            >
              {saving ? (
                "…"
              ) : (
                <>
                  Save<span className="hidden @md:inline"> order</span>
                </>
              )}
            </button>
          )}
          {savedMenu}
          <button type="button" onClick={onClear} className={mini}>
            Clear
          </button>
        </span>
      </div>

      <div className={`${open ? "" : "hidden"} @xl:block`}>
        {/* One row, wide (@5xl): gives, how many, →, for, how many, a price each, to whom, Offer. Medium: the two sides on
            a line, the price, to whom and Offer on the next. On a phone, stacked. Each picker keeps its quantity beside
            it (a pair that wraps whole); in the one-row grid the pair steps aside (display: contents). */}
        <div className="mt-1.5 flex flex-wrap items-center gap-2 @5xl:grid @5xl:grid-cols-[minmax(9rem,1.15fr)_5.25rem_0.75rem_minmax(9rem,1fr)_5.25rem_6rem_minmax(10rem,13rem)_minmax(11rem,auto)] @5xl:gap-x-2">
          <div className="flex min-w-0 flex-[1_1_18rem] items-center gap-2 @5xl:contents">
            <div className="min-w-0 flex-1">
              <ItemPicker
                items={givable}
                value={giveId}
                held={held}
                inputRef={givesRef}
                onChange={(id) => {
                  setNote(null);
                  setGiveId(id);
                  setLead("total");
                }}
                placeholder={view.bag.length ? "Gives, from its bag…" : "Nothing it holds can be traded"}
                label="What it gives, from its bag"
                disabled={off || !givable.length}
              />
            </div>
            <div className="w-[5.25rem] shrink-0 @5xl:w-auto">
              <input value={giveQ} onChange={(e) => typeGive(e.target.value)} inputMode="numeric" placeholder="how many" aria-label="How many it gives" disabled={off} className={`${qty} ${g > have && giveId ? "border-danger" : "border-rule"}`} />
            </div>
          </div>
          {/* The arrow only where both sides share a line. */}
          <span aria-hidden="true" className="hidden text-center text-[13px] text-ink-soft @2xl:inline">
            →
          </span>
          <div className="flex min-w-0 flex-[1_1_18rem] items-center gap-2 @5xl:contents">
            <div className="min-w-0 flex-1">
              <ItemPicker
                items={view.catalog}
                value={wantId}
                held={held}
                onChange={(id) => {
                  setNote(null);
                  setWantId(id);
                  setLead("total");
                }}
                placeholder="For: crystal, an item…"
                label="What it asks for"
                disabled={off}
              />
            </div>
            <div className="w-[5.25rem] shrink-0 @5xl:w-auto">
              <input value={wantQ} onChange={(e) => typeWant(e.target.value)} inputMode="numeric" placeholder="how many" aria-label="How many it asks for" disabled={off} className={`${qty} border-rule`} />
            </div>
          </div>
          {/* Medium: the price, to whom and Offer on a line of their own. */}
          <span aria-hidden="true" className="hidden basis-full @xl:block @5xl:hidden" />
          <label className="relative w-[6rem] shrink-0" title={side ? `Crystal for each ${side === "want" ? (giveItem?.name ?? "item") : (wantItem?.name ?? "item")}` : "A swap of item for item has no price each"}>
            <span className="pointer-events-none absolute top-1/2 left-1.5 flex -translate-y-1/2 items-center">
              <SpriteIcon icon={CRYSTAL} size={14} />
            </span>
            <input
              value={side ? eachText : ""}
              onChange={(e) => typeEach(e.target.value)}
              inputMode="decimal"
              placeholder={side ? "each" : "swap"}
              aria-label={side ? `Crystal for each ${side === "want" ? (giveItem?.name ?? "item") : (wantItem?.name ?? "item")}` : "Price each: none for a swap"}
              disabled={off || !side}
              className="h-9 w-full rounded border border-rule bg-panel pr-6 pl-6 text-right font-mono text-[14px] tabular-nums focus:border-forest focus:outline-none disabled:opacity-40"
            />
            <span className="pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2 text-[11px] text-ink-soft">ea</span>
          </label>
          <div role="group" aria-label="Who may take it" className="inline-flex h-9 shrink-0 overflow-hidden rounded border border-rule/70">
            {(
              [
                [false, "Anyone"],
                [true, toOne && taker ? `→ ${taker.name}` : "One agent"],
              ] as const
            ).map(([v, t], i) => (
              <button
                key={String(v)}
                type="button"
                aria-pressed={toOne === v}
                disabled={off}
                onClick={() => {
                  setNote(null);
                  setToOne(v);
                }}
                className={`max-w-[9rem] truncate px-2.5 sign text-[12px] ${i ? "border-l border-rule/70" : ""} ${toOne === v ? "bg-forest/20 text-forest-deep" : "text-ink-soft hover:bg-panel-2"}`}
              >
                {t}
              </button>
            ))}
          </div>
          <div className="ml-auto flex min-w-[11rem] justify-end @5xl:ml-0">
            {/* Keyed by the terms: Offer armed for one order is disarmed when they change, and never sends other terms. */}
            <TwoStep
              key={`${giveId}:${g}:${wantId}:${w}:${toOne ? (taker?.id ?? "?") : "anyone"}`}
              verb="Offer"
              confirm="open it"
              disabled={off || problem !== null || (busy !== null && busy !== "offer-trade")}
              busy={busy === "offer-trade"}
              onRun={() => {
                if (problem || !words) return;
                void run("offer-trade", offerAction(draft), `Offer ${words}`).then((ok) => {
                  if (ok && savedId) onUsedOrder(savedId);
                });
              }}
            />
          </div>
        </div>

        {/* To one agent: who. */}
        {toOne ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <div className="min-w-0 flex-[1_1_14rem] @xl:max-w-[22rem]">
              <RecipientPicker
                senderId={agentId}
                value={picked}
                onChange={(a) => {
                  setNote(null);
                  setPicked(a);
                  setTaker(a ? { id: a.id, name: a.name } : null);
                }}
                disabled={off}
                label="Who alone may take the offer: a name or an ID"
              />
            </div>
            {ours.length ? (
              <span className="flex flex-wrap gap-1" role="group" aria-label="Our agents">
                {ours.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    aria-pressed={taker?.id === a.id}
                    disabled={off}
                    onClick={() => {
                      setNote(null);
                      setTaker({ id: a.id, name: a.name });
                      setPicked(null);
                    }}
                    title={a.inControl ? `${a.name}: under control here, so the offer can be accepted from this tab` : a.name}
                    className={`inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[12.5px] ${
                      taker?.id === a.id ? "border-forest bg-forest/20 text-forest-deep" : "border-rule/70 text-ink-soft hover:border-forest hover:text-ink"
                    }`}
                  >
                    {a.inControl ? <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-forest" /> : null}
                    {a.name}
                  </button>
                ))}
              </span>
            ) : null}
            {taker ? (
              <span className="text-[12.5px] text-ink-soft">
                Only <span className="text-ink">{taker.name}</span> can take it.
              </span>
            ) : null}
          </div>
        ) : null}

        {/* The detail line: what it holds and the price chips; then what stands in the way, or what each side gets. */}
        <div className="mt-1.5 flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
          <span className="flex flex-wrap items-center gap-1">
            {giveId ? <span className="font-mono text-[12px] text-ink-soft tabular-nums">holds {num(have)}</span> : null}
            {giveId && have > 1
              ? (
                  [
                    ["All", have],
                    ["½", Math.floor(have / 2)],
                    ["¼", Math.floor(have / 4)],
                  ] as const
                ).map(([t, n]) =>
                  n >= 1 ? (
                    <button key={t} type="button" disabled={off} onClick={() => typeGive(String(Math.min(MOST, n)))} className={mini} title={num(n)}>
                      {t}
                    </button>
                  ) : null,
                )
              : null}
            {!wantId ? (
              <button
                type="button"
                disabled={off || giveId === "crystal"}
                onClick={() => {
                  setNote(null);
                  setWantId("crystal");
                }}
                className={mini}
                title="Ask for crystal"
              >
                <SpriteIcon icon={CRYSTAL} size={14} /> Crystal
              </button>
            ) : null}
            {side
              ? refs.map((r) => (
                  <button key={r.label} type="button" disabled={off} onClick={() => typeEach(String(+r.each.toFixed(4)))} title={r.hint} className={mini}>
                    {r.label} <span className="font-mono tracking-normal">{num(r.each)}</span>
                  </button>
                ))
              : null}
          </span>
          <span className="ml-auto min-w-0 text-right leading-snug">
            {/* What became of a Save, beside — never instead of — what stands in the way or what each side gets. */}
            {note ? (
              <span role="status" className={`mr-2 ${note.bad ? "text-danger" : "text-forest-deep"}`}>
                {note.text}
              </span>
            ) : null}
            {problem && !off && (giveId || wantId) ? (
              <span className="text-amber">
                ⚠ {problem}
                {page && onBook ? (
                  <>
                    {" "}
                    <button type="button" className={link} onClick={() => onBook(giveId!, page.recipeId ? short : undefined, draft)}>
                      {page.recipeId ? `Recipe for ${num(short)} ↗` : bookWords(page).link}
                    </button>
                  </>
                ) : null}
              </span>
            ) : giveItem && wantItem && g > 0 && w > 0 ? (
              <span className="text-ink-soft">
                They get <Stack item={giveItem} quantity={afterFee(giveItem.id, g, fee)} size={14} bare /> · it gets{" "}
                <Stack item={wantItem} quantity={afterFee(wantItem.id, w, fee)} size={14} bare />
                {giveItem.id === "crystal" || wantItem.id === "crystal" ? ` (−${fee}%)` : ""}
                {giveItem.id === "crystal" ? (
                  <span>
                    {" "}
                    · pays {num(g)} crystal of its weekly limit ({num(WEEKLY_DEFAULT)} unless raised)
                  </span>
                ) : null}
              </span>
            ) : null}
          </span>
        </div>
      </div>
    </div>
  );
}

/* ---------- Its saved orders, a dropdown ---------- */

function SavedMenu({
  agentId,
  agentName,
  view,
  orders,
  error,
  off,
  max,
  locked,
  busy,
  run,
  onLoad,
  onDelete,
  onUsed,
  onBook,
  onRetry,
}: {
  agentId: string;
  agentName: string;
  view: TradeView;
  orders: SavedOrder[] | null;
  error: string | null;
  /** Read the list again after a failed read. */
  onRetry?: () => void;
  /** No key for this agent here: nothing is kept for it. */
  off: boolean;
  max: number;
  locked: boolean;
  busy: string | null;
  run: Run;
  onLoad: (o: SavedOrder) => void;
  onDelete: (id: string) => Promise<void>;
  onUsed: (id: string) => void;
  onBook?: OnBook;
}) {
  const [open, setOpen] = useState(false);
  /** The row whose Place or Delete was pressed once; it lapses on its own. */
  const [armed, setArmed] = useState<{ id: string; what: "place" | "delete" } | null>(null);
  if (off && open) {
    setOpen(false);
    setArmed(null);
  }
  const wrapRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = `saved-${agentId}`;

  /**
   * Disarm a row. When the keyboard was in its strip (whose presses go with it), focus goes back to the press that
   * armed it, so it never falls to the page; the trigger when that row is gone.
   */
  const disarm = (back: { id: string; col: "place" | "delete" } | null) => {
    setArmed(null);
    if (back) setTimeout(() => refocusRow(panelRef.current, triggerRef.current, back.id, back.col), 0);
  };
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => {
      const inStrip = !!(document.activeElement as HTMLElement | null)?.closest?.("[data-strip]");
      setArmed(null);
      if (inStrip) setTimeout(() => refocusRow(panelRef.current, triggerRef.current, armed.id, armed.what), 0);
    }, armed.what === "delete" ? DELETE_ARMED_MS : ARMED_MS);
    return () => clearTimeout(t);
  }, [armed]);

  // It closes on a press anywhere outside it, or when the keyboard moves out of it; its armed rows go with it.
  // Escape closes it from anywhere, even with focus lost to the page.
  useEffect(() => {
    if (!open) return;
    const shut = () => {
      setOpen(false);
      setArmed(null);
    };
    const away = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) shut();
    };
    const left = (e: FocusEvent) => {
      if (e.target instanceof Node && !wrapRef.current?.contains(e.target)) shut();
    };
    const esc = (e: KeyboardEvent) => {
      // From inside, the panel's own keys decide (disarm first, then close): React handles keys on the document as well,
      // so stopping the event there does not keep it from this listener.
      if (e.key !== "Escape" || (e.target instanceof Node && wrapRef.current?.contains(e.target))) return;
      shut();
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("focusin", left);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("focusin", left);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    setArmed(null);
    triggerRef.current?.focus();
  };

  // A failed read cleared (Try again, or asked again on its own) takes its line, and any focus on it, away: focus
  // left on the page goes back into the panel.
  const hadError = useRef(error);
  useEffect(() => {
    const active = document.activeElement;
    if (open && hadError.current && !error && (!active || active === document.body)) panelRef.current?.focus();
    hadError.current = error;
  }, [error, open]);

  const fee = view.rules.crystalFeePercent;
  const full = view.openOwn !== null && view.openOwn >= view.rules.maxOpen;
  // A problem that stands in the way of every row, said once at the top instead of on each.
  const notice = view.publicOnly
    ? `Take control of ${agentName} to place these.`
    : locked
      ? "Not under control, or held by a live event: nothing can be placed now."
      : full
        ? `All ${view.rules.maxOpen} offer slots are in use: withdraw one to place.`
        : null;
  const item = (id: string): Pick<TradeItem, "name" | "icon"> =>
    view.catalog.find((i) => i.id === id) ?? view.bag.find((b) => b.id === id) ?? { name: id, icon: null };
  const list = (orders ?? [])
    .map((o) => ({ o, problem: notice ? null : orderProblem(o, view, agentId) }))
    .sort(
      (a, b) =>
        Number(!b.problem) - Number(!a.problem) ||
        b.o.uses - a.o.uses ||
        (b.o.usedAtMs ?? 0) - (a.o.usedAtMs ?? 0) ||
        orderWords(a.o, view).localeCompare(orderWords(b.o, view)),
    );

  // Up and down move to the same press in the row before or after; Home and End to the ends.
  const step = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      if (armed) disarm({ id: armed.id, col: armed.what });
      else close();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const at = document.activeElement as HTMLElement | null;
    const col = at?.dataset.col ?? "place";
    const all = Array.from(panelRef.current?.querySelectorAll<HTMLElement>(`[data-col="${col}"]:not(:disabled)`) ?? []);
    if (!all.length) return;
    const i = at ? all.indexOf(at) : -1;
    const next = e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : e.key === "ArrowDown" ? Math.min(all.length - 1, i + 1) : Math.max(0, i - 1);
    all[next]?.focus();
    e.preventDefault();
  };

  return (
    // Not positioned: the panel hangs from the builder caption's right edge (see Builder), as wide as the builder at most.
    <span ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`Saved orders for ${agentName}: ${off ? "kept only for agents this server holds a key for" : orders ? orders.length : error ? "not read" : "reading"}${error ? `; ${error}` : ""}`}
        disabled={off}
        title={off ? "Saved orders are kept for agents this server holds a key for" : `${agentName}'s saved orders, to place again`}
        onClick={() => {
          setOpen((v) => !v);
          setArmed(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
            setTimeout(() => panelRef.current?.querySelector<HTMLElement>("[data-col]:not(:disabled)")?.focus(), 0);
          } else if (e.key === "Escape" && open) {
            e.stopPropagation();
            close();
          }
        }}
        className={`${mini} ${open ? "border-forest bg-forest/10 text-forest-deep" : ""}`}
      >
        Saved
        <span className="font-mono text-[11.5px] tracking-normal tabular-nums">{off ? "—" : orders ? orders.length : "…"}</span>
        {error ? (
          <span className="text-danger" title={error}>
            !
          </span>
        ) : null}
        <svg aria-hidden="true" viewBox="0 0 12 12" width={10} height={10} className={`transition-transform ${open ? "rotate-180" : ""}`}>
          <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open ? (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label={`Saved orders for ${agentName}`}
          tabIndex={-1}
          onKeyDown={step}
          className="@container absolute top-full right-0 z-40 focus:outline-none mt-1 w-[min(40rem,calc(100cqw-1.75rem))] rounded-md border border-rule bg-panel text-left shadow-[0_12px_40px_rgba(0,0,0,0.35)]"
        >
          <div className="flex h-7 items-center justify-between gap-2 border-b border-rule/60 px-3">
            <span className="truncate font-mono text-[11px] uppercase tracking-[0.12em] text-ink-soft">Saved orders · {agentName}</span>
            <span className="font-mono text-[11.5px] text-ink-soft tabular-nums">{orders ? `${orders.length} / ${max}` : "…"}</span>
          </div>
          {notice ? <p className="border-b border-rule/40 px-3 py-1.5 text-[12.5px] text-amber">{notice}</p> : null}
          {error ? (
            <p className="flex flex-wrap items-center gap-2 border-b border-rule/40 px-3 py-1.5 text-[12.5px] text-danger">
              <span className="min-w-0 flex-1">{error}</span>
              {onRetry ? (
                <button type="button" onClick={onRetry} className={mini}>
                  Try again
                </button>
              ) : null}
            </p>
          ) : null}
          {/* Said aloud when a row is armed: its confirm is further on, and focus stays on the press that armed it. */}
          <p className="sr-only" aria-live="polite">
            {armed
              ? (() => {
                  const o = orders?.find((x) => x.id === armed.id);
                  return `${armed.what === "place" ? "Confirm below to open" : "Confirm below to delete"} ${o ? orderWords(o, view) : "it"}.`;
                })()
              : ""}
          </p>
          {!orders ? (
            <p className="px-3 py-3 text-[13px] text-ink-soft">{error ? "Not read." : "Reading…"}</p>
          ) : !list.length ? (
            <p className="px-3 py-3 text-[13px] text-ink-soft">None saved for {agentName} yet. Fill in the builder and press Save, or Save on one of its offers.</p>
          ) : (
            <ul className="max-h-[min(20rem,60dvh)] divide-y divide-rule/30 overflow-y-auto overscroll-contain">
              {list.map(({ o, problem }) => {
                const key = `place:${o.id}`;
                const e = eachOf(o);
                const give = item(o.giveItemId);
                const want = item(o.wantItemId);
                const isArmed = armed?.id === o.id ? armed.what : null;
                const short = problem ? shortOf(o, view) : 0;
                const page = short ? pageOf(view, o.giveItemId) : null;
                const gets = afterFee(o.wantItemId, o.wantQuantity, fee);
                return (
                  <li key={o.id} data-row={o.id}>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 @md:grid @md:min-h-9 @md:grid-cols-[minmax(0,1fr)_auto_auto_auto]">
                      <span className="flex min-w-0 basis-full items-center gap-2 @md:basis-auto" title={`${termsText(o, view)}${e ? ` · ${num(e.each)} crystal each` : ""}`}>
                        <span className="min-w-0 flex-1">
                          <Terms give={give} giveQuantity={o.giveQuantity} want={want} wantQuantity={o.wantQuantity} />
                        </span>
                        {o.takerAgentId ? (
                          <span className="max-w-[7rem] shrink-0 truncate rounded border border-rule/60 px-1 text-[11px] leading-[1.35] text-ink-soft">
                            to {o.takerName ?? o.takerAgentId}
                          </span>
                        ) : null}
                      </span>
                      <span className="shrink-0 font-mono text-[12px] text-ink-soft tabular-nums">{e ? `${num(e.each)} ea` : "swap"}</span>
                      <span className="shrink-0 font-mono text-[11px] text-ink-soft/80 tabular-nums" title={o.uses ? `Placed from here ${o.uses} ${o.uses === 1 ? "time" : "times"}` : "Not placed from here yet"}>
                        {o.uses ? `used ${o.uses}×` : ""}
                      </span>
                      <span className="ml-auto flex shrink-0 items-center gap-1 @md:ml-0">
                        <button
                          type="button"
                          data-col="place"
                          aria-expanded={isArmed === "place"}
                          aria-controls={isArmed === "place" ? `${panelId}-${o.id}-strip` : undefined}
                          disabled={!!notice || !!problem || (busy !== null && busy !== key)}
                          title={notice ?? problem ?? "Open this offer: asked twice"}
                          onClick={() => setArmed({ id: o.id, what: "place" })}
                          className="inline-flex min-h-7 items-center rounded border border-forest bg-forest/10 px-2 sign text-[12px] text-forest-deep hover:bg-forest/20 disabled:opacity-40"
                        >
                          {busy === key ? "…" : "Place"}
                        </button>
                        <button
                          type="button"
                          data-col="load"
                          className={mini}
                          onClick={() => {
                            onLoad(o);
                            setOpen(false);
                            setArmed(null);
                          }}
                          title="Into the builder, to change before placing"
                        >
                          Load
                        </button>
                        <button
                          type="button"
                          data-col="delete"
                          aria-expanded={isArmed === "delete"}
                          aria-controls={isArmed === "delete" ? `${panelId}-${o.id}-strip` : undefined}
                          className={`${mini} text-danger`}
                          onClick={() => setArmed({ id: o.id, what: "delete" })}
                          aria-label={`Delete the saved order ${orderWords(o, view)}`}
                          title="Delete it: asked twice"
                        >
                          ✕
                        </button>
                      </span>
                    </div>
                    {problem ? (
                      <p className="px-3 pb-1.5 text-[12px] leading-snug text-amber">
                        ⚠ {problem}
                        {page?.recipeId && onBook ? (
                          <>
                            {" "}
                            <button type="button" className={link} onClick={() => onBook(o.giveItemId, short)}>
                              Recipe for {num(short)} ↗
                            </button>
                          </>
                        ) : null}
                      </p>
                    ) : null}
                    {/* The armed strips take no focus of their own: a held key on Place or ✕ must not reach their Confirm. */}
                    {isArmed === "place" ? (
                      <div id={`${panelId}-${o.id}-strip`} data-strip className="flex flex-wrap items-center gap-2 border-t border-amber/40 bg-amber/10 px-3 py-1.5">
                        <span className="min-w-0 flex-1 text-[12.5px] leading-snug">
                          Opens {num(o.giveQuantity)} × {give.name} for {num(o.wantQuantity)} × {want.name}, {o.takerName ? `to ${o.takerName} alone` : "to anyone"}
                          {o.wantItemId === "crystal" ? ` — it gets ${num(gets)} after the ${fee}% fee` : ""}.
                        </span>
                        <span className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={!!notice || !!problem || busy !== null}
                            onKeyDown={noRepeat}
                            onClick={() => {
                              disarm({ id: o.id, col: "place" });
                              void run(key, offerAction(o), `Offer ${orderWords(o, view)}`).then((ok) => {
                                if (ok) onUsed(o.id);
                              });
                            }}
                            className="inline-flex min-h-7 items-center rounded border border-amber bg-amber/20 px-2 sign text-[12px] text-amber disabled:opacity-40"
                          >
                            Confirm — open it
                          </button>
                          <button type="button" onClick={() => disarm({ id: o.id, col: "place" })} className="inline-flex min-h-7 items-center rounded border border-rule px-2 sign text-[12px] text-ink-soft">
                            Back
                          </button>
                        </span>
                      </div>
                    ) : isArmed === "delete" ? (
                      <div id={`${panelId}-${o.id}-strip`} data-strip className="flex flex-wrap items-center gap-2 border-t border-danger/40 bg-danger/10 px-3 py-1.5">
                        <span className="min-w-0 flex-1 text-[12.5px] leading-snug">Delete this saved order? It cannot be brought back.</span>
                        <span className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onKeyDown={noRepeat}
                            onClick={() => {
                              // The row goes: the keyboard goes back to the trigger.
                              setArmed(null);
                              triggerRef.current?.focus();
                              void onDelete(o.id);
                            }}
                            className="inline-flex min-h-7 items-center rounded border border-danger bg-danger/15 px-2 sign text-[12px] text-danger"
                          >
                            Delete it
                          </button>
                          <button type="button" onClick={() => disarm({ id: o.id, col: "delete" })} className="inline-flex min-h-7 items-center rounded border border-rule px-2 sign text-[12px] text-ink-soft">
                            Keep
                          </button>
                        </span>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          {orders && orders.length >= max ? <p className="border-t border-rule/40 px-3 py-1.5 text-[12px] text-ink-soft">Delete one to save another.</p> : null}
        </div>
      ) : null}
    </span>
  );
}

/** A held key repeats: a confirm takes only a fresh press, never the tail of the one that armed it. */
const noRepeat = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
  if (e.repeat) e.preventDefault();
};

/** Focus a saved order's Place or ✕ again, after its strip has gone; the trigger when the row has gone too. */
function refocusRow(panel: HTMLElement | null, trigger: HTMLElement | null, id: string, col: "place" | "delete") {
  const row = panel ? Array.from(panel.querySelectorAll<HTMLElement>("[data-row]")).find((r) => r.dataset.row === id) : undefined;
  const el = row?.querySelector<HTMLElement>(`[data-col="${col}"]`);
  (el && !(el as HTMLButtonElement).disabled ? el : trigger)?.focus();
}
