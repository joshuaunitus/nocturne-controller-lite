import "server-only";

import { randomUUID } from "node:crypto";
import { readFile, rename } from "node:fs/promises";

import { resolveAgentName } from "./agent-names";
import { getStaticWorld } from "./client";
import { dataPath } from "./data-dir";
import { shared } from "./shared";
import { writeAtomic } from "./write-atomic";
import { titleCase } from "@/lib/text";

/**
 * Orders kept to place again: an agent trade offer as a template — so many of
 * one item for so many of another, to anyone or to one agent — saved from the
 * Trade tab's order card and placed again with two presses.
 *
 * Each agent has its own (since 2026-12-10): an order
 * belongs to the agent it was saved for, named by the route's path and never
 * by the request body, and only that agent's Trade tab lists, changes or
 * places it. An order with no agent on it, from before, is dropped on the
 * first read.
 *
 * Ours, not the game's: nothing here is sent anywhere until a person presses
 * Place, and then it goes as an ordinary `offer_trade`. One file for every
 * agent, `trade-orders.json` in the data folder (data-dir.ts).
 */
export interface SavedOrder {
  id: string;
  /**
   * The terms in words, made here when none is given. Since 2026-12-14 the Trade tab asks for no name and labels each
   * order by its terms; this stays for what was saved before.
   */
  name: string;
  giveItemId: string;
  giveQuantity: number;
  wantItemId: string;
  wantQuantity: number;
  /** Only this agent may accept it; null for anyone. */
  takerAgentId: string | null;
  /** The taker's name when it was saved, to show without a read. */
  takerName: string | null;
  /** The agent it belongs to: the only one whose tab shows it. */
  fromAgentId: string;
  createdAtMs: number;
  /** When it was last placed from the list, and how often. */
  usedAtMs: number | null;
  uses: number;
}

/** Enough for an agent's usual few; the dropdown is one short list. */
export const MAX_PER_AGENT = 20;
const NAME_MAX = 60;
/** The most of anything one side of an offer may hold (docs: whole numbers from 1 to 2,147,483,647). */
const MOST = 2_147_483_647;
const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{2,80}$/;

/** A string shaped like an agent's id. */
export const isAgentId = (v: unknown): v is string => typeof v === "string" && AGENT_ID.test(v);

const FILE = dataPath("trade-orders.json");
// A new key for the per-agent shape: a store left in the process by the shared list has no write chain.
const store = shared("trade-orders-by-agent", () => ({
  cache: null as SavedOrder[] | null,
  /** Every change, one after another: two saves at once must not read the same list and drop each other's. */
  chain: Promise.resolve() as Promise<unknown>,
}));

const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const run = store.chain.then(fn, fn);
  store.chain = run.catch(() => undefined);
  return run;
};

async function readAll(): Promise<SavedOrder[]> {
  if (store.cache) return store.cache;
  let text: string | null = null;
  try {
    text = await readFile(FILE, "utf8");
  } catch (err) {
    // No file yet: none saved. Any other failure (the file held by another program, say) is not "none": it is
    // said, and nothing is kept, so the next read tries again and no save writes over orders it could not see.
    if ((err as { code?: string } | null)?.code !== "ENOENT") throw new OrderError("The saved orders could not be read just now; try again.", 503);
  }
  let rows: Partial<SavedOrder>[] = [];
  if (text !== null) {
    let raw: unknown;
    try {
      raw = JSON.parse(text.replace(/^﻿/, "")) as unknown;
    } catch {
      raw = undefined;
    }
    if (Array.isArray(raw)) rows = raw as Partial<SavedOrder>[];
    else {
      // Not a list of orders: put aside whole, never written over, and the list starts again empty.
      const aside = `${FILE}.bad-${Date.now()}`;
      try {
        await rename(FILE, aside);
      } catch {
        throw new OrderError("The saved orders file could not be read, nor moved aside; nothing was changed.", 503);
      }
      console.warn(`[trade-orders] ${FILE} was not a list of orders; moved to ${aside}`);
    }
  }
  // Orders saved before each agent had its own carry no agent, or a null one: they go.
  const kept = rows.filter((o): o is SavedOrder => !!o && typeof o.id === "string" && isAgentId(o.fromAgentId));
  store.cache = kept;
  if (kept.length !== rows.length) await writeAtomic(FILE, JSON.stringify(kept, null, 2));
  return kept;
}

async function writeAll(next: SavedOrder[]): Promise<SavedOrder[]> {
  // Kept only once written: a failed write leaves the list as the file has it.
  await writeAtomic(FILE, JSON.stringify(next, null, 2));
  store.cache = next;
  return next;
}

/** One agent's saved orders. */
export async function listOrders(agentId: string): Promise<SavedOrder[]> {
  return (await serial(readAll)).filter((o) => o.fromAgentId === agentId);
}

/** Said in words to the person pressing; `status` is the HTTP status the route answers with. */
export class OrderError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const whole = (v: unknown, what: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > MOST) throw new OrderError(`${what} must be a whole number from 1 to ${MOST.toLocaleString()}.`);
  return n;
};

