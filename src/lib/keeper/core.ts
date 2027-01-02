import type { Game, GameOffer, KeeperLog, KeeperRules, LineReport, OrderLine, SentStore, Shop, ShopView } from "./types";

/**
 * A shop's keeper: runs one agent's shop on nocturne.directory's Market. The shop's owner sets what it sells and at
 * what price there; anyone orders for any agent, and the directory keeps the orders. The keeper asks for them, checks
 * each receiving agent in the game, sends it a named offer for the order's exact terms, and says how each one went.
 *
 * It holds no game token and opens no control session: the host's `Game` sends for it (types.ts). Its rules:
 *
 * - A line goes out only for its exact item, qty and crystals, named to its receiving agent, and only once. Each
 *   send is kept (`SentStore`) before it leaves, so after a restart the agent's open offers are looked at first.
 * - A price below the floor set by the operator is refused whatever the directory says, so a break-in there can't
 *   sell the shop's goods cheap. The agent's bag must hold the qty; the receiver must be online, hold the crystals,
 *   and not already hold a tool being sold (the game won't trade it one).
 * - At most 3 new lines a round, never past the game's 5 open offers, and none while a live event holds the agent.
 * - An offer not taken by its time is withdrawn. A named offer never shows in the public offer feed, and the agent's
 *   events keep a line only about half a second, so a sale is told from the bag: read before the offers read that
 *   last showed the offer and after the one that no longer does, the trade falls between the two.
 * - Practice: every check made and every line answered, nothing sent.
 *
 * Call `step()` in a loop (or use `runKeeper`): a full round every POLL_MS, and while an offer is out a look at it
 * every WATCH_MS. The directory takes orders only while its keeper has asked in the last 2 minutes.
 */

/** How often the keeper asks for orders. */
export const POLL_MS = 10_000;
/** While an offer is out, its agent's offers and bag are looked at this often, so a trade is told in a few seconds. */
export const WATCH_MS = 2_500;
/** New lines sent in one round at most: each takes a confirmed offer, a few seconds. */
const LINES_A_ROUND = 3;
/** The game's limit on an agent's open offers. */
const OPEN_OFFERS_MAX = 5;
/** A line taken and its offer not seen this long after sending: it didn't go through. */
const SEND_SETTLE_MS = 45_000;
const LOG_KEPT = 60;
/**
 * A failure that may pass by itself (the directory or the game busy for a moment, a connection dropped) is said only
 * once it has lasted this long, three rounds: the next round usually goes through, and a log full of red lines that
 * fixed themselves hides the one that didn't.
 */
const FAIL_GRACE_MS = 30_000;

/** A problem the operator can act on; its words go in the keeper's log as they are. */
export class KeeperError extends Error {}

/**
 * Whether a failure is said at once: one the operator must act on (KeeperError), or a server's refusal (a 4xx status
 * on the error, as McpError carries, other than 429). Anything else waits out FAIL_GRACE_MS first.
 */
function sayAtOnce(err: unknown): boolean {
  if (err instanceof KeeperError) return true;
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === "number" && status >= 400 && status < 500 && status !== 429;
}

export interface KeeperOptions {
  /** The shop's agent: the one whose offers these are. */
  agentId: string;
  game: Game;
  shop: Shop;
  sent: SentStore;
  rules: () => KeeperRules;
  /** Each log line as it's written (the keeper also keeps the last 60). */
  onLog?: (entry: KeeperLog) => void;
  /** A line sold: for the host's own records. Errors are ignored. */
  onSold?: (line: OrderLine, offerId: string) => void | Promise<void>;
}

export interface KeeperItem {
  itemId: string;
  name: string;
  lot: number;
  price: number;
  maxQty: number;
  /** The shop's price each now, and the operator's floor. */
  each: number;
  floor: number | null;
  belowFloor: boolean;
}

export interface KeeperState {
  lastAskAt: number | null;
  lastOkAt: number | null;
  error: string | null;
  /** Asked successfully within the last three rounds, with no problem since. */
  healthy: boolean;
  shop: (ShopView["shop"] & { url: string | null }) | null;
  items: KeeperItem[];
  lines: OrderLine[];
  log: KeeperLog[];
}

export interface Keeper {
  /** One round or one look, whichever is due. Never throws: a problem goes to `state().error` and the log. Returns ms until the next. */
  step(): Promise<number>;
  state(): KeeperState;
  /** Writes a line to the keeper's log (the host's own news: switched on, switched off). */
  note(tone: KeeperLog["tone"], text: string): void;
}

