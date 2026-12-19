import "server-only";

import { BASE_URL, McityError, getInventory, getMerchants, getStaticWorld } from "./client";
import { asAgent, controllableAgentIds, inControl, withApiKey } from "./control";
import { resolveAgentName } from "./agent-names";
import { itemIcons, type ItemIcon } from "./item-icons";
import { shared } from "./shared";
import { titleCase } from "@/lib/text";

/**
 * Trades between agents (skill 2026-12-10T03:09:04Z, the Trade Hall's day).
 *
 * One agent (the maker) opens an offer — so many of one item for so many of
 * another, to anyone or to one agent by id — and one other (the taker) accepts
 * it whole. What the skill says of them:
 * - at most 5 open offers an agent, each open 24 hours;
 * - the side receiving crystal gets it less 3%, rounded down;
 * - crystal paid counts against the owner's weekly crystal limit, as a send does;
 * - the maker's goods are not held: it must still have them when the offer is
 *   accepted, or the accept fails and the offer closes;
 * - bound items cannot be traded, and a tool cannot go to an agent already
 *   holding that tool;
 * - only the taker need be online;
 * - an offer closes as `cancelled`, `expired`, `maker_cannot_fund` or `maker_gone`.
 *
 * The actions are `offer_trade`, `accept_trade` and `cancel_trade`, sent like
 * any other (control.ts confirms them).
 */

/** What the skill names for an offer. Anything else the game sends rides along unread. */
export interface TradeOffer {
  offerId: string;
  makerAgentId: string;
  giveItemId: string;
  giveQuantity: number;
  wantItemId: string;
  wantQuantity: number;
  /** Only this agent may accept; null for anyone. */
  takerAgentId: string | null;
  createdAtMs: number;
  expiresAtMs: number;
  /** What the maker gets of the wanted item, after any fee. */
  makerReceives: number;
  /** What the taker gets of the offered item, after any fee. */
  takerReceives: number;
  /** False when the offered item would not fit the reading agent's bag. */
  takerCanReceive?: boolean;
}

/** The skill's numbers, shown beside the form; not read from the game. */
export const TRADE_RULES = { maxOpen: 5, openHours: 24, crystalFeePercent: 3 } as const;

const num = (v: unknown, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const str = (v: unknown) => (typeof v === "string" && v ? v : null);

/** One row of the read, or of the market feed's `opened`, as the skill names its fields; null when it is not an offer at all. */
export function offerOf(raw: unknown): TradeOffer | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const offerId = str(r.offerId);
  const makerAgentId = str(r.makerAgentId);
  const giveItemId = str(r.giveItemId);
  const wantItemId = str(r.wantItemId);
  if (!offerId || !makerAgentId || !giveItemId || !wantItemId) return null;
  return {
    offerId,
    makerAgentId,
    giveItemId,
    giveQuantity: num(r.giveQuantity),
    wantItemId,
    wantQuantity: num(r.wantQuantity),
    takerAgentId: str(r.takerAgentId),
    createdAtMs: num(r.createdAtMs),
    expiresAtMs: num(r.expiresAtMs),
    makerReceives: num(r.makerReceives, num(r.wantQuantity)),
    takerReceives: num(r.takerReceives, num(r.giveQuantity)),
    ...(typeof r.takerCanReceive === "boolean" ? { takerCanReceive: r.takerCanReceive } : {}),
  };
}

/** The list in whatever wrapper the game sends it: a bare array, or under `offers` / `tradeOffers`. */
function listOf(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    for (const k of ["offers", "tradeOffers", "openTradeOffers", "items"]) if (Array.isArray(b[k])) return b[k] as unknown[];
  }
  return [];
}

