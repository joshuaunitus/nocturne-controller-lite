import "server-only";

import { readFileSync } from "node:fs";

import { createKeeper, DIRECTORY_MCP_URL, directoryShop, KeeperError, type Game, type Keeper, type KeeperState, type SentOffer, type Shop } from "@/lib/keeper";
import { readTradeOffers } from "./agent-trades";
import { BASE_URL, getContext, getInventory, getRecentEvents, getStaticWorld } from "./client";
import { inControl, submitAction } from "./control";
import { dataPath } from "./data-dir";
import { offerTaken } from "./offer-watch";
import { keptRecord } from "./persist";
import { canSeal, seal, unseal } from "./seal";
import { shared } from "./shared";
import { writeAtomic } from "./write-atomic";

/**
 * A shop's keeper, in this app: runs an agent's shop on nocturne.directory's Market. The rules are the keeper's own
 * (lib/keeper, a folder any program that drives an agent can take whole); this file gives it what it works with here:
 * the agent's own token for the directory, the game through this app's control of the agent, and a loop.
 *
 * It sends only for an agent under control here, through the same session as everything else, and never marks an
 * action as sent by hand, so the agent's automation keeps working through it. It is off until the operator switches
 * it on, and switched on resumes after a restart.
 *
 * The token is the agent's own, made by its owner on the directory's connect page, and goes only to the directory.
 * It is kept in `keeper-tokens.json`, sealed for this Windows account where the desktop app holds a key (seal.ts),
 * and never sent to the page: the page is told only whether one is saved, and its last four characters. Settings per
 * agent are in `history/keeper.json`, the offers it sent in `history/keeper-offers.json`.
 */

export interface KeeperSettings {
  enabled: boolean;
  /** The lowest price each, in crystal, the keeper sends an item for, by item id. */
  floors: Record<string, number>;
  /** Every check made and every order answered, but nothing sent to the game. */
  practice: boolean;
  updatedAt: number;
}

export interface KeeperStatus extends KeeperState {
  agentId: string;
  settings: KeeperSettings;
  running: boolean;
  token: { saved: boolean; hint: string | null; locked: boolean; sealed: boolean };
  /** Where the token goes, to say so on the page. */
  directory: string;
}

const CLIENT = { name: "nocturne-controller-lite", version: "1.0.0" };

/** The directory's MCP address: nocturne.directory's, or another for a test or a fork. */
function directoryUrl(): string {
  const v = process.env.MCITY_DIRECTORY_MCP_URL?.trim();
  if (!v) return DIRECTORY_MCP_URL;
  try {
    const u = new URL(v);
    if (u.protocol === "https:" || u.protocol === "http:") return u.toString();
  } catch {
    // Not an address: the usual one.
  }
  return DIRECTORY_MCP_URL;
}

/* ---------------------------------------------------------------- settings and offers */

const settingsKept = keptRecord<KeeperSettings>("keeper");
const offersKept = keptRecord<Record<string, SentOffer>>("keeper-offers");

export const settingsOf = (agentId: string): KeeperSettings => ({ enabled: false, floors: {}, practice: false, updatedAt: 0, ...settingsKept.get(agentId) });

const sentStore = (agentId: string) => ({
  get: (key: string) => offersKept.get(agentId)?.[key],
  put: (key: string, v: SentOffer | null) => {
    const all = { ...(offersKept.get(agentId) ?? {}) };
    if (v) all[key] = v;
    else delete all[key];
    offersKept.set(agentId, all);
  },
});

/* ---------------------------------------------------------------- the token */

interface TokenOnDisk {
  token?: string;
  sealed?: string;
  hint: string;
  savedAt: number;
}

const TOKENS = dataPath("keeper-tokens.json");
const about = (agentId: string) => `keeper-token:${agentId}`;
const tokens = shared("keeper-tokens", () => ({ data: null as Record<string, TokenOnDisk> | null }));

function tokensOnDisk(): Record<string, TokenOnDisk> {
  if (tokens.data) return tokens.data;
  try {
    tokens.data = JSON.parse(readFileSync(TOKENS, "utf8")) as Record<string, TokenOnDisk>;
  } catch {
    tokens.data = {};
  }
  return tokens.data;
}
const saveTokens = () => writeAtomic(TOKENS, JSON.stringify(tokensOnDisk()));

function onDisk(token: string): TokenOnDisk {
  return { hint: token.slice(-4), savedAt: Date.now(), token };
}

