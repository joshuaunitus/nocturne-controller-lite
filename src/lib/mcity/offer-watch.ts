import "server-only";

import { BASE_URL, getRecentEvents, getStaticWorld } from "./client";
import { applyMarketChange, getPublicMarket, marketFeed, offerOf, type TradeOffer } from "./agent-trades";
import { resolveAgentName } from "./agent-names";
import { controllableAgentIds } from "./control";
import { FeedSocket } from "./feedsocket";
import { noteTrade } from "./itemlog";
import { noteTransaction, type OfferEnd } from "./ledger";
import { keptRecord } from "./persist";
import { shared } from "./shared";
import { titleCase } from "@/lib/text";

/**
 * Our agents' offers, followed to their end.
 *
 * The ledger had a line for an offer opened, withdrawn or accepted from here, and none when somebody else took
 * one: the bag's change came through, and the item log read it as "Sold", but the ledger never said the trade
 * had gone (2026-12-13: Data Chip, Street Bio Reactor and Power Cell offers, all taken overnight). The game's
 * public offer feed says it (docs: gameplay/agent-trades, "Follow the public market"): every public offer as it
 * opens, and every one removed with why — `accepted`, `cancelled`, `expired`, `maker_gone`, `maker_cannot_fund`.
 * One connection for the whole server, kept open while it runs: the market's changes are a few a minute.
 *
 * Only public offers are in the feed ("Named offers stay outside this feed"). An offer named for one of our own
 * agents and accepted from here is said by the accept (control.ts noteTradeDone → offerTaken); one named for
 * anyone else is not followed.
 *
 * The last change applied is kept on disk, and the feed picked up from it after a restart: the game replays up to
 * 1,024 changes (about five hours, at 2026-12-13's pace). Further back, it says `reset`, and the offers kept are
 * matched against a fresh read of the market — any gone from it ended unwatched, and say so.
 */

const WS_BASE = BASE_URL.replace(/^http/, "ws");
const RECONNECT_MS = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000];
/**
 * Nothing heard for this long: the connection is opened again from the last change. The market moved every half
 * minute or so in a quiet hour (sampled 2026-12-13), and a replay loses nothing, so a dead socket costs this much
 * delay at most.
 */
const QUIET_MS = 10 * 60_000;
/** Ends kept to say each once, this long: a feed replayed after a restart repeats the last few. */
const ENDED_KEPT_MS = 3 * 24 * 3_600_000;
/** How long the feed's word on an offer waits for an accept of it sent from here to settle. */
const ACCEPT_SETTLE_MS = 30_000;
/** Which agents are ours is asked again after this long. */
const OURS_FRESH_MS = 5 * 60_000;

/** The game's word for why an offer was removed, as this side says it. */
const ENDS: Record<string, OfferEnd> = {
  accepted: "taken",
  cancelled: "withdrawn",
  expired: "expired",
  maker_cannot_fund: "unfunded",
  maker_gone: "closed",
};

interface WatchState {
  /** The last change applied; null to start from a fresh read of the market. */
  revision: string | null;
  /** Our agents' public offers open, by id. */
  open: Record<string, TradeOffer>;
  /** Offers whose end has its line, by id, with when: each said once. */
  ended: Record<string, number>;
}

const kept = keptRecord<WatchState>("offer-watch");
const state = (): WatchState => {
  let s = kept.get("state");
  if (!s) {
    s = { revision: null, open: {}, ended: {} };
    kept.set("state", s);
  }
  return s;
};
const save = () => kept.set("state", state());

const watch = shared("offer-watch", () => ({
  started: false,
  ws: null as FeedSocket | null,
  /** A connection being set up: the seed it may need is read once. */
  connecting: false,
  /** Connections tried in a row without one opening: the wait before the next. */
  tries: 0,
  lastHeardMs: 0,
  retry: null as ReturnType<typeof setTimeout> | null,
  timer: null as ReturnType<typeof setInterval> | null,
  ours: { atMs: 0, ids: new Set<string>() },
  /** Accepts sent from here and still under way, by offer id. */
  accepting: new Map<string, Promise<void>>(),
  /** Offers withdrawn from here whose withdrawal was not seen done: the feed's word on them is ours. */
  withdrawing: new Set<string>(),
  /** Every public offer removed lately, anyone's, with the game's reason: an accept with no terms to go by is confirmed by it. */
  removed: new Map<string, { reason: string; atMs: number }>(),
}));