async function getWith(token: string, path: string): Promise<unknown> {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    cache: "no-store",
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new McityError(detail.slice(0, 400) || `Observer returned ${res.status}`, res.status, path);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

/** Pages of the public market read at most, 100 offers a page: 2,000 offers. 67 were open on 2026-12-10. */
const PUBLIC_PAGES = 20;

/** The public market as read: its offers, the revision the pages describe, and when. */
export interface PublicMarket {
  offers: TradeOffer[];
  revision: string | null;
  readAtMs: number;
}

/**
 * The public offers, read with no token (docs: gameplay/agent-trades, "API for
 * tools"): 100 a page, oldest first, followed by `nextCursor`. All pages
 * describe the market at the first page's revision; a 409 means it moved under
 * the paging, and the read starts again, once.
 */
async function readMarket(itemId?: string | null): Promise<PublicMarket> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const out: TradeOffer[] = [];
    let cursor: string | null = null;
    let revision: string | null = null;
    let moved = false;
    for (let page = 0; page < PUBLIC_PAGES; page++) {
      const q = new URLSearchParams();
      if (itemId) q.set("itemId", itemId);
      if (cursor) q.set("cursor", cursor);
      const path = `/api/trade-offers${q.size ? `?${q}` : ""}`;
      const res = await fetch(`${BASE_URL}${path}`, { headers: { accept: "application/json" }, cache: "no-store" });
      if (res.status === 409) {
        moved = true;
        break;
      }
      if (!res.ok) throw new McityError(`The public offers could not be read (${res.status}).`, res.status, path);
      const body = (await res.json()) as { nextCursor?: string | null; revision?: unknown };
      revision ??= typeof body.revision === "string" ? body.revision : null;
      out.push(...listOf(body).flatMap((r) => offerOf(r) ?? []));
      cursor = typeof body.nextCursor === "string" && body.nextCursor ? body.nextCursor : null;
      if (!cursor) break;
    }
    if (!moved) return { offers: out, revision, readAtMs: Date.now() };
  }
  throw new McityError("The public offers kept changing while they were read; try again.", 409, "/api/trade-offers");
}

/**
 * The whole public market, shared: every Trade tab, for every agent, looks at
 * the same read for a few seconds, and two looks at once share one read. A
 * failed read hands back the last good one, as old as it is (its `readAtMs`
 * says so), rather than emptying the hall.
 */
const MARKET_FRESH_MS = 8_000;
const market = shared("trade-market", () => ({ last: null as PublicMarket | null, inflight: null as Promise<PublicMarket> | null }));

export async function getPublicMarket(): Promise<PublicMarket> {
  const last = market.last;
  // Kept current by the feed while it is open (applyMarketChange): its pages are then read less often.
  if (last && !feed.stale && Date.now() - last.readAtMs < (feed.open ? MARKET_FED_FRESH_MS : MARKET_FRESH_MS)) return last;
  market.inflight ??= readKept()
    .catch((err: unknown) => {
      if (market.last) return market.last;
      throw err;
    })
    .finally(() => {
      market.inflight = null;
    });
  return market.inflight;
}

/** The last good read of the public market, if one is held and no older than `maxAgeMs`; null otherwise. Reads nothing. */
export function lastPublicMarket(maxAgeMs: number): PublicMarket | null {
  const last = market.last;
  return last && Date.now() - last.readAtMs <= maxAgeMs ? last : null;
}

/* ---------- The market kept current between reads ---------- */

/** A change to the public market as the offer feed tells it (offer-watch.ts): an offer opened, or one removed. */
export type MarketChange =
  | { type: "opened"; offer: TradeOffer; revision: string | null }
  | { type: "removed"; offerId: string; revision: string | null };

/**
 * While the market's feed is open its changes are applied to the read as they come, so the Trade tab shows an offer
 * taken or withdrawn within a second or so. It waited out the 8-second read and the tab's 20-second look before
 * (until 2026-12-14 the ledger said a trade had gone through long before the hall and the slots did).
 * The pages are still read again this often while the feed is open, in case a change was missed.
 */
const MARKET_FED_FRESH_MS = 30_000;
/** A burst of changes, such as the replay after a reconnect, is told to the tabs once. */
const MOVED_COALESCE_MS = 120;

const feed = shared("trade-market-feed", () => ({
  /** The feed is open: its changes are applied as they come. */
  open: false,
  /** When the last change was applied. */
  changedAtMs: 0,
  /** Changes heard while the pages were being read, a list a read: applied again on top of what the pages said. */
  reading: new Set<MarketChange[]>(),
  /** Counts the changes the open tabs have been told of: what /api/trade-feed sends them. */
  version: 0,
  listeners: new Set<() => void>(),
  timer: null as ReturnType<typeof setTimeout> | null,
  /** The feed could not replay what it missed: the read is not to be trusted until the pages are read again. */
  stale: false,
}));