/** The agent's token, opened; sealed on the way where it can be and isn't yet. */
function tokenOf(agentId: string): { kind: "none" } | { kind: "locked" } | { kind: "ok"; token: string } {
  const t = tokensOnDisk()[agentId];
  if (!t) return { kind: "none" };
  if (t.sealed) {
    const open = unseal(t.sealed, about(agentId));
    if (!open) return { kind: "locked" };
    if (!open.current && canSeal()) {
      tokensOnDisk()[agentId] = { ...t, sealed: seal(open.text, about(agentId)) };
      void saveTokens().catch(() => undefined);
    }
    return { kind: "ok", token: open.text };
  }
  if (!t.token) return { kind: "none" };
  if (canSeal()) {
    tokensOnDisk()[agentId] = { hint: t.hint, savedAt: t.savedAt, sealed: seal(t.token, about(agentId)) };
    void saveTokens().catch(() => undefined);
  }
  return { kind: "ok", token: t.token };
}

async function setToken(agentId: string, token: string | null): Promise<void> {
  const all = tokensOnDisk();
  if (token === null) delete all[agentId];
  else {
    const t = onDisk(token);
    all[agentId] = canSeal() ? { hint: t.hint, savedAt: t.savedAt, sealed: seal(token, about(agentId)) } : t;
  }
  await saveTokens();
  const r = runtimes.get(agentId);
  if (r) (r.shop = null), (r.shopFor = null);
}

/* ---------------------------------------------------------------- the game, through this app */

