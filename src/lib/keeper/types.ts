/**
 * What a shop keeper works with: the shop's orders on one side, the agent in the game on the other, and a little
 * kept between runs. A host (Controller Lite, or any program that already drives an agent) gives it these three;
 * the keeper's rules are in core.ts.
 */

/** Where an order line stands, in the directory's words. */
export type LineState = "new" | "taken" | "offered" | "done" | "failed" | "expired";

/** One item for one receiving agent: one named offer in the game. */
export interface OrderLine {
  orderId: string;
  itemId: string;
  itemName: string;
  receiver: { id: string; name: string };
  qty: number;
  /** What the receiving agent pays, in crystal. */
  crystals: number;
  /** What the shop's agent gets after the game's fee. */
  shopReceives: number;
  state: LineState | (string & {});
  offerId: string | null;
  expiresAt: string | null;
}

export interface ShopItem {
  itemId: string;
  name: string;
  lot: number;
  /** The price of one lot, in crystal. */
  price: number;
  maxQty: number;
  stock: number | null;
}

/** What `shop_orders` answers: the shop, what it sells, and its open order lines, oldest first. */
export interface ShopView {
  shop: { id: string; slug: string; name: string; open: boolean };
  items: ShopItem[];
  orders: OrderLine[];
}

/** How a line went, as `shop_order_update` takes it. */
export type LineReport = "taken" | "offered" | "done" | "failed" | "expired";

/** The shop's side: the directory, over MCP (directory.ts), or anything that keeps orders the same way. */
export interface Shop {
  /** The open lines, and the shop's items. `stock` is what the shop's agent holds now, by item id. */
  orders(stock: Record<string, number>): Promise<ShopView>;
  /** Says how one line went. `reason`, with failed, is read by the buyer on a public page. */
  update(orderId: string, itemId: string, status: LineReport, extra?: { offerId?: string; reason?: string }): Promise<void>;
  /** The shop's page, for a link. */
  pageOf?(slug: string): string;
}

/** A trade offer in the game, in the skill's fields. */
export interface GameOffer {
  offerId: string;
  makerAgentId: string;
  giveItemId: string;
  giveQuantity: number;
  wantItemId: string;
  wantQuantity: number;
  takerAgentId: string | null;
}

export interface OfferTerms {
  itemId: string;
  qty: number;
  crystals: number;
  receiverId: string;
}

export interface SendOutcome {
  /** Confirmed: the game shows the offer (give its id). Pending: sent, not seen yet. Failed: refused or not sent. */
  status: "confirmed" | "pending" | "failed";
  offerId?: string;
  detail?: string;
}

/**
 * The agent's side, through whatever already drives it. The game gives an agent one control session at a time and a
 * new one ends the old, so a keeper never opens its own: it sends through the host's.
 */
export interface Game {
  /** A reason the keeper can't act for the agent now (not under control here, say), or null. Checked every round. */
  blocked?(): string | null | Promise<string | null>;
  /** The agent's own bag, by item id, crystal included. */
  bag(): Promise<Record<string, number>>;
  /** Another agent's public bag; null while it's offline. */
  receiverBag(agentId: string): Promise<Record<string, number> | null>;
  /** The agent's own open offers, named ones included. */
  openOffers(): Promise<GameOffer[]>;
  /** Makes a named offer: the line's item and qty, for its crystals, to its receiving agent only. */
  offer(terms: OfferTerms): Promise<SendOutcome>;
  /** Withdraws one of the agent's offers. True once the game shows it gone. */
  withdraw(offerId: string): Promise<boolean>;
  /** Whether a live event holds the agent, so common actions (trades among them) have no effect. */
  locked(): Promise<boolean>;
  /** Whether an item is a tool: the game won't trade a tool to an agent already holding one. */
  isTool(itemId: string): Promise<boolean>;
  /** Optional: whether the agent's recent events say the trade went. A lucky read only (events keep about half a second). */
  sawTrade?(offerId: string): Promise<boolean>;
}

/** An offer the keeper sent, kept to tell how it ended: what it was for, and the agent's bag when it went. */
export interface SentOffer {
  orderId: string;
  itemId: string;
  qty: number;
  crystals: number;
  receiverId: string;
  offerId: string | null;
  sentAt: number;
  /** How many of the item and of crystal the agent held just before sending. */
  had: { item: number; crystal: number };
}

/** Offers sent, by order line ("<orderId>|<itemId>"), kept across restarts so nothing is ever sent twice. */
export interface SentStore {
  get(key: string): SentOffer | undefined;
  put(key: string, value: SentOffer | null): void;
}

/** The operator's rules, read afresh every round. */
export interface KeeperRules {
  /** The lowest price each, in crystal, by item id: a line below it is refused, whatever the shop's price says. */
  floors: Record<string, number>;
  /** Every check made and every line answered, nothing sent to the game. */
  practice: boolean;
}

export interface KeeperLog {
  at: number;
  tone: "good" | "warn" | "bad" | "plain";
  text: string;
}