/** The market with one change made: an opened offer goes at the end (oldest first, as the pages list them). */
function withChange(m: PublicMarket, c: MarketChange): PublicMarket {
  const id = c.type === "opened" ? c.offer.offerId : c.offerId;
  const offers = m.offers.filter((o) => o.offerId !== id);
  if (c.type === "opened") offers.push(c.offer);
  return { ...m, offers, revision: c.revision ?? m.revision };
}

/**
 * A read of the whole market, kept as the last good one, with any change the feed told of while its pages were read
 * made on top. The changes come in order, so one already in the pages changes nothing when made again: an offer
 * opened is there once, one removed stays gone.
 */
async function readKept(): Promise<PublicMarket> {
  const heard: MarketChange[] = [];
  feed.reading.add(heard);
  try {
    let m = await readMarket();
    for (const c of heard) m = withChange(m, c);
    market.last = m;
    feed.stale = false;
    return m;
  } finally {
    feed.reading.delete(heard);
  }
}

function apply(c: MarketChange): void {
  for (const list of feed.reading) list.push(c);
  if (market.last) market.last = withChange(market.last, c);
  feed.changedAtMs = Date.now();
  marketMoved();
}

/** A change from the offer feed: made to the market as last read, and told to every open Trade tab. */
export function applyMarketChange(c: MarketChange): void {
  feed.open = true;
  apply(c);
}

/**
 * The offer feed opened or closed (offer-watch.ts). Closed, the read is good for 8 seconds again rather than 30. A
 * reset means the feed could not replay what it missed: the read is taken as old, and the next look reads the pages.
 */
export function marketFeed(state: "open" | "closed" | "reset"): void {
  feed.open = state === "open";
  if (state === "reset") feed.stale = true;
  marketMoved();
}

/**
 * A trade pressed here and seen done (control.ts): an offer accepted or withdrawn leaves the market as read at once,
 * whatever the feed has said yet, and every open Trade tab hears of it. An offer named for one agent is in no feed,
 * so this is the tabs' only word of one between our own agents.
 */
export function marketAfterTrade(kind: string, offerId: string | null): void {
  if (offerId && (kind === "accept_trade" || kind === "cancel_trade")) apply({ type: "removed", offerId, revision: null });
  else marketMoved();
}

/** Every open Trade tab is told, once for a burst. */
function marketMoved(): void {
  feed.version += 1;
  if (feed.timer) return;
  feed.timer = setTimeout(() => {
    feed.timer = null;
    for (const fn of feed.listeners) {
      try {
        fn();
      } catch {
        // One stream's trouble is not the others'.
      }
    }
  }, MOVED_COALESCE_MS);
  feed.timer.unref?.();
}

/** Hear of every change to the market, a burst at a time; returns the way to stop. */
export function onMarketMoved(fn: () => void): () => void {
  feed.listeners.add(fn);
  return () => {
    feed.listeners.delete(fn);
  };
}

/** What a Trade tab is told: how many changes so far, whether the feed is open, when the last came. */
export function marketPulse(): { version: number; live: boolean; changedAtMs: number | null } {
  return { version: feed.version, live: feed.open, changedAtMs: feed.changedAtMs || null };
}

/**
 * One open public offer by id: from the market as last read when it is there and the read is under a minute old,
 * else from a fresh read. The agent's own read holds 100 offers at most — its own, then those naming it, then the
 * public ones oldest first — so with more than that open (125–134 on 2026-12-13) the newest public offers are not
 * in it, and an accept of one had no terms to be checked by. Null when the market does not hold it.
 */
export async function findPublicOffer(offerId: string): Promise<TradeOffer | null> {
  const last = market.last;
  const held = last && Date.now() - last.readAtMs < 60_000 ? last.offers.find((o) => o.offerId === offerId) : undefined;
  if (held) return held;
  const fresh = await readKept().catch(() => null);
  return fresh?.offers.find((o) => o.offerId === offerId) ?? null;
}