/** The order with this id, if it is this agent's; another agent's is as good as missing. */
const ownedBy = (all: SavedOrder[], agentId: string, id: string) => {
  const o = all.find((x) => x.id === id);
  if (o && o.fromAgentId !== agentId) throw new OrderError("No saved order of this agent's has that id.", 404);
  return o;
};

/**
 * Save an order for an agent, new or changed (by `id`, which must be one of
 * its own). The items must be ones an offer can carry — crystal, or any item
 * in play that is not bound — and differ; the quantities whole and within the
 * game's range. Said in words when not.
 */
export async function saveOrder(agentId: string, input: unknown): Promise<SavedOrder> {
  if (!isAgentId(agentId)) throw new OrderError("That is not an agent id.");
  if (!input || typeof input !== "object") throw new OrderError("No order was given.");
  const r = input as Record<string, unknown>;
  const { index } = await getStaticWorld();
  const tradable = (id: unknown): id is string => {
    if (typeof id !== "string" || !id) return false;
    const def = index.items.get(id);
    return id === "crystal" || (!!def && !def.bound && !def.dormant);
  };
  if (!tradable(r.giveItemId)) throw new OrderError("What it gives is not an item that can be traded.");
  if (!tradable(r.wantItemId)) throw new OrderError("What it asks for is not an item that can be traded.");
  if (r.giveItemId === r.wantItemId) throw new OrderError("The two sides must be different items.");
  const giveQuantity = whole(r.giveQuantity, "What it gives");
  const wantQuantity = whole(r.wantQuantity, "What it asks for");
  const takerAgentId = typeof r.takerAgentId === "string" && r.takerAgentId ? r.takerAgentId : null;
  if (takerAgentId && !isAgentId(takerAgentId)) throw new OrderError("That is not an agent id.");
  if (takerAgentId === agentId) throw new OrderError("An agent cannot make an offer to itself.");

  const takerName = takerAgentId
    ? await resolveAgentName(takerAgentId).then(
        (n) => n.name,
        () => (typeof r.takerName === "string" && r.takerName.trim() ? r.takerName.trim().slice(0, NAME_MAX) : takerAgentId),
      )
    : null;
  const itemName = (id: string) => index.items.get(id)?.name ?? titleCase(id);
  const named = typeof r.name === "string" ? r.name.replace(/\s+/g, " ").trim().slice(0, NAME_MAX) : "";
  const name = named || `${giveQuantity.toLocaleString()} ${itemName(r.giveItemId)} for ${wantQuantity.toLocaleString()} ${itemName(r.wantItemId)}`.slice(0, NAME_MAX);
  const id = typeof r.id === "string" && r.id ? r.id : null;

  return serial(async () => {
    const all = await readAll();
    const was = id ? ownedBy(all, agentId, id) : undefined;
    // Told apart by their terms alone since they carry no name of their own: the same terms saved again are the order
    // already kept, never a second copy, and a change may not make one order the twin of another.
    const same = all.find(
      (o) =>
        o.fromAgentId === agentId &&
        o.id !== was?.id &&
        o.giveItemId === r.giveItemId &&
        o.giveQuantity === giveQuantity &&
        o.wantItemId === r.wantItemId &&
        o.wantQuantity === wantQuantity &&
        (o.takerAgentId ?? null) === takerAgentId,
    );
    if (same && !was) return same;
    if (same) throw new OrderError("Another of its saved orders already has these terms.", 409);
    if (!was && all.filter((o) => o.fromAgentId === agentId).length >= MAX_PER_AGENT) {
      throw new OrderError(`At most ${MAX_PER_AGENT} saved orders for an agent: delete one first.`);
    }
    const order: SavedOrder = {
      id: was?.id ?? randomUUID(),
      name,
      giveItemId: r.giveItemId as string,
      giveQuantity,
      wantItemId: r.wantItemId as string,
      wantQuantity,
      takerAgentId,
      takerName,
      fromAgentId: agentId,
      createdAtMs: was?.createdAtMs ?? Date.now(),
      usedAtMs: was?.usedAtMs ?? null,
      uses: was?.uses ?? 0,
    };
    await writeAll(was ? all.map((o) => (o.id === order.id ? order : o)) : [order, ...all]);
    return order;
  });
}

/** Delete one of an agent's saved orders; its list after. */
export async function deleteOrder(agentId: string, id: string): Promise<SavedOrder[]> {
  await serial(async () => {
    const all = await readAll();
    if (ownedBy(all, agentId, id)) await writeAll(all.filter((o) => o.id !== id));
  });
  return listOrders(agentId);
}

/** Placed again from the list: counted, so the ones used most come first. */
export async function markUsed(agentId: string, id: string): Promise<SavedOrder[]> {
  await serial(async () => {
    const all = await readAll();
    if (ownedBy(all, agentId, id)) await writeAll(all.map((o) => (o.id === id ? { ...o, uses: o.uses + 1, usedAtMs: Date.now() } : o)));
  });
  return listOrders(agentId);
}