const lineKey = (orderId: string, itemId: string) => `${orderId}|${itemId}`;
const count = (n: number) => n.toLocaleString("en-US");
const posInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const validLine = (o: OrderLine) =>
  typeof o.orderId === "string" && typeof o.itemId === "string" && !!o.itemId && posInt(o.qty) && posInt(o.crystals) && typeof o.receiver?.id === "string" && !!o.receiver.id;

const same = (o: GameOffer, agentId: string, line: { itemId: string; qty: number; crystals: number; receiverId: string }) =>
  o.makerAgentId === agentId &&
  o.giveItemId === line.itemId &&
  o.giveQuantity === line.qty &&
  o.wantItemId === "crystal" &&
  o.wantQuantity === line.crystals &&
  o.takerAgentId === line.receiverId;

export function createKeeper(opts: KeeperOptions): Keeper {
  const { agentId, game, shop, sent } = opts;
  let lastAskAt: number | null = null;
  let lastOkAt: number | null = null;
  let error: string | null = null;
  /** When the failures now running began, if one is running: the first is held for FAIL_GRACE_MS. */
  let failingSince: number | null = null;
  let view: ShopView["shop"] | null = null;
  let items: Omit<KeeperItem, "floor" | "belowFloor">[] = [];
  let lines: OrderLine[] = [];
  let log: KeeperLog[] = [];
  let lastRoundAt = 0;
  let busy = false;
  /** Each open offer's bag: read just before the last offers read that showed it. */
  const seenBag = new Map<string, Record<string, number>>();
  /** Offers left open past their time in practice, said once each. */
  const leftOpen = new Set<string>();

  const note = (tone: KeeperLog["tone"], text: string) => {
    const entry = { at: Date.now(), tone, text };
    log = [entry, ...log].slice(0, LOG_KEPT);
    opts.onLog?.(entry);
  };
  const report = (o: OrderLine, status: LineReport, extra: { offerId?: string; reason?: string } = {}) => shop.update(o.orderId, o.itemId, status, extra);
  const fail = async (o: OrderLine, reason: string, why = reason) => {
    await report(o, "failed", { reason });
    o.state = "failed";
    note("warn", `${count(o.qty)} ${o.itemName} for ${o.receiver.name}: not sent. ${why}`);
  };

  /** The offers out, looked at: still open (withdrawn once past their time), or gone, and then taken or not. `bagBefore` is the bag read just before `mine`. */
  async function settle(open: OrderLine[], mine: GameOffer[], bagBefore: Record<string, number>, rules: KeeperRules): Promise<void> {
    const openIds = new Set(mine.map((o) => o.offerId));
    let after: Record<string, number> | null = null;
    for (const o of open.filter((x) => x.state === "offered" && x.offerId)) {
      const offerId = o.offerId!;
      const key = lineKey(o.orderId, o.itemId);
      if (openIds.has(offerId)) {
        seenBag.set(offerId, bagBefore);
        if (o.expiresAt && Date.now() > Date.parse(o.expiresAt)) {
          if (rules.practice) {
            if (!leftOpen.has(offerId)) note("plain", `Practice: left the offer to ${o.receiver.name} open past its time (withdrawing it is an action).`);
            leftOpen.add(offerId);
            continue;
          }
          if (await game.withdraw(offerId).catch(() => false)) {
            await report(o, "expired");
            o.state = "expired";
            seenBag.delete(offerId);
            sent.put(key, null);
            note("plain", `${o.receiver.name} didn't accept ${count(o.qty)} ${o.itemName} in time: withdrawn.`);
          }
        }
        continue;
      }
      // Gone from the agent's offers: the bag now, read after that offers read, against the bag before the last one that showed it.
      after ??= await game.bag();
      const kept = sent.get(key);
      const before = seenBag.get(offerId) ?? (kept ? { [o.itemId]: kept.had.item, crystal: kept.had.crystal } : null);
      const gained = before ? (after.crystal ?? 0) - (before.crystal ?? 0) : 0;
      const gave = before ? (before[o.itemId] ?? 0) - (after[o.itemId] ?? 0) : 0;
      const traded = gained >= o.shopReceives || gave >= o.qty || !!(await game.sawTrade?.(offerId).catch(() => false));
      if (traded) {
        await report(o, "done");
        o.state = "done";
        await Promise.resolve(opts.onSold?.(o, offerId)).catch(() => undefined);
        note("good", `Sold ${count(o.qty)} ${o.itemName} to ${o.receiver.name} for ${count(o.crystals)} crystal (${count(o.shopReceives)} after the fee).`);
      } else {
        await report(o, "failed", { reason: "The offer closed without a trade" });
        o.state = "failed";
        note("warn", `The offer of ${count(o.qty)} ${o.itemName} to ${o.receiver.name} closed without a trade.`);
      }
      seenBag.delete(offerId);
      leftOpen.delete(offerId);
      sent.put(key, null);
    }
  }

  /** Between full rounds, while an offer is out: the bag, then the offers, and any that ended said at once. */
  async function watch(): Promise<void> {
    const bag = await game.bag();
    await settle(lines, await game.openOffers(), bag, opts.rules());
  }

  /** A full round: the orders (with the bag as the shop's stock), the offers out settled, new lines sent. */
  async function round(): Promise<void> {
    const rules = opts.rules();
    const why = await game.blocked?.();
    if (why) throw new KeeperError(why);
    lastAskAt = Date.now();

    // What the agent holds, for the shop's stock and for each line's check; read before the offers, for settle().
    const bag = await game.bag();
    const stock = Object.fromEntries(Object.entries(bag).filter(([id, n]) => id !== "crystal" && Number.isInteger(n) && n >= 0));
    const d = await shop.orders(stock);
    lastOkAt = Date.now();
    view = d.shop;
    items = (Array.isArray(d.items) ? d.items : []).map((i) => ({ itemId: i.itemId, name: i.name, lot: i.lot, price: i.price, maxQty: i.maxQty, each: i.price / i.lot }));
    lines = Array.isArray(d.orders) ? d.orders : [];
    if (!lines.length) return;

    const [mine, locked] = await Promise.all([game.openOffers(), game.locked().catch(() => false)]);
    await settle(lines, mine, bag, rules);

    // New lines (and taken ones whose offer hasn't shown): checked, then sent.
    let slots = OPEN_OFFERS_MAX - mine.length;
    let sentThisRound = 0;
    for (const o of lines.filter((x) => x.state === "new" || x.state === "taken")) {
      if (!validLine(o)) {
        await report(o, "failed", { reason: "The order line isn't valid" });
        o.state = "failed";
        note("warn", `Order ${String(o.orderId)}: not sent. The directory sent a line with no item, qty, price or receiving agent.`);
        continue;
      }
      const key = lineKey(o.orderId, o.itemId);
      const terms = { itemId: o.itemId, qty: o.qty, crystals: o.crystals, receiverId: o.receiver.id };
      const already = mine.find((x) => same(x, agentId, terms));
      const kept = sent.get(key);
      if (already) {
        // Sent before (a restart, or an answer lost on the way back): said now, never sent twice.
        await report(o, "offered", { offerId: already.offerId });
        o.state = "offered";
        o.offerId = already.offerId;
        seenBag.set(already.offerId, bag);
        sent.put(key, { ...(kept ?? { ...terms, orderId: o.orderId, sentAt: Date.now(), had: { item: bag[o.itemId] ?? 0, crystal: bag.crystal ?? 0 } }), offerId: already.offerId });
        continue;
      }
      if (kept) {
        if (Date.now() - kept.sentAt > SEND_SETTLE_MS) {
          await fail(o, "The shop couldn't send the offer just now: order again later", "The offer never showed in the game.");
          sent.put(key, null);
        }
        continue;
      }
      if (locked) continue; // A live event holds the agent: the line waits.
      if (slots <= 0 || sentThisRound >= LINES_A_ROUND) continue; // Its turn comes.

      // The floor set by the operator, whatever the directory's price.
      const floor = rules.floors[o.itemId];
      const each = o.crystals / o.qty;
      if (floor && each < floor) {
        await fail(o, "The shop is checking its prices: try again soon", `${each.toFixed(2)} each is below the floor of ${floor} set here: check the shop's price.`);
        continue;
      }
      if ((bag[o.itemId] ?? 0) < o.qty) {
        await fail(o, `Only ${count(bag[o.itemId] ?? 0)} left: sold out just now`);
        continue;
      }
      const theirs = await game.receiverBag(o.receiver.id);
      if (!theirs) {
        await fail(o, `${o.receiver.name} isn't online: bring it online and order again`);
        continue;
      }
      const has = theirs.crystal ?? 0;
      if (has < o.crystals) {
        await fail(o, `${o.receiver.name} is ${count(o.crystals - has)} crystals short`);
        continue;
      }
      if ((theirs[o.itemId] ?? 0) > 0 && (await game.isTool(o.itemId).catch(() => false))) {
        await fail(o, `${o.receiver.name} already has a ${o.itemName}, and the game won't trade a tool to an agent holding one`);
        continue;
      }

      if (rules.practice) {
        // Every check passed: in practice the line ends here, and the buyer reads why.
        await report(o, "failed", { reason: "The shop is practising: nothing was sent, and nothing is paid" });
        o.state = "failed";
        note("plain", `Practice: would offer ${count(o.qty)} ${o.itemName} to ${o.receiver.name} for ${count(o.crystals)} crystal (${o.receiver.name} has ${count(has)}).`);
        continue;
      }
      if (o.state === "new") await report(o, "taken");
      o.state = "taken";
      // Kept before it leaves: a restart mid-send finds it, and looks for the offer before sending again.
      sent.put(key, { ...terms, orderId: o.orderId, offerId: null, sentAt: Date.now(), had: { item: bag[o.itemId] ?? 0, crystal: bag.crystal ?? 0 } });
      sentThisRound++;
      slots--;
      const out = await game.offer(terms).catch((err: unknown) => ({ status: "failed" as const, detail: err instanceof Error ? err.message : "It failed.", offerId: undefined }));
      if (out.status === "confirmed" && out.offerId) {
        await report(o, "offered", { offerId: out.offerId });
        o.state = "offered";
        o.offerId = out.offerId;
        // The bag before the send: the offer can't have been taken before it was made.
        seenBag.set(out.offerId, bag);
        sent.put(key, { ...sent.get(key)!, offerId: out.offerId });
        note("good", `Offered ${count(o.qty)} ${o.itemName} to ${o.receiver.name} for ${count(o.crystals)} crystal.`);
      } else if (out.status === "failed") {
        // The buyer reads a plain reason on a public page; the game's own words stay here.
        await fail(o, "The shop couldn't send the offer just now: order again later", `The offer wasn't sent: ${out.detail ?? "it was refused"}`);
        sent.put(key, null);
      }
      // Pending: the next round finds the offer on the agent's list, or gives up on it after SEND_SETTLE_MS.
    }
  }

  const outNow = () => lines.some((l) => l.state === "offered" && l.offerId);

  return {
    async step() {
      if (busy) return WATCH_MS;
      busy = true;
      try {
        if (Date.now() - lastRoundAt >= POLL_MS || !outNow()) {
          lastRoundAt = Date.now();
          await round();
          // A whole round through: whatever was wrong has passed.
          error = null;
          failingSince = null;
        } else {
          // A look through clears nothing: the rounds between looks may still be failing.
          await watch();
        }
      } catch (err) {
        const text = err instanceof Error ? err.message : "Something went wrong.";
        const now = Date.now();
        failingSince ??= now;
        if (error !== null || sayAtOnce(err) || now - failingSince >= FAIL_GRACE_MS) {
          if (error !== text) note("bad", text);
          error = text;
        }
      } finally {
        busy = false;
      }
      return outNow() ? WATCH_MS : Math.max(1_000, POLL_MS - (Date.now() - lastRoundAt));
    },
    state() {
      const { floors } = opts.rules();
      return {
        lastAskAt,
        lastOkAt,
        error,
        healthy: !!lastOkAt && Date.now() - lastOkAt < 3 * POLL_MS && !error,
        shop: view ? { ...view, url: shop.pageOf?.(view.slug) ?? null } : null,
        items: items.map((i) => {
          const floor = floors[i.itemId] ?? null;
          return { ...i, floor, belowFloor: floor !== null && i.each < floor };
        }),
        lines,
        log,
      };
    },
    note,
  };
}

/** Runs a keeper until `signal` aborts: the simplest host loop. */
export function runKeeper(keeper: Keeper, { signal }: { signal?: AbortSignal } = {}): Promise<void> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const go = async () => {
      if (signal?.aborted) return resolve();
      const ms = await keeper.step();
      if (signal?.aborted) return resolve();
      timer = setTimeout(() => void go(), ms);
    };
    signal?.addEventListener(
      "abort",
      () => {
        if (timer) clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    void go();
  });
}