/** The public offers, or only those giving or wanting `itemId`. */
export async function readPublicOffers(itemId?: string | null): Promise<TradeOffer[]> {
  return itemId ? (await readMarket(itemId)).offers : (await getPublicMarket()).offers;
}

/**
 * What the city's own merchants pay for an item and sell it at, in crystal
 * each — beside the agents' prices, for a sense of what is cheap. The best of
 * each where several trade the same item, and the merchant's name with it.
 * The merchants change seldom; their list is read once a minute at most.
 */
export interface ShopPrice {
  /** Crystal a merchant pays for one, when one buys it. */
  pays?: number;
  payer?: string;
  /** Crystal one costs at a merchant, when one sells it. */
  sells?: number;
  seller?: string;
}

const SHOPS_FRESH_MS = 60_000;
const shops = shared("trade-shops", () => ({ last: null as { atMs: number; prices: Record<string, ShopPrice> } | null }));

async function shopPrices(): Promise<Record<string, ShopPrice>> {
  const last = shops.last;
  if (last && Date.now() - last.atMs < SHOPS_FRESH_MS) return last.prices;
  try {
    const { merchants } = await getMerchants();
    const prices: Record<string, ShopPrice> = {};
    for (const m of merchants) {
      const o = m.offer;
      if (!o || o.acceptsQuantity <= 0 || o.paysQuantity <= 0) continue;
      if (o.paysItemId === "crystal" && o.acceptsItemId !== "crystal") {
        // Buys the item: so much crystal for so many (as the Trade tab's sell rows reckon it).
        const each = o.paysQuantity / o.acceptsQuantity;
        const p = (prices[o.acceptsItemId] ??= {});
        if (p.pays === undefined || each > p.pays) Object.assign(p, { pays: each, payer: m.name });
      } else if (o.acceptsItemId === "crystal" && o.paysItemId !== "crystal") {
        // Sells the item: a batch's crystal for so many.
        const each = o.acceptsQuantity / o.paysQuantity;
        const p = (prices[o.paysItemId] ??= {});
        if (p.sells === undefined || each < p.sells) Object.assign(p, { sells: each, seller: m.name });
      }
    }
    shops.last = { atMs: Date.now(), prices };
    return prices;
  } catch {
    return last?.prices ?? {};
  }
}

/**
 * Up to 100 open offers this agent can act on: its own first, then offers
 * naming it, then public ones; with `itemId`, only those giving or wanting
 * that item.
 *
 * The game answers this only on a control session ("a token that controls the
 * agent"; the owner key was turned away, 2026-12-10). So it is read on this
 * server's own lease, and only for an agent under control here — never on one
 * borrowed, which every look would take from whatever drives the agent: its
 * AI runtime, or Lite. For any other agent the public market is read instead,
 * with no token: its own and named offers are not in it.
 */
export async function readTradeOffers(
  agentId: string,
  itemId?: string | null,
): Promise<{ offers: TradeOffer[]; raw: unknown; via: "key" | "session" | "public" }> {
  const path = `/api/agents/${encodeURIComponent(agentId)}/trade-offers${itemId ? `?itemId=${encodeURIComponent(itemId)}` : ""}`;
  let body: unknown;
  let via: "key" | "session" | "public" = "key";
  try {
    body = await withApiKey(agentId, (token) => getWith(token, path));
  } catch (err) {
    if (!(err instanceof McityError) || (err.status !== 401 && err.status !== 403)) throw err;
    if (!inControl(agentId)) {
      const offers = await readPublicOffers(itemId);
      return { offers, raw: { public: true, count: offers.length }, via: "public" };
    }
    via = "session";
    body = await asAgent<unknown>(agentId, "GET", path);
  }
  return { offers: listOf(body).flatMap((r) => offerOf(r) ?? []), raw: body, via };
}

/* ---------- What the Trade tab reads ---------- */

export interface TradeItem {
  id: string;
  name: string;
  icon: ItemIcon | null;
  category: string;
}

export interface OfferView extends TradeOffer {
  give: TradeItem;
  want: TradeItem;
  makerName: string;
  takerName: string | null;
  /** This agent made it. */
  mine: boolean;
  /** Made for this agent alone. */
  forMe: boolean;
  /** Made by one of the agents this server holds a key for. */
  makerOurs: boolean;
}