/** A receiving agent's public bag: null while it's offline (the game answers 404 then). Read plainly, so no log of ours takes it in. */
async function publicBag(agentId: string): Promise<Record<string, number> | null> {
  const res = await fetch(`${BASE_URL}/api/skill/agents/${encodeURIComponent(agentId)}/inventory`, { headers: { accept: "application/json" }, cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new KeeperError(`The game didn't answer for the receiving agent (HTTP ${res.status}).`);
  const body = (await res.json()) as { inventory?: Record<string, number> };
  return body.inventory ?? {};
}

function gameOf(agentId: string): Game {
  return {
    blocked: () => (inControl(agentId) ? null : "This agent isn't under control here: arm it on its Controller tab first."),
    bag: async () => (await getInventory(agentId)).inventory,
    receiverBag: publicBag,
    async openOffers() {
      // Named offers are left out of the public list: only with the agent's key or session.
      const read = await readTradeOffers(agentId);
      if (read.via === "public") throw new KeeperError("This agent's offers can't be read without its key here.");
      return read.offers.filter((o) => o.makerAgentId === agentId);
    },
    async offer(t) {
      const out = await submitAction(
        agentId,
        { kind: "offer_trade", giveItemId: t.itemId, giveQuantity: t.qty, wantItemId: "crystal", wantQuantity: t.crystals, takerAgentId: t.receiverId },
        { confirm: true },
      );
      return { status: out.status, offerId: out.offerId, detail: out.detail };
    },
    async withdraw(offerId) {
      const out = await submitAction(agentId, { kind: "cancel_trade", offerId }, { confirm: true });
      return out.status === "confirmed";
    },
    locked: async () => !!(await getContext(agentId)).agent.activeModule?.locksCommonActions,
    isTool: async (itemId) => !!(await getStaticWorld()).content.items.find((i) => i.id === itemId)?.tool,
    async sawTrade(offerId) {
      // The agent's events keep a line about half a second: a lucky read only.
      const events = await getRecentEvents(agentId, 50);
      return (events.recentEvents ?? []).some((e) => {
        const p = e.payload as { kind?: string; offerId?: string } | undefined;
        return p?.kind === "peer_trade_completed" && p.offerId === offerId;
      });
    },
  };
}

/* ---------------------------------------------------------------- the loop */

interface Runtime {
  keeper: Keeper;
  timer: ReturnType<typeof setTimeout> | null;
  /** The directory, with the token it was made for. */
  shop: Shop | null;
  shopFor: string | null;
}
const runtimes = shared("keeper-runtimes", () => new Map<string, Runtime>());

function rt(agentId: string): Runtime {
  let r = runtimes.get(agentId);
  if (r) return r;
  const url = directoryUrl();
  const origin = new URL(url).origin;
  // The directory, made afresh when the token changes.
  const current = (): Shop => {
    const t = tokenOf(agentId);
    if (t.kind === "none") throw new KeeperError("Save this agent's own token for the directory first.");
    if (t.kind === "locked") throw new KeeperError("The saved token can't be opened on this computer: paste it again.");
    const key = `${url}|${t.token}`;
    if (!r!.shop || r!.shopFor !== key) {
      r!.shop = directoryShop({ agentId, token: t.token, url, client: CLIENT });
      r!.shopFor = key;
    }
    return r!.shop;
  };
  const shop: Shop = {
    orders: (stock) => current().orders(stock),
    update: (orderId, itemId, status, extra) => current().update(orderId, itemId, status, extra),
    pageOf: (slug) => `${origin}/market/shops/${encodeURIComponent(slug)}`,
  };
  const keeper = createKeeper({
    agentId,
    game: gameOf(agentId),
    shop,
    sent: sentStore(agentId),
    rules: () => {
      const s = settingsOf(agentId);
      return { floors: s.floors, practice: s.practice };
    },
    // A sale goes in the ledger as any taken offer of ours does.
    onSold: (o, offerId) =>
      offerTaken(
        {
          offerId,
          makerAgentId: agentId,
          giveItemId: o.itemId,
          giveQuantity: o.qty,
          wantItemId: "crystal",
          wantQuantity: o.crystals,
          makerReceives: o.shopReceives,
          takerAgentId: o.receiver.id,
        },
        o.receiver.id,
      ),
  });
  r = { keeper, timer: null, shop: null, shopFor: null };
  runtimes.set(agentId, r);
  return r;
}

function schedule(agentId: string, ms: number): void {
  const r = rt(agentId);
  if (r.timer) clearTimeout(r.timer);
  r.timer = setTimeout(() => void tick(agentId), ms);
}

async function tick(agentId: string): Promise<void> {
  const r = rt(agentId);
  r.timer = null;
  if (!settingsOf(agentId).enabled) return;
  const next = await r.keeper.step();
  if (settingsOf(agentId).enabled && !r.timer) schedule(agentId, next);
}

/** Every agent whose keeper was on when the server stopped, started again (instrumentation.ts). */
export function startKeepers(): void {
  for (const [agentId, s] of Object.entries(settingsKept.all())) if (s?.enabled) schedule(agentId, 5_000);
}

/* ---------------------------------------------------------------- for the page */

const FLOOR_ID = /^[a-z0-9_]{1,80}$/;
/** A token as the directory makes them: one word of printable characters. */
const TOKEN = /^[\x21-\x7e]{16,512}$/;

export type KeeperPatch = Partial<Pick<KeeperSettings, "enabled" | "floors" | "practice">> & { token?: string | null };

/** Changes the keeper's settings for an agent: on or off, practice, its floors, its token. */
export async function setKeeper(agentId: string, patch: KeeperPatch): Promise<{ ok: true; status: KeeperStatus } | { ok: false; error: string }> {
  const r = rt(agentId);
  if (patch.token !== undefined) {
    const token = patch.token === null ? null : patch.token.trim();
    if (token !== null && !TOKEN.test(token)) return { ok: false, error: "That isn't a token: copy the whole of it from the directory's connect page." };
    await setToken(agentId, token);
    r.keeper.note("plain", token ? `Token saved (ending ${token.slice(-4)}).` : "Token removed.");
  }
  const was = settingsOf(agentId);
  const floors = patch.floors
    ? Object.fromEntries(Object.entries(patch.floors).filter(([id, v]) => FLOOR_ID.test(id) && typeof v === "number" && Number.isFinite(v) && v > 0))
    : was.floors;
  const hasToken = tokenOf(agentId).kind === "ok";
  if (patch.enabled && !hasToken) return { ok: false, error: "Save this agent's own token for the directory first." };
  const next: KeeperSettings = {
    // A token taken away switches it off: it has nothing to ask with.
    enabled: (patch.enabled ?? was.enabled) && hasToken,
    floors,
    practice: patch.practice ?? was.practice,
    updatedAt: Date.now(),
  };
  settingsKept.set(agentId, next);
  if (next.practice !== was.practice && next.enabled && was.enabled) {
    r.keeper.note("plain", next.practice ? "Practice on: orders are checked and answered, nothing is sent." : "Practice off: orders are sent for real.");
  }
  if (next.enabled && !was.enabled) {
    r.keeper.note("plain", next.practice ? "Keeper switched on, practising." : "Keeper switched on.");
    schedule(agentId, 0);
  } else if (!next.enabled && was.enabled) {
    r.keeper.note("plain", "Keeper switched off: the shop takes no orders until it's on again.");
    if (r.timer) clearTimeout(r.timer);
    r.timer = null;
  }
  return { ok: true, status: keeperStatus(agentId) };
}

export function keeperStatus(agentId: string): KeeperStatus {
  const s = settingsOf(agentId);
  const state = rt(agentId).keeper.state();
  const saved = tokensOnDisk()[agentId];
  const t = tokenOf(agentId);
  return {
    ...state,
    agentId,
    settings: s,
    running: s.enabled && state.healthy,
    error: s.enabled ? state.error : null,
    token: { saved: !!saved, hint: saved?.hint ?? null, locked: t.kind === "locked", sealed: !!saved?.sealed },
    directory: new URL(directoryUrl()).host,
  };
}