/** How long, and how many, removals are kept for `removedLately`. */
const REMOVED_KEPT_MS = 10 * 60_000;
const REMOVED_KEPT = 2_000;

/**
 * The game's reason a public offer was removed, if the feed said so in the last ten minutes ("accepted",
 * "cancelled", …); null otherwise, or when the feed is not followed. Named offers are never in it.
 */
export function removedLately(offerId: string): string | null {
  const r = watch.removed?.get(offerId);
  return r && Date.now() - r.atMs < REMOVED_KEPT_MS ? r.reason : null;
}

/**
 * What the connection's listeners call, put back every time this file is loaded: the socket outlives an edit in
 * dev, and with the work looked up here an edit reaches it without a restart.
 */
const hooks = shared("offer-watch-hooks", () => ({ message: null as ((data: string) => void) | null, closed: null as ((ws: FeedSocket) => void) | null }));

async function oursNow(): Promise<Set<string>> {
  if (Date.now() - watch.ours.atMs > OURS_FRESH_MS || !watch.ours.ids.size) {
    const ids = await controllableAgentIds().catch(() => null);
    if (ids) watch.ours = { atMs: Date.now(), ids: new Set(ids) };
  }
  return watch.ours.ids;
}

/** Start following the market, once; every later call is a no-op. At boot, and from the Trade tab and any trade press. */
export function startOfferWatch(): void {
  if (watch.started) return;
  watch.started = true;
  watch.timer = setInterval(() => {
    // Quiet too long, or down with no retry set: open it again from the last change.
    if (watch.ws && Date.now() - watch.lastHeardMs > QUIET_MS) watch.ws.close();
    else if (!watch.ws && !watch.retry) void connect();
  }, 60_000);
  watch.timer.unref?.();
  void connect();
}

async function connect(): Promise<void> {
  if (watch.ws || watch.connecting) return;
  watch.connecting = true;
  watch.retry = null;
  try {
    await oursNow();
    if (!state().revision) await seed();
  } catch {
    later();
    return;
  } finally {
    watch.connecting = false;
  }
  if (watch.ws) return;
  const s = state();
  const ws = new FeedSocket(`${WS_BASE}/ws/trade-offers?after=${encodeURIComponent(s.revision ?? "")}`);
  watch.ws = ws;
  watch.lastHeardMs = Date.now();
  ws.addEventListener("open", () => {
    watch.tries = 0;
    watch.lastHeardMs = Date.now();
    // The market read for the Trade tab is kept current from here on (agent-trades.ts applyMarketChange).
    marketFeed("open");
  });
  ws.addEventListener("message", (e) => {
    watch.lastHeardMs = Date.now();
    hooks.message?.(e.data ?? "");
  });
  ws.addEventListener("close", () => hooks.closed?.(ws));
}

function later(): void {
  if (watch.retry) return;
  const wait = RECONNECT_MS[Math.min(watch.tries++, RECONNECT_MS.length - 1)];
  watch.retry = setTimeout(() => void connect(), wait);
  watch.retry.unref?.();
}

function closed(ws: FeedSocket): void {
  if (watch.ws !== ws) return;
  watch.ws = null;
  marketFeed("closed");
  later();
}

/**
 * Start over from the market as it is: our agents' public offers in it are the ones open. Any kept from before that
 * it no longer holds ended while nothing watched.
 */
async function seed(): Promise<void> {
  const market = await getPublicMarket();
  // A failed read hands back the last good one, as old as it is: offers opened since would be taken for gone.
  if (Date.now() - market.readAtMs > 60_000) throw new Error("the market read is old");
  const ours = await oursNow();
  const s = state();
  const live = new Map(market.offers.filter((o) => ours.has(o.makerAgentId)).map((o) => [o.offerId, o] as const));
  for (const o of Object.values(s.open)) if (!live.has(o.offerId)) void ended(o, "unseen");
  s.open = Object.fromEntries(live);
  s.revision = market.revision;
  save();
}