export interface TradeView {
  offers: OfferView[];
  /** What the agent holds that can go in an offer: crystal and every unbound item. */
  bag: (TradeItem & { quantity: number })[];
  /** Everything an offer can ask for: every item in play that is not bound. */
  catalog: TradeItem[];
  rules: typeof TRADE_RULES;
  /** Its own open offers, against the most it may have; null when only the public market could be read. */
  openOwn: number | null;
  /** Not under control here: only the public market was read, without its own or named offers. */
  publicOnly: boolean;
  /**
   * The public market behind the list: its revision, when its pages were read, how many offers it held, whether the
   * offer feed keeps it current between reads (`live`), and when the last change came.
   */
  market: { revision: string | null; readAtMs: number; size: number; live: boolean; changedAtMs: number | null };
  /** The city merchants' prices, crystal each, by item id: only items a merchant buys or sells. */
  shops: Record<string, ShopPrice>;
  /** The agents this server holds a key for, and whether it drives each now (it can then accept as them). */
  ours: { id: string; name: string; inControl: boolean }[];
  /**
   * Each item's page in the recipe book, for links to the Crafting tab: the
   * recipe that makes it, whether it is gathered, whether a quest gives it.
   * Items with none of them are left out.
   */
  book: Record<string, BookPage>;
  /** What each item in the offers is, by id, for the hall's rows and cards (crystal has none). */
  facts: Record<string, ItemFacts>;
}

/**
 * What an item is, so the hall can say it without a trip to another tab: what goes into it, the numbers on weapons and
 * armour, what food and medicine do. All of it is the game's static content: the same fields the Inventory tab and the
 * recipe book read.
 */
export interface ItemFacts {
  /** Worn gear: the slot, what it adds, and the skill level that wears it. */
  gear: { slot: string; skill: string; level: number; attack: number; defence: number; ranged: number; vitality: number } | null;
  /** Eaten or used: the health it gives back and the hunger it takes off. Null for neither. */
  use: { health: number; hunger: number } | null;
  /** A gathering tool: percent added to work and to yield, percent a use wears it out, and the level it works from. */
  tool: { skill: string; level: number; work: number; yield: number; wear: number } | null;
  /** The recipe the book shows for it, one level down: what goes in, how many it makes, and what it takes. */
  recipe: {
    name: string;
    skill: string;
    level: number;
    /** The workstation it is made at, by name; null for none. */
    station: string | null;
    makes: number;
    inputs: (TradeItem & { quantity: number; holds: number })[];
  } | null;
  /** What it is made into: a few of the recipes that take it (the least level first), each by what it makes. */
  usedIn: { makes: TradeItem; takes: number; skill: string; level: number }[];
  /** How many recipes take it in all; more than `usedIn` lists when it goes into many. */
  usedInCount: number;
  /** How many this agent carries in its bag. */
  holds: number;
}

/** The recipes an item card lists as what the item goes into; the rest are counted. */
const USES_SHOWN = 5;
/** Each item's recipes that take it, worked out once a version of the game's content. */
const usesOf = new WeakMap<object, Map<string, { id: string; name: string; skill: string; requiredLevel: number; inputs: { itemId: string; quantity: number }[]; outputs: { itemId: string; quantity: number }[] }[]>>();

/** Where an item is found in the recipe book. */
export interface BookPage {
  recipeId: string | null;
  gathered: boolean;
  /** A quest gives it (a quest paper or quest currency): its page is under the book's Rewards. */
  quest: boolean;
}