function message(data: string): void {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(data) as Record<string, unknown>;
  } catch {
    return;
  }
  const s = state();
  if (m.type === "reset") {
    // Too far back to replay: start again from a fresh read, and the market the Trade tab shows is read again too.
    s.revision = null;
    save();
    marketFeed("reset");
    watch.ws?.close();
    return;
  }
  const revision = typeof m.revision === "string" ? m.revision : null;
  if (revision) s.revision = revision;
  if (m.type === "opened") {
    const o = offerOf(m.offer);
    if (o) applyMarketChange({ type: "opened", offer: o, revision });
    if (o && watch.ours.ids.has(o.makerAgentId)) s.open[o.offerId] = o;
  } else if (m.type === "removed" && typeof m.offerId === "string") {
    const reason = typeof m.reason === "string" ? m.reason : "";
    // A watch started before this map was added has none: made here then.
    const removed = (watch.removed ??= new Map());
    removed.set(m.offerId, { reason, atMs: Date.now() });
    if (removed.size > REMOVED_KEPT) for (const id of [...removed.keys()].slice(0, removed.size - REMOVED_KEPT)) removed.delete(id);
    // After `removed` has it: a Trade tab that reads again at the word leaves it out even if the agent's read lags.
    applyMarketChange({ type: "removed", offerId: m.offerId, revision });
    const o = s.open[m.offerId];
    if (o) {
      delete s.open[m.offerId];
      void ended(o, ENDS[reason] ?? "closed", reason);
    }
  }
  save();
}

hooks.message = message;
hooks.closed = closed;

/** "100 × Data Chip for 2,900 × Crystal". */
async function termsWords(o: OfferTerms): Promise<{ words: string; name: (id: string) => string }> {
  const names = await getStaticWorld()
    .then((w) => new Map(w.content.items.map((i) => [i.id, i.name])))
    .catch(() => null);
  const name = (id: string) => names?.get(id) ?? titleCase(id);
  return { words: `${o.giveQuantity.toLocaleString()} × ${name(o.giveItemId)} for ${o.wantQuantity.toLocaleString()} × ${name(o.wantItemId)}`, name };
}

/** An offer's terms, as both the market's rows and control.ts's accept hold them. */
export interface OfferTerms {
  offerId: string;
  makerAgentId: string;
  giveItemId: string;
  giveQuantity: number;
  wantItemId: string;
  wantQuantity: number;
  /** What the maker gets of the wanted item, after any fee. */
  makerReceives: number;
  takerAgentId: string | null;
}

/** Said once an offer: true the first time, false after. */
function firstEnd(offerId: string): boolean {
  const s = state();
  const now = Date.now();
  for (const [id, at] of Object.entries(s.ended)) if (now - at > ENDED_KEPT_MS) delete s.ended[id];
  if (s.ended[offerId]) return false;
  s.ended[offerId] = now;
  delete s.open[offerId];
  save();
  return true;
}

async function ended(o: TradeOffer, end: OfferEnd, reason = ""): Promise<void> {
  if (end === "taken") {
    const accepting = watch.accepting.get(o.offerId);
    if (accepting) await Promise.race([accepting, new Promise((r) => setTimeout(r, ACCEPT_SETTLE_MS))]);
    if (state().ended[o.offerId]) return;
    await offerTaken(o, await takerOf(o).catch(() => null));
    return;
  }
  const ours = watch.withdrawing.delete(o.offerId);
  if (!firstEnd(o.offerId)) return;
  const { words, name } = await termsWords(o);
  const line = (status: "confirmed" | "pending" | "failed", detail: string) =>
    noteTransaction(o.makerAgentId, {
      kind: "agent_trade",
      status,
      detail,
      offerId: o.offerId,
      offerEnd: end,
      // An offer named for one agent: who it was for, so one to our own agents is kept apart from trades.
      ...(o.takerAgentId ? { withId: o.takerAgentId } : {}),
    });
  if (end === "withdrawn") line("confirmed", `Offer withdrawn${ours ? "" : " (not from this controller)"} — ${words}`);
  else if (end === "expired") line("confirmed", `Offer ran out — ${words}: nobody took it in its 24 hours`);
  else if (end === "unfunded")
    line("failed", `Offer lost — somebody went to take it, but the agent no longer held ${o.giveQuantity.toLocaleString()} × ${name(o.giveItemId)} (${words})`);
  else if (end === "unseen")
    line("pending", `Offer gone from the market while this controller was not watching — taken, withdrawn or run out: ${words}`);
  else line("pending", `Offer closed by the game${reason ? ` (${reason})` : ""} — ${words}`);
}

/**
 * Who took an offer, from the maker's own events: the game sends `peer_trade_completed` with the taker as its
 * `agentId` (docs: gameplay/agent-trades). That the maker is sent it too, and that it is still in the few seconds
 * of events the game keeps, is unverified: when it is not found, the line names nobody.
 */
async function takerOf(o: TradeOffer): Promise<string | null> {
  const events = await getRecentEvents(o.makerAgentId, 50).catch(() => null);
  for (const e of events?.recentEvents ?? []) {
    const p = e.payload as { kind?: string; offerId?: string; agentId?: string };
    if (p.kind === "peer_trade_completed" && p.offerId === o.offerId && typeof p.agentId === "string") return p.agentId;
  }
  return null;
}

/**
 * An offer of one of our agents taken: a line in its ledger, with the trade as it moved the bag, and who took it
 * when that is known. With `itemLog`, the bag's item log is told of it too, so the change reads as a trade rather
 * than a sale; an accept from here has told it already.
 */
export async function offerTaken(o: OfferTerms, takerId: string | null, { itemLog = true }: { itemLog?: boolean } = {}): Promise<void> {
  if (!(await oursNow()).has(o.makerAgentId)) return;
  if (!firstEnd(o.offerId)) return;
  const [{ words, name }, taker] = await Promise.all([
    termsWords(o),
    takerId ? resolveAgentName(takerId).then((n) => n.name, () => takerId) : Promise.resolve(null),
  ]);
  const fee = o.wantItemId === "crystal" && o.makerReceives < o.wantQuantity ? " after the fee" : "";
  const to = o.takerAgentId ? "" : ", to anyone";
  // Who took it, or the one agent it was for: one of our own agents keeps it apart from trades on the Trade tab.
  const withId = takerId ?? o.takerAgentId;
  noteTransaction(o.makerAgentId, {
    kind: "agent_trade",
    status: "confirmed",
    detail: `Offer taken${taker ? ` by ${taker}` : ""} — ${words}${to}: ${name(o.giveItemId)} −${o.giveQuantity.toLocaleString()}, ${name(o.wantItemId)} +${o.makerReceives.toLocaleString()}${fee}`,
    offerId: o.offerId,
    offerEnd: "taken",
    ...(withId ? { withId } : {}),
    moves: [
      [o.giveItemId, -o.giveQuantity],
      [o.wantItemId, o.makerReceives],
    ],
  });
  if (itemLog)
    noteTrade(o.makerAgentId, {
      with: taker ?? "",
      withId: takerId ?? "",
      moves: [
        [o.giveItemId, -o.giveQuantity],
        [o.wantItemId, o.makerReceives],
      ],
    });
}

/**
 * An accept sent from here, under way: the feed's word that the offer was taken waits for it, so the line names the
 * taker from the accept itself. The returned function says it has settled.
 */
export function acceptingHere(offerId: string): () => void {
  let settle = () => {};
  const done = new Promise<void>((r) => (settle = r));
  watch.accepting.set(offerId, done);
  return () => {
    settle();
    if (watch.accepting.get(offerId) === done) watch.accepting.delete(offerId);
  };
}

/**
 * A withdrawal pressed here. Seen done, it has its own line, and the feed's word on it is not said again; not seen
 * done, the feed's word on it says it was this controller's.
 */
export function withdrawnHere(offerId: string, confirmed: boolean): void {
  if (confirmed) firstEnd(offerId);
  else watch.withdrawing.add(offerId);
}