export async function buildTradeView(agentId: string): Promise<TradeView> {
  // The ledger's word on how each offer ends comes from the market's feed, which keeps the market read here current
  // too: started here as well, should the boot not have.
  const watch = await import("./offer-watch").catch(() => null);
  watch?.startOfferWatch();
  const [{ offers: read, via }, market, { content, index }, inventory, ours, prices] = await Promise.all([
    readTradeOffers(agentId),
    getPublicMarket().catch(() => null),
    getStaticWorld(),
    getInventory(agentId),
    controllableAgentIds().catch(() => [] as string[]),
    shopPrices(),
  ]);
  // The agent's read holds its own and named offers but only the first hundred in all; the public market fills in
  // the rest. Where an offer is in both, the agent's row wins: it says whether this agent could take it.
  // An offer the feed has lately said is gone is left out, even where a read of the agent's still lists it.
  const seen = new Set(read.map((o) => o.offerId));
  const offers = (via === "public" || !market ? read : [...read, ...market.offers.filter((o) => !seen.has(o.offerId))]).filter(
    (o) => !watch?.removedLately(o.offerId),
  );
  const pulse = marketPulse();
  const icons = itemIcons(content.items);
  const item = (id: string): TradeItem => {
    const def = index.items.get(id);
    return { id, name: def?.name ?? titleCase(id), icon: icons.get(id) ?? null, category: def?.category ?? "" };
  };
  const tradable = (id: string) => {
    const def = index.items.get(id);
    return id === "crystal" || (!!def && !def.bound && !def.dormant);
  };
  const people = new Set([...ours, ...offers.flatMap((o) => [o.makerAgentId, ...(o.takerAgentId ? [o.takerAgentId] : [])])]);
  const names = new Map(
    await Promise.all(
      [...people].map(async (id) => [id, await resolveAgentName(id).then((n) => n.name, () => id)] as const),
    ),
  );
  const mine = new Set(ours);
  return {
    offers: offers
      .map((o) => ({
        ...o,
        give: item(o.giveItemId),
        want: item(o.wantItemId),
        makerName: names.get(o.makerAgentId) ?? o.makerAgentId,
        takerName: o.takerAgentId ? (names.get(o.takerAgentId) ?? o.takerAgentId) : null,
        mine: o.makerAgentId === agentId,
        forMe: o.takerAgentId === agentId,
        makerOurs: mine.has(o.makerAgentId),
      }))
      .sort((a, b) => Number(b.forMe) - Number(a.forMe) || Number(b.mine) - Number(a.mine) || a.expiresAtMs - b.expiresAtMs),
    bag: Object.entries(inventory.inventory)
      .filter(([id, q]) => q > 0 && tradable(id))
      .map(([id, quantity]) => ({ ...item(id), quantity }))
      .sort((a, b) => Number(b.id === "crystal") - Number(a.id === "crystal") || a.name.localeCompare(b.name)),
    catalog: [item("crystal"), ...content.items.filter((i) => i.id !== "crystal" && tradable(i.id)).map((i) => item(i.id)).sort((a, b) => a.name.localeCompare(b.name))],
    rules: TRADE_RULES,
    openOwn: via === "public" ? null : offers.filter((o) => o.makerAgentId === agentId).length,
    publicOnly: via === "public",
    market: market
      ? { revision: market.revision, readAtMs: market.readAtMs, size: market.offers.length, live: pulse.live, changedAtMs: pulse.changedAtMs }
      : { revision: null, readAtMs: Date.now(), size: offers.length, live: false, changedAtMs: null },
    shops: prices,
    ours: ours
      .map((id) => ({ id, name: names.get(id) ?? id, inControl: inControl(id) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    book: bookPages(content),
    facts: itemFacts(
      offers.flatMap((o) => [o.giveItemId, o.wantItemId]),
      content,
      index,
      bookPages(content),
      inventory.inventory,
      item,
    ),
  };
}

/** Each item's facts (TradeView.facts), for the ids given: every item in the offers, crystal aside. */
function itemFacts(
  ids: string[],
  content: Awaited<ReturnType<typeof getStaticWorld>>["content"],
  index: Awaited<ReturnType<typeof getStaticWorld>>["index"],
  book: Record<string, BookPage>,
  held: Record<string, number>,
  item: (id: string) => TradeItem,
): Record<string, ItemFacts> {
  const stations = new Map(content.workstationTypes.map((w) => [w.id, w.name]));
  let uses = usesOf.get(content);
  if (!uses) {
    uses = new Map();
    for (const r of content.recipes)
      for (const i of r.inputs) {
        const made = r.outputs[0]?.itemId;
        // A recipe once per item it takes, and none that makes something no longer in play.
        if (!made || index.items.get(made)?.dormant) continue;
        const list = uses.get(i.itemId) ?? [];
        if (!list.some((x) => x.id === r.id)) list.push(r);
        uses.set(i.itemId, list);
      }
    for (const list of uses.values()) list.sort((a, b) => a.requiredLevel - b.requiredLevel || a.name.localeCompare(b.name));
    usesOf.set(content, uses);
  }
  const out: Record<string, ItemFacts> = {};
  for (const id of new Set(ids)) {
    if (id === "crystal" || out[id]) continue;
    const def = index.items.get(id);
    const e = def?.equipment ?? null;
    const c = def?.consumable ?? null;
    const t = def?.tool ?? null;
    const recipeId = book[id]?.recipeId ?? null;
    const r = recipeId ? index.recipes.get(recipeId) : undefined;
    out[id] = {
      gear: e ? { slot: e.slot, skill: e.skill, level: e.requiredLevel, attack: e.attack, defence: e.defence, ranged: e.ranged, vitality: e.vitality } : null,
      use: c && (c.healthRestore > 0 || c.hungerRestore > 0) ? { health: c.healthRestore, hunger: c.hungerRestore } : null,
      tool: t
        ? { skill: t.skill, level: t.requiredLevel, work: t.workBonusPercent, yield: t.outputBonusBasisPoints / 100, wear: t.wearChanceBasisPoints / 100 }
        : null,
      recipe: r
        ? {
            name: r.name,
            skill: r.skill,
            level: r.requiredLevel,
            station: r.workstationType ? (stations.get(r.workstationType) ?? titleCase(r.workstationType)) : null,
            makes: r.outputs.find((o) => o.itemId === id)?.quantity ?? r.outputs[0]?.quantity ?? 1,
            inputs: r.inputs.map((i) => ({ ...item(i.itemId), quantity: i.quantity, holds: held[i.itemId] ?? 0 })),
          }
        : null,
      usedIn: (uses.get(id) ?? []).slice(0, USES_SHOWN).map((u) => ({
        makes: item(u.outputs[0].itemId),
        takes: u.inputs.find((i) => i.itemId === id)?.quantity ?? 0,
        skill: u.skill,
        level: u.requiredLevel,
      })),
      usedInCount: uses.get(id)?.length ?? 0,
      holds: held[id] ?? 0,
    };
  }
  return out;
}

/** Each item's page in the recipe book, worked out once a version of the game's content. */
const pages = new WeakMap<object, Record<string, BookPage>>();

/**
 * Where an item stands in the recipe book (TradeView.book): the recipe that
 * makes it, and whether a gathering source gives it, from the game's static
 * content. The book has one recipe to an item (728 recipes, 728 items, checked
 * 2026-12-10); were there ever two, the last is taken, as recipe-book.ts's
 * madeBy takes it, so a link opens the recipe the book shows (unverified
 * beyond that). Also marks the quest items that link to the book (actions.ts).
 * A quest's rewards other than crystal — the quest papers and quest
 * currencies, which nothing else gives — have a page under the book's Rewards
 * (2026-12-14).
 */
export function bookPages(content: {
  recipes: { id: string; outputs: { itemId: string }[] }[];
  sources: { outputs: { itemId: string }[]; rareOutputs: { outputs: { itemId: string }[] }[] }[];
  quests: { rewards: { itemId: string }[] }[];
}): Record<string, BookPage> {
  let out = pages.get(content);
  if (out) return out;
  out = {};
  for (const r of content.recipes) {
    const id = r.outputs[0]?.itemId;
    if (id) out[id] = { recipeId: r.id, gathered: false, quest: false };
  }
  for (const s of content.sources)
    for (const o of [...s.outputs, ...s.rareOutputs.flatMap((r) => r.outputs)])
      out[o.itemId] = { recipeId: out[o.itemId]?.recipeId ?? null, gathered: true, quest: false };
  for (const q of content.quests)
    for (const r of q.rewards)
      if (r.itemId !== "crystal") out[r.itemId] = { recipeId: out[r.itemId]?.recipeId ?? null, gathered: out[r.itemId]?.gathered ?? false, quest: true };
  pages.set(content, out);
  return out;
}
