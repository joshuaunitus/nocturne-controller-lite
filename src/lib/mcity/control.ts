import "server-only";

import { readFile } from "node:fs/promises";

import {
  BASE_URL,
  McityError,
  getContext,
  getInventory,
  getMapAgents,
  getMerchants,
  getNeeds,
  getProgression,
  getRecentEvents,
  getStaticWorld,
} from "./client";
import type { ControlSession, GameEvent, Merchant } from "./types";
import type { TradeOffer } from "./agent-trades";
import { allTokens, claimableStatus, credentialsRevision } from "./credentials";
import { canSeal, seal, unseal } from "./seal";
import { resolveAgentName } from "./agent-names";
import { noteSending, noteTransaction, settleSending, type TransactionKind } from "./ledger";
import { noteTrade } from "./itemlog";
import { heldAction } from "./safety-stop";
import { shared } from "./shared";
import { noteLine, noteRateLimit, quietFor } from "./speech-limits";
import { noteWalkOrder } from "./walk-orders";
import { addressProblem, WALLET_FIELDS, type AgentWallet, type WalletAddresses } from "./wallet-rules";
import { writeAtomic } from "./write-atomic";
import { titleCase } from "@/lib/text";
import { dataPath } from "./data-dir";

/**
 * Control leases and world actions.
 *
 * Two things make this different from every read in the app:
 *
 * 1. It needs credentials. The API token mints a lease over an agent, so it is
 *    read from the environment or the key store, kept in server memory, and
 *    never sent to the browser.
 * 2. The lease is exclusive. While it is held, the game's own AI runtime is not
 *    driving that agent — so leases are taken on demand rather than on load.
 *
 * There is no push channel, so an action is confirmed by polling: the event
 * log first, for the game's own refusal (action_failed), then the agent's state,
 * for the action's own effect — a craft's outputs, a trade's goods leaving the
 * bag — never just any change, which something else (a job's pull, a transfer
 * arriving) can make meanwhile.
 */

const CONFIRM_TIMEOUT_MS = 20_000;
const VERIFY_LIMIT = 40;

export interface SpeakOutcome {
  status: "delivered" | "failed" | "pending";
  reason?: string;
  /** Rate limited: how long the game says to wait before the next line. */
  retryAfterMs?: number;
  /** The conversation it went into, as the game's own event named it — a new one, for the first line to someone. */
  threadId?: string;
}

/** The wait a refusal names, wherever in it the game put it. */
function retryAfterOf(p: Record<string, unknown>): number | null {
  for (const v of [p.retryAfterMs, (p.details as Record<string, unknown> | undefined)?.retryAfterMs, (p.error as Record<string, unknown> | undefined)?.retryAfterMs]) {
    if (typeof v === "number" && v > 0) return v;
  }
  return null;
}

/** A refusal for a line, noting any wait the game asked for. */
function refused(agentId: string, p: Record<string, unknown>, fallback: string): SpeakOutcome {
  const wait = retryAfterOf(p);
  if (wait) noteRateLimit(agentId, wait);
  return { status: "failed", reason: String(p.reason ?? fallback), ...(wait ? { retryAfterMs: wait } : {}) };
}

/** Turned away before the game is asked: it said to wait, and the wait is not up. */
function stillQuiet(agentId: string): SpeakOutcome | null {
  const wait = quietFor(agentId);
  return wait > 0 ? { status: "failed", reason: `The city asked for a pause — wait ${Math.ceil(wait / 1000)} s before speaking again.`, retryAfterMs: wait } : null;
}

/**
 * Send a line, and when the game turns it away at the door for speaking too
 * often, keep the wait it names.
 */
async function postLine(agentId: string, token: string, action: Record<string, unknown>): Promise<SpeakOutcome | null> {
  try {
    await postJson("/api/actions", token, action, ACTION_TIMEOUT_MS);
    return null;
  } catch (err) {
    if (err instanceof McityError && err.status === 429) {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(err.message) as Record<string, unknown>;
      } catch {
        // Not JSON: no wait named, so a short one.
      }
      return refused(agentId, { reason: "Rate limited — speaking too often.", retryAfterMs: 10_000, ...body }, "Rate limited.");
    }
    throw err;
  }
}

/**
 * agentId → the token authorized to control it, discovered via `claimable`.
 *
 * Built once and kept, because it costs a request per token. `builtAt` is the
 * credential store's revision at the time: adding or removing a key moves it,
 * which retires this map on the next read. Without that, a key added through
 * the settings screen would not be usable until the server restarted — and
 * restarting drops every lease.
 */
const tokens = shared("control-tokens", () => ({
  tokenByAgent: null as Map<string, string> | null,
  builtAt: -1,
  /** False when some token got no answer — the map may be missing agents. */
  complete: false,
  builtAtMs: 0,
  /**
   * The rebuild under way, and the credential revision it is for. Every caller
   * that found the map run out used to rebuild it for itself — each engine
   * loop, each page poll — so one expiry put a request per key in front of
   * the game once per caller. Now they wait for the one already asking.
   * Undefined, not null, on a map kept from before this field existed.
   */
  building: null as { revision: number; map: Promise<Map<string, string>> } | null,
}));

/**
 * How long a map with a gap in it is trusted. A server that boots before its
 * network does would otherwise build an empty map, keep it, and report every
 * agent as having no key until someone edited the credentials. Short, but not
 * zero: a key the game has revoked also answers nothing, and rebuilding on
 * every call would put a request per key in front of every page poll.
 */
const INCOMPLETE_REGISTRY_MS = 15_000;

/**
 * How long even a complete map is trusted. A key's agents are not fixed: an
 * owner can create a new agent under a key this server already holds, and
 * the map, keyed only to the credential store's revision, never looked
 * again — the new agent did not appear until a restart. A request per key
 * every couple of minutes is cheap.
 */
const COMPLETE_REGISTRY_MS = 2 * 60_000;

async function tokenRegistry(): Promise<Map<string, string>> {
  const revision = await credentialsRevision();
  if (
    tokens.tokenByAgent &&
    tokens.builtAt === revision &&
    Date.now() - tokens.builtAtMs < (tokens.complete ? COMPLETE_REGISTRY_MS : INCOMPLETE_REGISTRY_MS)
  ) {
    return tokens.tokenByAgent;
  }
  if (tokens.building?.revision === revision) return tokens.building.map;
  const building = rebuildRegistry(revision).finally(() => {
    if (tokens.building?.map === building) tokens.building = null;
  });
  tokens.building = { revision, map: building };
  return building;
}

async function rebuildRegistry(revision: number): Promise<Map<string, string>> {
  const all = await allTokens();
  // Every key asked at once — one after another, a rebuild took a round trip
  // per key. The answers are applied in the keys' order, as before, so an
  // agent two keys both claim still goes to the later one.
  const answers = await Promise.all(all.map((token) => claimableStatus(token)));
  const map = new Map<string, string>();
  let complete = true;
  const before = tokens.tokenByAgent;
  answers.forEach((r, i) => {
    const token = all[i];
    // A bad or expired token must not stop the others from registering.
    if (r.kind === "ok") {
      for (const id of r.agentIds) map.set(id, token);
      return;
    }
    complete = false;
    // The game did not answer for this key just now: it still controls what
    // it did. Dropping its agents for those seconds made them "not yours" —
    // an order for one was refused that way, and the watchdog and the roster
    // lost sight of two agents.
    if (r.kind === "unreachable" && before) {
      for (const [id, t] of before) if (t === token) map.set(id, token);
    }
  });
  tokens.tokenByAgent = map;
  tokens.builtAt = revision;
  tokens.complete = complete;
  tokens.builtAtMs = Date.now();
  return map;
}

export async function controllableAgentIds(): Promise<string[]> {
  return [...(await tokenRegistry()).keys()];
}

/**
 * Ask the game about every key now, rather than when the map next runs out,
 * so an agent just out of the spawn queue shows everywhere at once. What the
 * map held before (null if it was never built) and what it holds now, for the
 * caller to say what changed. A key the game does not answer keeps its agents,
 * as on any rebuild.
 */
export async function recheckControl(): Promise<{ before: string[] | null; after: string[] }> {
  const before = tokens.tokenByAgent ? [...tokens.tokenByAgent.keys()] : null;
  tokens.builtAtMs = 0;
  return { before, after: [...(await tokenRegistry()).keys()] };
}

interface HeldLease {
  /** Replaced wholesale on every heartbeat, whatever in it has changed. */
  session: ControlSession;
  heartbeat: ReturnType<typeof setInterval>;
  /** When this session was given: an agent may take a moment to be back in the world after. */
  takenAtMs: number;
}

// Shared: each lease carries a live heartbeat, and a module reload used to
// orphan them behind an empty map. See shared.ts.
const leases = shared("control-leases", () => new Map<string, HeldLease>());

/**
 * A failure of Cloudflare's, in front of the game, rather than the game's own:
 * said in a few words. Its page for a busy origin is a screenful of JSON that
 * landed whole in notes and logs, and says nothing the status does not.
 */
function frontDoorError(status: number, detail: string): string | null {
  if (status < 500) return null;
  if (detail.trimStart().startsWith("<")) return `Observer returned ${status}`;
  try {
    const j = JSON.parse(detail) as { cloudflare_error?: boolean; title?: string };
    if (j.cloudflare_error) return `Observer returned ${status}${j.title ? ` (${j.title.replace(/^Error \d+:\s*/, "")})` : ""}`;
  } catch {
    // Not JSON: the game's own words, kept.
  }
  return null;
}

async function postJson<T>(path: string, token: string, body: unknown, timeoutMs?: number): Promise<T> {
  return sendJson("POST", path, token, body, timeoutMs);
}

/**
 * How long a claim or a heartbeat may take. Callers share the one under way, so one left hanging would hold up every
 * renewal of that agent until its lease had run out. Taken by the game and not heard of here, it is simply made again.
 */
const SESSION_TIMEOUT_MS = 20_000;

async function sendJson<T>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  token: string,
  body?: unknown,
  timeoutMs?: number,
): Promise<T> {
  // A GET never carries a body: fetch refuses one outright.
  const sent = method === "GET" || body === undefined ? undefined : JSON.stringify(body);
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(sent === undefined ? {} : { "content-type": "application/json" }),
      accept: "application/json",
    },
    // oxlint-disable-next-line unicorn/no-invalid-fetch-options -- `sent` is undefined for a GET: see above.
    body: sent,
    cache: "no-store",
    signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new McityError(
      // The game's rejections carry the useful part at the end — the list of
      // what it *would* have accepted — so keep enough of it to be readable.
      frontDoorError(res.status, detail) ?? (detail.slice(0, 800) || `Observer returned ${res.status}`),
      res.status,
      path,
    );
  }
  // Some answers carry nothing; that is still an answer.
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

/**
 * One request to the observer on an agent's control session: its own lease
 * when this server holds one, else one borrowed for the request and handed
 * back. For the routes the game keeps behind control rather than the owner
 * key — an agent's group.
 */
export async function asAgent<T>(
  agentId: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  return withLease(agentId, (token) => sendJson<T>(method, path, token, body));
}

/* ---------- Leases that outlive the process ---------- */

/**
 * Held leases, mirrored to disk.
 *
 * A lease lasts about five minutes and is renewed every thirty seconds. When
 * the process dies the game does not know, so the lease stays live on its side
 * until it runs out — and a restart that asks for a fresh one may have to wait
 * that out while every automated agent stands still. Keeping the lease means a
 * restart can simply carry on renewing it: no gap, no contest with itself.
 *
 * The file holds session tokens, not API tokens: each is good for about five
 * minutes unless renewed. It is 0600 beside the credentials, sealed whole where
 * they are (seal.ts) — a token renewed for as long as the app runs is as good
 * as a key meanwhile — and an entry goes the moment its lease is handed back.
 */
const LEASE_FILE = dataPath("leases.json");
const LEASES_SEALED_AS = "leases";

const leaseDisk = shared("control-lease-disk", () => ({
  /**
   * Leases found on disk at start-up that nothing has claimed yet. Kept apart
   * from `leases` so a write made on behalf of one agent cannot erase another
   * agent's lease before the boot sweep has reached it.
   */
  adoptable: null as Map<string, ControlSession> | null,
  /** Writes run one at a time; two renames of one temp file would collide. */
  queue: Promise.resolve() as Promise<void>,
}));

function isSession(s: unknown): s is ControlSession {
  const v = s as Partial<ControlSession> | null;
  return (
    typeof v?.sessionId === "string" &&
    typeof v.token === "string" &&
    typeof v.expiresAt === "number" &&
    typeof v.heartbeatIntervalMs === "number"
  );
}

async function adoptable(): Promise<Map<string, ControlSession>> {
  if (leaseDisk.adoptable) return leaseDisk.adoptable;
  let found: [string, ControlSession][] = [];
  try {
    let parsed = JSON.parse(await readFile(LEASE_FILE, "utf8")) as Record<string, unknown>;
    // Sealed by a key not held here, they are no use: fresh sessions are asked for instead.
    if (typeof parsed.sealed === "string") parsed = JSON.parse(unseal(parsed.sealed, LEASES_SEALED_AS)?.text ?? "{}") as Record<string, unknown>;
    found = Object.entries(parsed).filter((e): e is [string, ControlSession] => isSession(e[1]));
  } catch {
    // No file: a first run, or every lease was handed back cleanly.
  }
  leaseDisk.adoptable ??= new Map(found);
  return leaseDisk.adoptable;
}

function persistLeases(): void {
  leaseDisk.queue = leaseDisk.queue
    .then(async () => {
      // Taken at write time, not call time, so a queued write never lands an
      // older picture on top of a newer one.
      const snapshot: Record<string, ControlSession> = Object.fromEntries(await adoptable());
      for (const [id, held] of leases) snapshot[id] = held.session;
      const text = JSON.stringify(snapshot, null, 2);
      await writeAtomic(LEASE_FILE, canSeal() ? JSON.stringify({ sealed: seal(text, LEASES_SEALED_AS) }) : text);
    })
    .catch(() => {
      // A failed save costs the next restart its head start, nothing more.
    });
}

/**
 * Renew a lease from a previous run. Null if the game no longer honours it.
 *
 * Throws, rather than answering null, when the game could not be reached: that
 * says nothing about the lease, and a boot that raced its own network would
 * otherwise throw away the one lease that let it resume without waiting.
 */
async function renew(saved: ControlSession): Promise<ControlSession | null> {
  if (saved.expiresAt <= Date.now()) return null;
  try {
    return await postJson<ControlSession>("/api/local-control/session/heartbeat", saved.token, {
      sessionId: saved.sessionId,
    });
  } catch (err) {
    if (err instanceof McityError) return null;
    throw err;
  }
}

/** A 4xx is the game saying no. A 5xx or a failed fetch is the network. */
const refusedByGame = (err: unknown) =>
  err instanceof McityError && (err.status ?? 0) >= 400 && (err.status ?? 0) < 500;

/**
 * Hand back leases the last run left behind for agents that are not being
 * resumed. Each one parks an agent's AI runtime until it expires; releasing it
 * lets the city drive that agent again now rather than in five minutes.
 */
export async function releaseLeftoverLeases(keep: Set<string>): Promise<void> {
  const pending = await adoptable();
  await Promise.all(
    [...pending].map(async ([agentId, saved]) => {
      if (keep.has(agentId)) return;
      pending.delete(agentId);
      await postJson("/api/local-control/session/release", saved.token, {
        sessionId: saved.sessionId,
      }).catch(() => null);
    }),
  );
  persistLeases();
}

function forget(agentId: string) {
  const held = leases.get(agentId);
  if (!held) return;
  clearInterval(held.heartbeat);
  leases.delete(agentId);
  persistLeases();
}

/** Claims under way, so that two callers at once share one session rather than the second replacing the first's. */
const acquiring = shared("control-acquiring", () => new Map<string, Promise<ControlSession>>());

function acquireLease(agentId: string, token: string): Promise<ControlSession> {
  const running = acquiring.get(agentId);
  if (running) return running;
  const claim = claimLease(agentId, token).finally(() => acquiring.delete(agentId));
  acquiring.set(agentId, claim);
  return claim;
}

async function claimLease(agentId: string, token: string): Promise<ControlSession> {
  const held = leases.get(agentId);
  if (held && Date.now() < held.session.expiresAt - 5_000) return held.session;
  forget(agentId);

  // A lease this server held before it restarted is still ours on the game's
  // side. Carrying on with it is instant; asking for a new one can be refused
  // until the old one runs out.
  const pending = await adoptable();
  const saved = pending.get(agentId);
  if (saved) {
    // Renewed before it is dropped from the pending set, so that a renewal
    // that fails for want of a network leaves it there for the next attempt.
    const renewed = await renew(saved);
    pending.delete(agentId);
    if (renewed) return installLease(agentId, renewed);
  }

  return installLease(agentId, await openSession(agentId, token));
}

/** A new control session from the game. */
async function openSession(agentId: string, token: string): Promise<ControlSession> {
  try {
    const claim = { agentId, clientInstanceId: `controller-${agentId}`, modelId: "midnight-city-controller" };
    return await postJson<ControlSession>("/api/local-control/session", token, claim, SESSION_TIMEOUT_MS);
  } catch (err) {
    // The game's 409 here came with no words at all (2026-12-15), and "Observer returned 409" told nobody anything.
    if (err instanceof McityError && err.status === 409 && err.message === "Observer returned 409") {
      throw new McityError("The game gives no control of this agent just now (409).", 409, err.endpoint);
    }
    throw err;
  }
}

function installLease(agentId: string, session: ControlSession): ControlSession {
  // The heartbeat answers with a whole lease, not an extension. In practice it
  // has kept the same session id and token and moved only the expiry, but the
  // answer replaces what we hold outright, so a rotation would be followed too.
  const heartbeat = setInterval(
    async () => {
      if (!leases.has(agentId)) return;

      const idleSince = lastUsed.get(agentId);
      if (
        armed.has(agentId) &&
        !automated.has(agentId) &&
        idleSince &&
        Date.now() - idleSince > IDLE_RELEASE_MS
      ) {
        await release(agentId, "handed back after five idle minutes").catch(() => forget(agentId));
        releasedWhileIdle.add(agentId);
        return;
      }
      await renewNow(agentId);
    },
    Math.max(5_000, session.heartbeatIntervalMs),
  );
  // Never hold the process open for a heartbeat.
  heartbeat.unref?.();

  leases.set(agentId, { session, heartbeat, takenAtMs: Date.now() });
  waiting.delete(agentId);
  asks.delete(agentId);
  persistLeases();
  return session;
}

/** When a lease was taken from us with somebody else holding the agent, and taken back: a second within the window ends it. */
const retakes = shared("control-retakes", () => new Map<string, number[]>());
const RETAKE_WINDOW_MS = 5 * 60_000;

/** Renewals under way, so a beat and an action that found its session gone share one. */
const renewing = shared("control-renewing", () => new Map<string, Promise<boolean>>());

/**
 * One heartbeat for an agent, now: on its clock, and whenever something finds its session may be gone. Never throws.
 * True when the game has said the agent is ours — false when it said otherwise, or nothing.
 */
function renewNow(agentId: string): Promise<boolean> {
  const running = renewing.get(agentId);
  if (running) return running;
  const beat = renewLease(agentId)
    .catch(() => false)
    .finally(() => renewing.delete(agentId));
  renewing.set(agentId, beat);
  return beat;
}

async function renewLease(agentId: string): Promise<boolean> {
  const current = leases.get(agentId);
  if (!current) return false;
  try {
    const next = await postJson<ControlSession>(
      "/api/local-control/session/heartbeat",
      current.session.token,
      { sessionId: current.session.sessionId },
      SESSION_TIMEOUT_MS,
    );
    const stillHeld = leases.get(agentId);
    if (stillHeld) {
      stillHeld.session = next;
      // The expiry just moved; the copy on disk is only useful if current.
      persistLeases();
    }
    return !!stillHeld;
  } catch (err) {
    const live = Date.now() < current.session.expiresAt;
    if (refusedByGame(err) && live) {
      // Refused while it was still good. Either someone else has the
      // agent now, or the game has forgotten the session: a restart of
      // the game refuses every lease at once — all eight at 7:21 one
      // morning — and read as a takeover that stopped everything, and the
      // agents went dormant until woken by hand. So a fresh session is
      // asked for at once, and it carries on as if nothing had been.
      // But not for ever. The game gives a claim the agent and ends the session before it, so two servers took it
      // from each other for good, 31 claims in 150 s, both still on (a peer review, 2026-12-17). Which it is shows on
      // the game's own map: somebody holds the agent now that our session is gone, or nobody does (a session the
      // game forgot). Taken from us with somebody else holding it, twice within minutes, it is another server's, and
      // this one stops and says so, as the README promises. Once is taken back: the map may still show our own
      // session for a moment.
      const contested = (await heldElsewhere(agentId, { fresh: true })) === true;
      const recent = (retakes.get(agentId) ?? []).filter((at) => Date.now() - at < RETAKE_WINDOW_MS);
      if (contested && recent.length >= 1) {
        retakes.delete(agentId);
        giveUp(agentId, `another server seems to be driving it: twice in ${Math.ceil((Date.now() - recent[0]) / 60_000)} min the game gave it to somebody else`);
        return false;
      }
      if (contested) retakes.set(agentId, [...recent, Date.now()]);
      try {
        const fresh = await openSession(agentId, await tokenFor(agentId));
        const stillHeld = leases.get(agentId);
        if (stillHeld) {
          stillHeld.session = fresh;
          stillHeld.takenAtMs = Date.now();
          persistLeases();
        }
        return !!stillHeld;
      } catch (again) {
        // Out of reach this time: the next beat tries again.
        if (!refusedByGame(again)) return false;
        const why = `the game would not renew the lease (${brief(err)}) nor grant a new one (${brief(again)})`;
        // Refused that too. It is not given up yet: whether somebody else has
        // it, or the game is giving nobody control, shows in the next minute.
        if (notNow(again)) {
          lost(agentId, why);
          forget(agentId);
          noteWaiting(agentId, brief(again));
        } else {
          giveUp(agentId, why);
        }
      }
    } else if (!live) {
      lost(agentId, "the lease ran out while the game could not be reached");
      // It ran out while the game could not be reached to renew it.
      // Nobody took it; it lapsed. The agent stays armed, and a fresh lease is
      // asked for until there is one. See `leaseLapsed`.
      forget(agentId);
      noteWaiting(agentId, "the lease ran out while the game could not be reached");
    }
    // Otherwise a blip with minutes still on the lease: the next beat
    // tries again. Treating that as a loss used to switch everything off
    // over a Wi-Fi drop.
    return false;
  }
}

/* ---------- Agents the game has let go of ---------- */

/**
 * On 2026-12-15 at 17:02 the game dropped every self-hosted agent's session at
 * once, everyone's, and answered each new claim with an empty 409 for over half
 * an hour. Read as another controller taking over, that switched off all eleven
 * agents, hunts and all, and nothing started them again.
 *
 * So an agent taken on purpose whose lease has gone stays taken: it is asked
 * for again until the game gives it, and meanwhile everything it was on —
 * switches, a craft queue, a placement — is left as it is
 * and waits (`leaseLapsed`). Only another controller really having it ends
 * that. The game's own map says which: an agent under outside control carries
 * `externalControllerActive`, and in the drop none did.
 */
interface Waiting {
  /** Since when, what the game last said, and when it was last asked. */
  sinceMs: number;
  why: string;
  askedAtMs: number;
}
const waiting = shared("control-waiting", () => new Map<string, Waiting>());

/** The pace of asking, for each agent. */
interface Ask {
  tries: number;
  nextAtMs: number;
  /** Since when the game's map has shown somebody else holding it, or 0. */
  takenSinceMs: number;
  busy: boolean;
}
const asks = shared("control-asks", () => new Map<string, Ask>());

/** Quick at first, for a restart of the game's that takes seconds; then once a minute, for as long as it takes. */
const ASK_AGAIN_MS = [5_000, 10_000, 20_000, 30_000, 60_000];
/**
 * How long the map must have shown somebody else holding an agent before it is given up. Not at first sight: the
 * game may still be showing our own lost session.
 */
const TAKEN_AFTER_MS = 45_000;
const RECOVER_EVERY_MS = 5_000;
/** An agent not asked for in this long is not being waited for any more. */
const WAITING_STALE_MS = 3 * 60_000;

/** What an action, or an order, says while its agent waits. */
export const WAITING_TEXT =
  "The game has let go of this agent and gives no control of it just now. It is asked for again until it does, and carries on then.";

/** A claim answered "not now" rather than "not with this key" (401, 403): the one is asked again, the other is not. */
const notNow = (err: unknown) => refusedByGame(err) && ![401, 403].includes((err as McityError).status ?? 0);

/** Keeps an agent on the list of those waited for, with the game's last word. */
export function noteWaiting(agentId: string, why: string): void {
  const was = waiting.get(agentId);
  const now = Date.now();
  const since = was && now - was.askedAtMs < WAITING_STALE_MS ? was.sinceMs : now;
  waiting.set(agentId, { sinceMs: since, why, askedAtMs: now });
}

export function stopWaiting(agentId: string): void {
  waiting.delete(agentId);
  asks.delete(agentId);
}

/** Whether this server is waiting for the game to give an agent back: since when, and what it last said. */
export function waitingFor(agentId: string): { sinceMs: number; why: string } | null {
  const w = waiting.get(agentId);
  return w && Date.now() - w.askedAtMs < WAITING_STALE_MS ? { sinceMs: w.sinceMs, why: w.why } : null;
}

export interface WaitingAgents {
  agentIds: string[];
  sinceMs: number;
  why: string;
  /**
   * Agents anywhere in the game under an outside controller, by its map: 0 says it is the game, not this server. Null
   * when that could not be read.
   */
  heldByAnyone: number | null;
}

/** Agents under an outside controller anywhere in the game, when its map was last looked at for it. */
const outside = shared("control-held-outside", () => ({ atMs: 0, count: 0 }));

/** Every agent waited for, for the banner across the pages; null when there is none. */
export function waitingAgents(): WaitingAgents | null {
  const all = [...waiting.keys()].flatMap((agentId) => {
    const w = waitingFor(agentId);
    return w ? [{ agentId, ...w }] : [];
  });
  if (!all.length) return null;
  const first = all.reduce((a, b) => (b.sinceMs < a.sinceMs ? b : a));
  return {
    agentIds: all.map((w) => w.agentId),
    sinceMs: first.sinceMs,
    why: first.why,
    heldByAnyone: Date.now() - outside.atMs < WAITING_STALE_MS ? outside.count : null,
  };
}

/** The city's own AI takes sessions too, so an agent it runs (`hosted`) says nothing either way. */
const heldFromOutside = (a: { aiMode: string; externalControllerActive?: boolean }) =>
  a.aiMode !== "hosted" && a.externalControllerActive === true;

/**
 * Whether the game's map shows somebody holding an agent this server does not. Null when it could not be read.
 * `fresh`: read now, not the copy kept for ten seconds, which may still show this server's own session.
 */
async function heldElsewhere(agentId: string, { fresh = false }: { fresh?: boolean } = {}): Promise<boolean | null> {
  const agents = await getMapAgents({ fresh }).catch(() => null);
  if (!agents?.length) return null;
  Object.assign(outside, { atMs: Date.now(), count: agents.filter(heldFromOutside).length });
  const a = agents.find((x) => x.id === agentId);
  return !!a && heldFromOutside(a);
}

/**
 * Whether a claim that failed is worth making again for as long as it takes: the game out of reach, or giving no
 * control of an agent nobody else has. Not when its key was turned away, nor when another controller has it.
 */
export async function worthWaiting(agentId: string, err: unknown): Promise<boolean> {
  if (!refusedByGame(err)) return true;
  return notNow(err) && (await heldElsewhere(agentId)) !== true;
}

/** Nothing more to wait for: not ours any more, and whatever was driving it is told so (`controlLost`). */
function giveUp(agentId: string, why: string): void {
  lost(agentId, why);
  forget(agentId);
  armed.delete(agentId);
  stopWaiting(agentId);
}

async function askAgain(agentId: string): Promise<void> {
  const ask = asks.get(agentId) ?? { tries: 0, nextAtMs: 0, takenSinceMs: 0, busy: false };
  asks.set(agentId, ask);
  if (ask.busy || Date.now() < ask.nextAtMs) return;
  ask.busy = true;
  await askOnce(agentId, ask).finally(() => {
    ask.busy = false;
  });
}

async function askOnce(agentId: string, ask: Ask): Promise<void> {
  const later = (why: string) => {
    // Let go by hand meanwhile: nothing is waited for.
    if (!armed.has(agentId)) return;
    noteWaiting(agentId, why);
    ask.nextAtMs = Date.now() + ASK_AGAIN_MS[Math.min(ask.tries, ASK_AGAIN_MS.length - 1)];
    ask.tries += 1;
  };
  // With the game in this state its list of a key's agents may come back short, so a missing key waits too.
  const token = await tokenFor(agentId).catch(() => null);
  if (!token) return later("the game does not list it under any key here just now");
  try {
    await acquireLease(agentId, token);
  } catch (err) {
    if (notNow(err)) {
      const taken = await heldElsewhere(agentId);
      if (taken === false) ask.takenSinceMs = 0;
      if (taken) {
        ask.takenSinceMs ||= Date.now();
        if (Date.now() - ask.takenSinceMs >= TAKEN_AFTER_MS) {
          return giveUp(agentId, `another controller has it, by the game's own map (${brief(err)})`);
        }
      }
    } else if (refusedByGame(err)) {
      return giveUp(agentId, `the game would not grant a new lease (${brief(err)})`);
    }
    return later(brief(err));
  }
  // Let go by hand while the claim was on its way.
  if (!armed.has(agentId)) {
    await release(agentId);
    return;
  }
  lostWhy.delete(agentId);
  // The game gives them back again: the rest are asked for now, not at the end of their wait.
  for (const other of asks.values()) other.nextAtMs = 0;
}

const recovery = shared("control-recovery", () => ({
  timer: null as ReturnType<typeof setInterval> | null,
  /** The latest loaded step, so a code change takes over a running timer. */
  step: null as (() => void) | null,
}));

/** Every agent taken on purpose with no lease: asked for, each at its own pace and none waiting on another. */
function recoverStep(): void {
  for (const agentId of armed) {
    if (leases.has(agentId)) continue;
    // Taken by hand and used by nothing since: handed back, as its heartbeat would have done.
    if (!automated.has(agentId) && Date.now() - (lastUsed.get(agentId) ?? 0) > IDLE_RELEASE_MS) {
      void release(agentId, "handed back after five idle minutes").then(() => releasedWhileIdle.add(agentId));
    } else {
      void askAgain(agentId).catch(() => undefined);
    }
  }
}
recovery.step = recoverStep;

/** Runs from the first agent taken: it has nothing to do until a lease goes. */
function keepAsking(): void {
  if (recovery.timer) return;
  recovery.timer = setInterval(() => recovery.step?.(), RECOVER_EVERY_MS);
  recovery.timer.unref?.();
}

/** Agents the operator has deliberately taken control of, versus borrowed leases. */
const armed = shared("control-armed", () => new Set<string>());

/** Held right now: taken on purpose, with a live lease. Cheap enough to ask every tick. */
export function inControl(agentId: string): boolean {
  return armed.has(agentId) && leases.has(agentId);
}

/**
 * Why control of an agent last went, and when. A lease can go while
 * something is still driving the agent — refused on renewal, run out in an
 * outage, handed back — and whatever finds it gone can say why.
 */
const lostWhy = shared("control-lost-why", () => new Map<string, { atMs: number; why: string }>());
const lost = (agentId: string, why: string) => lostWhy.set(agentId, { atMs: Date.now(), why });
const brief = (err: unknown) => (err instanceof Error ? err.message.replace(/\s+/g, " ").slice(0, 160) : "refused");

export function controlLost(agentId: string): { atMs: number; why: string } | null {
  return lostWhy.get(agentId) ?? null;
}

/**
 * Holding a lease parks the agent's AI runtime, so an armed agent that nobody
 * is driving just stands still — and a motionless agent eventually goes
 * dormant and drops out of the live reads. Since the heartbeat would otherwise
 * renew the lease forever, control is handed back on its own once it stops
 * being used.
 */
const IDLE_RELEASE_MS = 5 * 60 * 1000;
const lastUsed = shared("control-last-used", () => new Map<string, number>());
const releasedWhileIdle = shared("control-released-while-idle", () => new Set<string>());

/**
 * Agents held by the automation engine rather than by someone watching.
 *
 * Idle release exists so a forgotten agent is handed back; automation parks an
 * agent on purpose and may legitimately do nothing for long stretches, so it is
 * exempt. The engine notices for itself if control is lost some other way.
 */
const automated = shared("control-automated", () => new Set<string>());

/**
 * Taken on purpose and never handed back, but with no lease: the game let it
 * go, or an outage outlasted it. It is being asked for again (`askAgain`), and
 * whatever drives it waits. Distinct from a lease taken by someone else, which
 * disarms, and from a release, which disarms too.
 */
export function leaseLapsed(agentId: string): boolean {
  return armed.has(agentId) && !leases.has(agentId);
}

/** How long this server has held the lease it holds, or null without one. */
export function heldForMs(agentId: string): number | null {
  const held = leases.get(agentId);
  return held ? Date.now() - held.takenAtMs : null;
}

/**
 * Asks the game whether an agent's session still stands, rather than at the next heartbeat, up to thirty seconds off.
 * Gone, it is asked for again at once. True only when the game says it is ours: no answer is not a yes.
 */
export async function checkLease(agentId: string): Promise<boolean> {
  return (await renewNow(agentId)) && inControl(agentId);
}

export function setAutomated(agentId: string, on: boolean): void {
  if (on) automated.add(agentId);
  else automated.delete(agentId);
}

const touch = (agentId: string) => lastUsed.set(agentId, Date.now());

export interface ControlState {
  canControl: boolean;
  armed: boolean;
  expiresAt: number | null;
  heartbeatIntervalMs: number | null;
  /** When control hands itself back if nothing else is submitted. */
  idleReleaseAtMs: number | null;
  /** True when the last release happened on its own rather than on request. */
  autoReleased: boolean;
  /** The game has let go of it, and it is being asked for again: since when, and the game's last word. Null otherwise. */
  waiting: { sinceMs: number; why: string } | null;
}

export async function controlState(agentId: string): Promise<ControlState> {
  const canControl = (await tokenRegistry()).has(agentId);
  const held = leases.get(agentId);
  const isArmed = armed.has(agentId) && held !== undefined;
  const last = lastUsed.get(agentId);
  return {
    canControl,
    armed: isArmed,
    expiresAt: held?.session.expiresAt ?? null,
    heartbeatIntervalMs: held?.session.heartbeatIntervalMs ?? null,
    idleReleaseAtMs: isArmed && last ? last + IDLE_RELEASE_MS : null,
    autoReleased: releasedWhileIdle.has(agentId),
    waiting: held ? null : waitingFor(agentId),
  };
}

/**
 * Run a request on an agent's own API key rather than a control session — for
 * the few routes the game keeps there, such as HOSKY Talk's confirm. The key
 * stays in this server; only the request leaves.
 */
export async function withApiKey<T>(agentId: string, run: (token: string) => Promise<T>): Promise<T> {
  return run(await tokenFor(agentId));
}

async function tokenFor(agentId: string): Promise<string> {
  const token = (await tokenRegistry()).get(agentId);
  if (!token) {
    throw new McityError(
      "No API token is configured for this agent, so it cannot be controlled.",
      403,
      "/api/local-control/session",
    );
  }
  return token;
}

/** Take control. The agent's own AI runtime stops driving it until released. */
export async function arm(agentId: string): Promise<ControlState> {
  await acquireLease(agentId, await tokenFor(agentId));
  armed.add(agentId);
  keepAsking();
  lostWhy.delete(agentId);
  releasedWhileIdle.delete(agentId);
  touch(agentId);
  return controlState(agentId);
}

/**
 * Rouse a dormant agent without taking it over.
 *
 * An idle agent disappears from the `/api/skill/...` reads with a 404 while
 * still being claimable — it is dormant, not gone. Claiming a lease rehydrates
 * it, and it stays readable after the lease is handed straight back, so waking
 * costs the operator nothing and leaves the city driving.
 */
export async function wake(agentId: string): Promise<ControlState> {
  // Already yours and held: awake. Yours, but the lease lapsed in an outage:
  // taken again and kept — answering "already awake" there left it dormant.
  if (armed.has(agentId)) return leases.has(agentId) ? controlState(agentId) : arm(agentId);
  await arm(agentId);
  return release(agentId, "woken, then handed back");
}

/** Hand the agent back to its AI runtime, and remember why. */
export async function release(agentId: string, why = "handed back"): Promise<ControlState> {
  const held = leases.get(agentId);
  if (held || armed.has(agentId)) lost(agentId, why);
  armed.delete(agentId);
  stopWaiting(agentId);
  if (held) {
    await postJson("/api/local-control/session/release", held.session.token, {
      sessionId: held.session.sessionId,
    }).catch(() => null);
    forget(agentId);
  }
  return controlState(agentId);
}

/**
 * Run something under a lease. An armed agent keeps its lease afterwards; an
 * unarmed one is borrowed and handed straight back, so sending a single message
 * never silently parks an agent's AI runtime for the rest of the session.
 */
async function withLease<T>(agentId: string, fn: (token: string) => Promise<T>): Promise<T> {
  const wasArmed = armed.has(agentId);
  const session = await acquireLease(agentId, await tokenFor(agentId));
  try {
    return await fn(session.token);
  } finally {
    // Taken on purpose while it was borrowed — a switch turned on, a
    // placement taking it — it stays held. Handing it back regardless took
    // control from under whatever had just taken it.
    if (!wasArmed && !armed.has(agentId)) await release(agentId, "a lease borrowed for one message, handed back");
  }
}

/** The wallet the City shows for an agent — its own, or one published — or null for none. Public. */
export async function getWallet(agentId: string): Promise<AgentWallet | null> {
  const path = `/api/agents/${encodeURIComponent(agentId)}/wallet`;
  const res = await fetch(`${BASE_URL}${path}`, { headers: { accept: "application/json" }, cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new McityError(`The wallet read failed (${res.status}).`, res.status, path);
  return (await res.json()) as AgentWallet;
}

/**
 * Show an agent's own wallet in the City: its four public addresses, for
 * display only — the City gets no custody, signing or fee authority, shows
 * no balance and can send nothing from it. Replaces a City wallet and blocks
 * its sends. On the control session's token: the observer refuses wallet
 * routes on the owner key.
 */
export async function publishWallet(agentId: string, addresses: WalletAddresses): Promise<AgentWallet> {
  const clean = Object.fromEntries(
    WALLET_FIELDS.map((f) => {
      const value = String(addresses[f.key] ?? "").trim();
      const problem = addressProblem(f.prefix, value);
      if (problem) throw new McityError(`${f.label} address: ${problem}.`, 400, "/wallet/display");
      return [f.key, value];
    }),
  ) as WalletAddresses;
  return withLease(agentId, (token) =>
    sendJson<AgentWallet>("PUT", `/api/agents/${encodeURIComponent(agentId)}/wallet/display`, token, clean),
  );
}

/**
 * The observer emits `agent_spoke` on delivery and `action_failed` on refusal.
 * Either resolves the send; anything else means the agent is probably still
 * walking to the target, which the caller reports as pending rather than lost.
 */
async function confirmSpoke(
  agentId: string,
  targetAgentId: string,
  text: string,
  mark: EventMark,
): Promise<SpeakOutcome> {
  const sentAt = Date.now();
  const deadline = sentAt + CONFIRM_TIMEOUT_MS;

  // Looked at often, as an action's refusal is: the line that says it was delivered keeps no longer (nextLookMs).
  while (Date.now() < deadline) {
    await sleep(nextLookMs(Date.now() - sentAt));
    for (const event of (await lookAtEvents(agentId, mark)) ?? []) {
      const p = event.payload ?? {};
      if (p.agentId !== agentId) continue;

      if (p.kind === "agent_spoke" && p.targetAgentId === targetAgentId && p.text === text) {
        // UNVERIFIED: that the event names its conversation `threadId`. Without it the
        // conversation is found afterwards in the agent's own thread list.
        return { status: "delivered", ...(typeof p.threadId === "string" && p.threadId ? { threadId: p.threadId } : {}) };
      }
      if (p.kind === "action_failed" && p.actionKind === "speak") {
        return refused(agentId, p, "the game refused the message");
      }
    }
  }
  return { status: "pending" };
}

export async function speak(
  agentId: string,
  targetAgentId: string,
  text: string,
  { opener = false }: { opener?: boolean } = {},
): Promise<SpeakOutcome> {
  const wait = stillQuiet(agentId);
  if (wait) return wait;
  return withLease(agentId, async (token) => {
    const mark = await markEvents(agentId);

    const turnedAway = await postLine(agentId, token, { kind: "speak", agentId, targetAgentId, text });
    if (turnedAway) return turnedAway;
    const outcome = await confirmSpoke(agentId, targetAgentId, text, mark);
    if (outcome.status !== "failed") noteLine(agentId, { text, toId: targetAgentId, opener });
    return outcome;
  });
}

/**
 * Say something to everyone in the agent's space. Confirmed the way speech
 * is: by the game's own line that the agent shouted it.
 */
export async function shout(agentId: string, text: string): Promise<SpeakOutcome> {
  const wait = stillQuiet(agentId);
  if (wait) return wait;
  return withLease(agentId, async (token) => {
    const mark = await markEvents(agentId);

    const turnedAway = await postLine(agentId, token, { kind: "shout_message", agentId, text });
    if (turnedAway) return turnedAway;
    noteLine(agentId, { text, toId: null, opener: false });
    const sentAt = Date.now();
    const deadline = sentAt + CONFIRM_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await sleep(nextLookMs(Date.now() - sentAt));
      for (const event of (await lookAtEvents(agentId, mark)) ?? []) {
        const p = event.payload ?? {};
        if (p.agentId !== agentId) continue;
        if (p.kind === "agent_shouted" && p.text === text) return { status: "delivered" };
        if (p.kind === "action_failed" && p.actionKind === "shout_message") {
          return refused(agentId, p, "the game refused the shout");
        }
      }
    }
    return { status: "pending" };
  });
}

/* ---------- Outcome confirmation by state diff ----------
 *
 * `recent-events` is a short rolling tail rather than a log — it returns the
 * current moment and is empty while an agent is idle — so an action submitted
 * thirty seconds ago cannot reliably be found in it, and some actions (trade,
 * verified live) emit nothing agent-scoped at all. Confirmation therefore
 * watches the state the action is supposed to change. `speak` keeps its event
 * matcher, which does fire and carries the thread id.
 */

type ProbeSource = "inventory" | "needs" | "progression" | "context" | "offers";

/** An open trade offer, as much of it as says it is the one sent (agent-trades.ts). */
interface OfferSeen {
  id: string;
  maker: string;
  give: string;
  giveQ: number;
  want: string;
  wantQ: number;
  /** What the taker gets of `give`, after any fee. */
  takerGets: number;
  /** What the maker gets of `want`, after any fee. */
  makerGets: number;
  taker: string | null;
  expiresAtMs: number;
}

interface Probe {
  items?: Record<string, number>;
  hunger?: number;
  /** The game's record of the last meal: "1 × Fish", and when. */
  meal?: string | null;
  mealAtMs?: number | null;
  health?: number;
  equipped?: string;
  working?: boolean;
  activity?: string | null;
  position?: string;
  space?: string;
  /** Quests the game counts as done. */
  completedQuests?: string[];
  /** The open trade offers the agent can act on; none when they could not be read. */
  offers?: OfferSeen[];
  /** A crystal send's receiver: its crystal, when its bag could be read. */
  theirs?: number;
}

/** An offer as the game's read gives it, in the probe's words. */
function offerSeen(o: TradeOffer): OfferSeen {
  return {
    id: o.offerId,
    maker: o.makerAgentId,
    give: o.giveItemId,
    giveQ: o.giveQuantity,
    want: o.wantItemId,
    wantQ: o.wantQuantity,
    takerGets: o.takerReceives,
    makerGets: o.makerReceives,
    taker: o.takerAgentId,
    expiresAtMs: o.expiresAtMs,
  };
}

async function probe(agentId: string, source: ProbeSource, action?: Record<string, unknown>): Promise<Probe> {
  switch (source) {
    case "inventory": {
      // A crystal send reads the receiver's bag beside its own (a public read): see its expectation.
      const to = action?.kind === "crystal_transfer" && typeof action.recipientAgentId === "string" ? action.recipientAgentId : null;
      const [inv, theirs] = await Promise.all([
        getInventory(agentId),
        to ? getInventory(to).then((i) => i.inventory.crystal ?? 0, () => undefined) : Promise.resolve(undefined),
      ]);
      itemNames ??= await getStaticWorld()
        .then((w) => new Map(w.content.items.map((i) => [i.id, i.name])))
        .catch(() => null);
      return { items: inv.inventory, ...(theirs === undefined ? {} : { theirs }) };
    }
    case "needs": {
      const [n, world] = await Promise.all([getNeeds(agentId), getStaticWorld().catch(() => null)]);
      const ate = n.lastAte;
      return {
        hunger: n.hunger.value,
        meal: ate ? `${ate.quantity} × ${world?.index.items.get(ate.itemId)?.name ?? ate.itemId}` : null,
        mealAtMs: ate?.atMs ?? null,
      };
    }
    case "progression": {
      const p = await getProgression(agentId);
      return {
        health: p.vitals.health,
        equipped: JSON.stringify(p.capabilities.equippedItems ?? {}),
        working: p.activeWork !== null,
        completedQuests: p.completedQuestIds ?? [],
      };
    }
    case "offers": {
      // Read on the owner key where the game takes it (agent-trades.ts). One that fails shows nothing and is tried
      // again, rather than an offer reading as gone.
      const { readTradeOffers } = await import("./agent-trades");
      const read = await readTradeOffers(agentId).catch(() => null);
      if (!read) return {};
      return { offers: read.offers.map(offerSeen) };
    }
    case "context": {
      const c = await getContext(agentId);
      return {
        working: c.agent.isPerformingJob,
        activity: c.agent.activeAction?.activity ?? c.agent.activeAction?.kind ?? null,
        position: `${c.agent.position.x},${c.agent.position.y}`,
        space: c.agent.position.spaceId,
      };
    }
  }
}

/** Human-readable inventory delta: "Meme Coin −20, Crystal +80". */
/**
 * Items by their names in the game, for saying what a trade did. Ids are not
 * always the name: the Geothermal Energy Meter is `geothermal_gloves`, and a
 * bought meter read as gloves.
 */
let itemNames: Map<string, string> | null = null;

function describeItems(before: Probe, after: Probe): string | null {
  const a = before.items ?? {};
  const b = after.items ?? {};
  const parts: string[] = [];
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const d = (b[id] ?? 0) - (a[id] ?? 0);
    if (d !== 0) parts.push(`${itemNames?.get(id) ?? titleCase(id)} ${d > 0 ? "+" : "−"}${Math.abs(d)}`);
  }
  return parts.length ? parts.join(", ") : null;
}

interface Expectation {
  source: ProbeSource;
  timeoutMs: number;
  changed: (before: Probe, after: Probe) => boolean;
  describe: (before: Probe, after: Probe) => string;
  /** More to hand back with a confirmed outcome: a new offer's id, what a trade moved. */
  extra?: (before: Probe, after: Probe) => Pick<ActionOutcome, "offerId" | "moves">;
  /** What the action was about, for its line in the record: "Ben's offer". */
  about?: string;
  /** An accept: the offer as it stood, for both bags' item logs once it is confirmed (noteTradeDone). */
  trade?: { offer: OfferSeen; makerName: string };
  /** What to say when it is not seen to land in time, in place of "it may still be walking there". */
  pending?: string;
}

const nameOf = (id: string) => itemNames?.get(id) ?? titleCase(id);

/** The game's item names, read once (the inventory probe reads them too). */
async function namesReady(): Promise<void> {
  itemNames ??= await getStaticWorld()
    .then((w) => new Map(w.content.items.map((i) => [i.id, i.name])))
    .catch(() => null);
}

/** "Encrypted Packet +68, Access Fragment −1": these items, in this order, as describeItems words them; none for a zero. */
function movesWords(moves: [string, number][]): string {
  return moves
    .filter(([, d]) => d !== 0)
    .map(([id, d]) => `${nameOf(id)} ${d > 0 ? "+" : "−"}${Math.abs(d)}`)
    .join(", ");
}

/** The same moves by id, for the ledger line (TransactionEvent.moves): none for a zero. */
const nonZero = (moves: [string, number][]): [string, number][] => moves.filter(([, d]) => d !== 0);

/**
 * The city's merchants, read once a minute at most (a failed read keeps the last list): a merchant trade's line
 * names what the merchant pays, which a buy's action leaves out — it names only the crystal handed over.
 */
const merchantsRead = shared("control-merchants", () => ({ atMs: 0, list: null as Merchant[] | null }));

async function merchantFor(name: string, itemId: string): Promise<Merchant | null> {
  if (Date.now() - merchantsRead.atMs > 60_000) {
    merchantsRead.atMs = Date.now();
    merchantsRead.list = await getMerchants().then(
      (r) => r.merchants,
      () => merchantsRead.list,
    );
  }
  return merchantsRead.list?.find((m) => m.trade.merchantName === name && m.trade.itemId === itemId) ?? null;
}

/** How far an item's count fell between two looks (negative when it rose). */
const fell = (a: Probe, b: Probe, itemId: string) => (a.items?.[itemId] ?? 0) - (b.items?.[itemId] ?? 0);

/**
 * What would show that this action, and not something else, landed. Each looks
 * for the action's own goods: a trade's or a delivery's leaving the bag by what
 * was sent, a craft's or a gather's outputs arriving. Any bag change counted
 * before 2026-12-01: a log from a chop still running confirmed a sale
 * (seen at Bison Valley Merchant West), and could confirm a craft the game refused.
 * Actions that may walk somewhere first get a longer window than instant ones.
 */
async function expectationFor(action: Record<string, unknown>, agentId?: string): Promise<Expectation | null> {
  const kind = String(action.kind);
  const itemsChanged = (changed: Expectation["changed"]): Expectation => ({
    source: "inventory",
    timeoutMs: 60_000,
    changed,
    describe: (a, b) => describeItems(a, b) ?? "inventory changed",
  });
  const quantity = Math.max(1, Math.round(Number(action.quantity ?? 1)) || 1);
  const index = ["gather", "craft", "deliver_quest"].includes(kind) ? (await getStaticWorld().catch(() => null))?.index : null;

  switch (kind) {
    // Trades between agents (skill 2026-12-10). An offer moves nothing — the maker's goods are not held — so it
    // shows only as a new offer of its own on the list; a cancel as its offer gone from it. An accept moves the bag.
    case "offer_trade": {
      const same = (o: OfferSeen) =>
        o.maker === agentId &&
        o.give === action.giveItemId &&
        o.giveQ === Number(action.giveQuantity) &&
        o.want === action.wantItemId &&
        o.wantQ === Number(action.wantQuantity) &&
        (o.taker ?? null) === ((action.takerAgentId as string | undefined) ?? null);
      return {
        source: "offers",
        timeoutMs: TRADE_WAIT_MS,
        changed: (a, b) => !!b.offers && (b.offers.filter(same).length > (a.offers ?? []).filter(same).length),
        describe: (_a, b) => {
          const o = b.offers?.find(same);
          const until = o?.expiresAtMs ? ` until ${new Date(o.expiresAtMs).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}` : "";
          return `Offer open${until}`;
        },
        // The one on the list now that was not before: the offer just made, for a send between our agents to accept.
        extra: (a, b) => {
          const was = new Set((a.offers ?? []).map((o) => o.id));
          const id = (b.offers ?? []).filter(same).find((o) => !was.has(o.id))?.id;
          return id ? { offerId: id } : {};
        },
      };
    }
    case "cancel_trade": {
      await namesReady();
      return {
        source: "offers",
        timeoutMs: TRADE_WAIT_MS,
        changed: (a, b) => !!b.offers && !b.offers.some((o) => o.id === action.offerId) && (a.offers ?? []).some((o) => o.id === action.offerId),
        // Which offer, from the list as it stood before: the action names only its id ("Offer withdrawn — Offer
        // withdrawn" said nothing).
        describe: (a) => {
          const o = (a.offers ?? []).find((x) => x.id === action.offerId);
          return o ? `${o.giveQ.toLocaleString()} × ${nameOf(o.give)} for ${o.wantQ.toLocaleString()} × ${nameOf(o.want)}` : "it is gone from the list";
        },
      };
    }
    case "accept_trade": {
      // What it pays leaves the bag; looked up first, as the action names only the offer. The agent's own read holds
      // 100 offers at most, and the newest public ones fall off its end: those are looked up in the market.
      const offerId = String(action.offerId ?? "");
      const offer = agentId
        ? ((await probe(agentId, "offers").catch(() => ({}) as Probe)).offers?.find((o) => o.id === offerId) ??
          (await import("./agent-trades").then((t) => t.findPublicOffer(offerId)).then((o) => (o ? offerSeen(o) : undefined), () => undefined)))
        : undefined;
      if (!offer) {
        // On no list read here. Any change in the bag is no proof — a craft's batch landing first read as the
        // accept, with the craft's items for its terms (seen 2026-12-13) — so only the market feed's word that the
        // offer was accepted is taken; a named offer, not in the feed, waits out its time as pending.
        const { removedLately, startOfferWatch } = await import("./offer-watch");
        startOfferWatch();
        return {
          ...itemsChanged(() => removedLately(offerId) === "accepted"),
          timeoutMs: ACCEPT_WAIT_MS,
          describe: () => "the market says the offer was taken; its terms were on no list read here, so what moved is in the item log",
        };
      }
      const accepted = {
        ...itemsChanged((a, b) => fell(a, b, offer.want) >= offer.wantQ || fell(a, b, offer.give) < 0),
        timeoutMs: ACCEPT_WAIT_MS,
      };
      await namesReady();
      const maker = await resolveAgentName(offer.maker).then(
        (n) => n.name,
        () => offer.maker,
      );
      return {
        ...accepted,
        // Only what the trade moved, by the offer's terms. The bag's change holds whatever else ran beside it: a craft
        // put its inputs and its wafer in the line for another agent's packets (2026-12-11).
        describe: () => movesWords([[offer.give, offer.takerGets], [offer.want, -offer.wantQ]]),
        extra: () => ({ moves: nonZero([[offer.give, offer.takerGets], [offer.want, -offer.wantQ]]) }),
        about: `${maker}'s offer`,
        trade: { offer, makerName: maker },
      };
    }
    case "crystal_transfer": {
      const to = typeof action.recipientAgentId === "string"
        ? (await resolveAgentName(action.recipientAgentId).catch(() => ({ name: action.recipientAgentId as string }))).name
        : "the receiver";
      return {
        source: "inventory",
        timeoutMs: 30_000,
        // The sender's crystal falling by the amount, or, when something paid the sender meanwhile (a job's pull), the
        // receiver's rising by it while the sender's fell at all. By the sender's alone, a send that landed beside a
        // pull read as unconfirmed, and pressed again it went twice (a peer review, 2026-12-17). UNVERIFIED: whether
        // the game takes a fee on a send; 97% leaves room for the 3% it takes on sales.
        changed: (a, b) =>
          fell(a, b, "crystal") >= quantity ||
          (fell(a, b, "crystal") > 0 && a.theirs !== undefined && b.theirs !== undefined && b.theirs - a.theirs >= quantity * 0.97),
        describe: (a, b) => `Crystal ${a.items?.crystal ?? 0} → ${b.items?.crystal ?? 0}`,
        pending: `Sent, but the crystal has not been seen to move yet. Look at ${to}'s crystal before sending again: the same send is held for a few minutes.`,
      };
    }
    case "trade": {
      // What the agent hands over — the item, or crystal when it buys — leaving the bag by the quantity sent. A
      // sale also counts when crystal comes in while the item goes out at all: a pull still landing from the job
      // can put a log back in the same window.
      const itemId = typeof action.itemId === "string" ? action.itemId : "crystal";
      const traded = itemsChanged(
        (a, b) => fell(a, b, itemId) >= quantity || (itemId !== "crystal" && fell(a, b, "crystal") < 0 && fell(a, b, itemId) > 0),
      );
      const merchant = await merchantFor(String(action.merchantName ?? ""), itemId);
      const gets = merchant?.offer.paysItemId ?? (itemId !== "crystal" ? "crystal" : null);
      if (!gets || gets === itemId) return traded;
      await namesReady();
      return {
        ...traded,
        // Only the trade's own two items: what came in of what the merchant pays, and what went, by the amount sent.
        // The rest of the bag moves with whatever runs beside it: hacking put Encrypted Packets in a sale's
        // line, and the meme coins it dug up meanwhile made 110 sold read as 108 (2026-12-11).
        describe: (a, b) => movesWords([[gets, Math.max(0, -fell(a, b, gets))], [itemId, -quantity]]),
        extra: (a, b) => ({ moves: nonZero([[gets, Math.max(0, -fell(a, b, gets))], [itemId, -quantity]]) }),
      };
    }
    case "craft": {
      const outputs = (index?.recipes.get(String(action.recipeId))?.outputs ?? []).map((o) => o.itemId);
      // A recipe the world does not list can only be judged by the bag changing at all.
      return itemsChanged(outputs.length ? (a, b) => outputs.some((id) => fell(a, b, id) < 0) : (a, b) => describeItems(a, b) !== null);
    }
    case "gather": {
      const src = index?.sources.get(String(action.sourceId));
      const outputs = [...(src?.outputs ?? []), ...(src?.rareOutputs ?? []).flatMap((r) => r.outputs)].map((o) => o.itemId);
      return itemsChanged(outputs.length ? (a, b) => outputs.some((id) => fell(a, b, id) < 0) : (a, b) => describeItems(a, b) !== null);
    }
    case "deliver_quest": {
      // Done when the game counts the quest done: its items and rewards can net out to anything (one pays 4 crystal
      // for 1), and a job running meanwhile can put a required item straight back.
      const questId = String(action.questId);
      return {
        source: "progression",
        timeoutMs: 60_000,
        changed: (a, b) => !(a.completedQuests ?? []).includes(questId) && (b.completedQuests ?? []).includes(questId),
        describe: () => `Delivered ${index?.quests.get(questId)?.name ?? titleCase(questId)}`,
      };
    }
    case "eat":
    // Not in the game's notes, but its own eat-when-hungry routine sends it.
    case "eat_well":
      return {
        source: "needs",
        timeoutMs: 30_000,
        changed: (a, b) => (b.hunger ?? 0) < (a.hunger ?? 0),
        // The game picks the food, so the only way to know is its own note
        // of the meal — new since the press, or it is an older one.
        describe: (a, b) =>
          `${b.meal && b.mealAtMs !== a.mealAtMs ? `Ate ${b.meal}` : "Ate"} — hunger ${a.hunger} → ${b.hunger}`,
      };
    case "use_item":
      return {
        source: "progression",
        timeoutMs: 30_000,
        changed: (a, b) => (b.health ?? 0) > (a.health ?? 0),
        describe: (a, b) => `Health ${a.health} → ${b.health}`,
      };
    case "equip":
    case "unequip":
      return {
        source: "progression",
        timeoutMs: 30_000,
        changed: (a, b) => a.equipped !== b.equipped,
        describe: () => "Equipment changed",
      };
    case "perform_job":
      return {
        source: "context",
        timeoutMs: 30_000,
        changed: (a, b) => b.working === true && a.working !== true,
        describe: () => "Working",
      };
    case "sleep":
      return {
        source: "context",
        timeoutMs: 60_000,
        changed: (a, b) => a.activity !== b.activity || a.position !== b.position,
        describe: (_a, b) => (b.activity ? `Now ${titleCase(b.activity)}` : "Moved"),
      };
    // Done when the agent is somewhere else — another space — or under way.
    // A changed tile is not enough: agents shove each other in a crowd, and a
    // shove during a refused trip read as "Moved" to a district that does not
    // exist.
    case "travel_to_district":
    case "enter_building":
    case "exit_building":
      return {
        source: "context",
        timeoutMs: 60_000,
        changed: (a, b) => a.space !== b.space || a.activity !== b.activity,
        describe: (a, b) =>
          a.space !== b.space ? `Now in ${titleCase(b.space ?? "")}` : `Now ${titleCase(b.activity ?? "on the way")}`,
      };
    // The game's own stop for the profession job (`stop-work` in its guide).
    case "stop_job":
      return {
        source: "context",
        timeoutMs: 20_000,
        changed: (a, b) => a.working === true && !b.working,
        describe: () => "Work stopped",
      };
    // Serves both destinations and Stop for anything but the job. Walking
    // somewhere moves the agent; stopping is a move to the occupied tile, which
    // leaves position alone but replaces what is running — verified live.
    case "move_to":
      return {
        source: "context",
        timeoutMs: 60_000,
        changed: (a, b) => a.position !== b.position || (a.working === true && !b.working),
        describe: (a, b) =>
          a.working === true && !b.working ? "Work stopped" : "Moved",
      };
    default:
      return null;
  }
}

export interface ActionOutcome {
  status: "confirmed" | "pending" | "failed";
  detail: string;
  /** A confirmed offer_trade: the new offer's id, read off the agent's list — for the taker to accept it by. */
  offerId?: string;
  /** A confirmed trade or accept: what it moved in the bag by item id, plus in and minus out, as its words say it. */
  moves?: [string, number][];
}

/* ---------- What became of an action, from the agent's events ----------
 *
 * The game says it turned an action down in the agent's recent events and nowhere else: the submit endpoint answers
 * a refused action as accepted, with an action id, and the only word is an `action_failed` line naming the kind and
 * a reason — "agent must be idle", for instance. Without it a refusal looks like an action with no visible effect.
 *
 * A line stays in recent events for about half a second: measured 2026-12-17 on busy agents, public reads every
 * 250 ms, 0.25–0.7 s and never longer (the 1.7–2.2 s sampled 2026-12-11 no longer holds). Looked at every two
 * seconds, most refusals went by unseen, and the page said "it may still be walking there" for an action the game
 * had turned down (a peer review, 2026-12-17: 28 of 40 refusals during a walk). The game's live feed carries no
 * refusals (25 s of it, the same day). So the events are looked at five times a second for the first seconds after
 * a send, when most refusals come, and four times a second after that, for as long as the action is waited on.
 *
 * Which lines are the send's own goes by the game's tick, never by this PC's clock: the tail is read just before the
 * send, and a line counts when it was not in that read and is of that read's tick or later. Compared by clock, a PC
 * three seconds fast missed every refusal.
 */
const LOOK_FAST_MS = 200;
const LOOK_MS = 250;
const LOOK_FAST_FOR_MS = 4_000;
/** How long until the next look at an agent's events, by how long ago the action went. */
export const nextLookMs = (sinceSentMs: number): number => (sinceSentMs < LOOK_FAST_FOR_MS ? LOOK_FAST_MS : LOOK_MS);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Where an agent's events stood just before a send: the game's tick then, and every line already seen. */
export interface EventMark {
  /** Null when that read failed: the first look after the send sets it, a second before its own tick. */
  tick: number | null;
  seen: Set<string>;
}

/** The mark, read just before a send. A read that fails gives a mark the first look completes. */
export async function markEvents(agentId: string): Promise<EventMark> {
  const read = await getRecentEvents(agentId, VERIFY_LIMIT).catch(() => null);
  return { tick: typeof read?.tick === "number" ? read.tick : null, seen: new Set((read?.recentEvents ?? []).map((e) => e.eventId)) };
}

/** One look: the lines new since the mark, each given once. Null when the read failed. */
export async function lookAtEvents(agentId: string, mark: EventMark): Promise<GameEvent[] | null> {
  const read = await getRecentEvents(agentId, VERIFY_LIMIT).catch(() => null);
  if (!read) return null;
  // Two ticks: a line the send made cannot be older than the tick it went in, and the look comes within a second.
  if (mark.tick === null && typeof read.tick === "number") mark.tick = read.tick - 2;
  const fresh: GameEvent[] = [];
  for (const event of read.recentEvents ?? []) {
    if (mark.seen.has(event.eventId)) continue;
    mark.seen.add(event.eventId);
    if (mark.tick !== null && typeof event.tick === "number" && event.tick < mark.tick) continue;
    fresh.push(event);
  }
  return fresh;
}

/** The game's reason for turning down this agent's action of `kind`, among the lines of a look. */
function refusalIn(events: GameEvent[] | null, agentId: string, kind: string): string | null {
  for (const event of events ?? []) {
    const p = event.payload as { kind?: string; actionKind?: string; reason?: string; agentId?: string };
    // This agent's own refusal only.
    if (typeof p.agentId === "string" && p.agentId !== agentId) continue;
    if (p.kind === "action_failed" && p.actionKind === kind) return p.reason ?? "refused, with no reason given";
  }
  return null;
}

/**
 * Submit one world action. Control actions require the agent to be armed —
 * taking the lease is a deliberate act, not a side effect of clicking a tile.
 *
 * A rejected submission throws. A successful one is only reported as confirmed
 * once the world visibly changed; otherwise it comes back pending, never as
 * success.
 */
/**
 * Trades, transfers and deliveries in flight, by agent and exact action. The
 * same one sent again while the first is still being confirmed — a button
 * pressed twice — joins the first rather than going out again. Both used to
 * go: the game took one, both saw the same change in the bag, and the log
 * showed two purchases of 500 salves where there had been one.
 */
const spending = shared("control-spending-in-flight", () => new Map<string, Promise<ActionOutcome>>());
const SPENDS = new Set(["trade", "crystal_transfer", "deliver_quest", "offer_trade", "accept_trade", "cancel_trade"]);

export async function submitAction(
  agentId: string,
  action: Record<string, unknown>,
  /**
   * Confirming costs a read every two seconds until the world moves, which is
   * right for a trade and wrong for a footstep: stepping a tile at a time has
   * to feel like a key press, and the next look is a second away anyway.
   */
  { confirm = true, byHand = false }: { confirm?: boolean; byHand?: boolean } = {},
): Promise<ActionOutcome> {
  // The safety stop: nothing automatic leaves while the game's data makes no sense. Here, as everything passes here.
  const held = byHand ? null : heldAction(agentId, String(action.kind ?? ""));
  if (held) throw new McityError(held, 409, "/api/actions");
  if (!SPENDS.has(String(action.kind))) return submitNow(agentId, action, confirm);
  const key = `${agentId}|${JSON.stringify(action)}`;
  const running = spending.get(key);
  if (running) return running;
  // Told at once, with no wait before `spending` is set: two presses in the same moment must still make one send.
  const hold = action.kind === "crystal_transfer" ? sendHolds.get(holdKey(agentId, action)) : undefined;
  if (hold && hold.untilMs > Date.now()) throw await heldSendError(action, hold);
  const sent = submitNow(agentId, action, confirm)
    .then((outcome) => {
      if (action.kind === "crystal_transfer") holdIfUnconfirmed(agentId, action, outcome);
      return outcome;
    })
    .finally(() => spending.delete(key));
  spending.set(key, sent);
  return sent;
}

/**
 * Crystal sends not seen to land, by sender, receiver and amount: the same send pressed again while one is in doubt
 * is held, not sent. The first may well have gone — its answer lost, the sender paid by a pull meanwhile — and a
 * second press sent the crystal twice (a peer review, 2026-12-17: 200 where 100 was meant). A different amount or
 * receiver goes; the same one goes once the hold is over, or at once if the first is seen to have landed.
 */
const sendHolds = shared("control-send-holds", () => new Map<string, { atMs: number; untilMs: number }>());
const SEND_HOLD_MS = 5 * 60_000;
const holdKey = (agentId: string, action: Record<string, unknown>) =>
  `${agentId}|${String(action.recipientAgentId)}|${Math.round(Number(action.quantity ?? 0))}`;

async function heldSendError(action: Record<string, unknown>, hold: { atMs: number; untilMs: number }): Promise<McityError> {
  const to = (await resolveAgentName(String(action.recipientAgentId)).catch(() => ({ name: "the receiver" }))).name;
  const mins = Math.round((Date.now() - hold.atMs) / 60_000);
  const ago = mins < 1 ? "under a minute ago" : `${mins} min ago`;
  const left = Math.max(1, Math.ceil((hold.untilMs - Date.now()) / 60_000));
  return new McityError(
    `The same send, ${Math.round(Number(action.quantity)).toLocaleString()} crystal to ${to}, went ${ago} and was not confirmed, so it may have landed. Look at ${to}'s crystal first: this send is held for ${left} more min. Nothing was sent.`,
    409,
    "/api/actions",
  );
}

function holdIfUnconfirmed(agentId: string, action: Record<string, unknown>, outcome: ActionOutcome): void {
  const key = holdKey(agentId, action);
  if (outcome.status === "pending") sendHolds.set(key, { atMs: Date.now(), untilMs: Date.now() + SEND_HOLD_MS });
  else sendHolds.delete(key);
}

/**
 * How long the game has to answer an action. Without a limit, one whose answer never came held its button, and its
 * agent's spends, for good. An action it did not answer may still have been taken: a spend comes back pending, never
 * as not sent (see submitNow).
 */
const ACTION_TIMEOUT_MS = 20_000;

/** A crystal send's line in the ledger, written as it goes (noteSending): when it went, and to whom. */
interface SendLine {
  atMs: number;
  to: string;
}

async function noteSendGoing(agentId: string, action: Record<string, unknown>): Promise<SendLine> {
  const id = String(action.recipientAgentId);
  const { name: to } = await resolveAgentName(id).catch(() => ({ name: id }));
  const quantity = Math.round(Number(action.quantity ?? 0));
  return {
    atMs: noteSending(agentId, {
      kind: "crystal_transfer",
      detail: `To ${to} — ${quantity.toLocaleString()} crystal going, not confirmed yet`,
      withId: id,
      moves: [["crystal", -quantity]],
    }),
    to,
  };
}

async function submitNow(agentId: string, action: Record<string, unknown>, confirm: boolean): Promise<ActionOutcome> {
  if (!armed.has(agentId)) {
    throw new McityError(
      "Take control of this agent before sending it actions.",
      409,
      "/api/actions",
    );
  }
  const held = leases.get(agentId);
  // Nobody here let it go: it is being asked for again. Disarmed for it, as this once did, everything it was on ended.
  if (!held) throw new McityError(WAITING_TEXT, 409, "/api/actions");

  touch(agentId); // keeps control alive while it is being used
  const kind = String(action.kind ?? "");
  const expectation = confirm ? await expectationFor(action, agentId) : null;
  // The state before, and where the agent's events stood, read together: the mark is how its refusal is told apart.
  const [before, mark] = expectation
    ? await Promise.all([probe(agentId, expectation.source, action), markEvents(agentId)])
    : [null, null];

  // A walk to a tile is noted as it leaves: when it is seen to land teaches the stage's clock.
  noteWalkOrder(agentId, action);
  // In the ledger before it goes: a restart, or an answer lost on the way back, still leaves a line.
  const line = kind === "crystal_transfer" ? await noteSendGoing(agentId, action) : null;
  const settled = await acceptUnderWay(action);
  try {
    let outcome: ActionOutcome | null = null;
    try {
      await postAction(agentId, held.session.token, action);
    } catch (err) {
      // The game said no, or a walk or a word that can simply go again: as it always was.
      if (err instanceof McityError || !SPENDS.has(kind)) {
        if (line) settleSending(agentId, line.atMs, { kind: "crystal_transfer", status: "failed", detail: `To ${line.to} — not sent: ${brief(err)}` });
        throw err;
      }
      // No answer at all: the game may have taken it. Said so, and never as not sent.
      outcome = {
        status: "pending",
        detail: `The game did not answer (${brief(err)}), so it may have gone through. ${expectation?.pending ?? "Look before sending it again."}`,
      };
    }
    if (!outcome) {
      try {
        outcome = await confirmOutcome(agentId, action, expectation, before, mark);
      } catch (err) {
        // Sent, and then could not be watched: a crystal send is in doubt, never "not sent", and held like one.
        if (line) {
          settleSending(agentId, line.atMs, { kind: "crystal_transfer", status: "pending", detail: `To ${line.to} — sent, but could not be confirmed: ${brief(err)}` });
          holdIfUnconfirmed(agentId, action, { status: "pending", detail: "" });
        }
        throw err;
      }
    }
    tradeSettled(action, outcome);
    await noteIfTransaction(agentId, action, outcome, expectation, line);
    await noteTradeDone(agentId, outcome, expectation);
    return outcome;
  } finally {
    settled();
  }
}

/**
 * Sends an action on an agent's session. One the game has forgotten since the last heartbeat answers 401 (the game's
 * own helper, 2026-12-12): the session is renewed and the action sent once more, as that helper does. It was never
 * taken, so it cannot happen twice.
 */
async function postAction(agentId: string, token: string, action: Record<string, unknown>): Promise<unknown> {
  try {
    return await postJson<unknown>("/api/actions", token, { ...action, agentId }, ACTION_TIMEOUT_MS);
  } catch (err) {
    const gone =
      err instanceof McityError && (err.status === 401 || (refusedByGame(err) && /control_session_lost/.test(err.message)));
    if (!gone) throw err;
    await renewNow(agentId);
    const now = leases.get(agentId)?.session.token;
    if (!now) throw leaseLapsed(agentId) ? new McityError(WAITING_TEXT, 409, "/api/actions") : err;
    // The session stands: it was the action that was refused.
    if (now === token) throw err;
    return postJson<unknown>("/api/actions", now, { ...action, agentId }, ACTION_TIMEOUT_MS);
  }
}

/**
 * One action for an agent this server may not be holding: under its own lease
 * when it is held, else on one borrowed for the action and handed back. For
 * the fleet's one-press orders — eat now — on agents nobody took control of.
 */
export async function submitOnce(agentId: string, action: Record<string, unknown>): Promise<ActionOutcome> {
  if (armed.has(agentId) && leases.has(agentId)) return submitAction(agentId, action, { byHand: true });
  return withLease(agentId, async (token) => {
    const expectation = await expectationFor(action, agentId);
    const [before, mark] = expectation
      ? await Promise.all([probe(agentId, expectation.source, action), markEvents(agentId)])
      : [null, null];
    const settled = await acceptUnderWay(action);
    try {
      await postJson("/api/actions", token, { ...action, agentId }, ACTION_TIMEOUT_MS);
      const outcome = await confirmOutcome(agentId, action, expectation, before, mark);
      tradeSettled(action, outcome);
      await noteIfTransaction(agentId, action, outcome, expectation);
      await noteTradeDone(agentId, outcome, expectation);
      return outcome;
    } finally {
      settled();
    }
  });
}

/**
 * One action, then a few seconds' watch on the agent's event log for the game
 * turning it down — for the presses with nothing of their own to confirm by
 * (an event's vote or verse), and for those whose effect takes longer to show
 * than a button should wait (a walk over, under way for many seconds).
 *
 * The tail is read before the send, so a refusal already in it from an
 * earlier press is not taken for this one's, and every look after keeps what
 * it has seen: recent-events is a short rolling tail, and a single read after
 * the fact can miss a line already pushed out of it. A refusal comes back
 * failed, with the game's reason. `landed`, when given, is asked at each look
 * whether the action has visibly taken — from fields the game documents — and
 * its words come back confirmed. Anything else, at the end of the window,
 * comes back pending: sent, and not refused so far. Never as success.
 */
export async function submitWatched(
  agentId: string,
  action: Record<string, unknown>,
  { windowMs = 8_000, landed }: { windowMs?: number; landed?: () => Promise<string | null> } = {},
): Promise<ActionOutcome> {
  const kind = String(action.kind ?? "");
  const mark = await markEvents(agentId);
  const sentAt = Date.now();
  // Taken and held, or this throws as any action would.
  await submitAction(agentId, action, { confirm: false, byHand: true });
  // Whether it landed is asked once a second: the events are looked at more often (nextLookMs), as they keep so little.
  let askedAt = sentAt;
  while (Date.now() < sentAt + windowMs) {
    await sleep(nextLookMs(Date.now() - sentAt));
    const refused = refusalIn(await lookAtEvents(agentId, mark), agentId, kind);
    if (refused) return { status: "failed", detail: refused };
    if (!landed || Date.now() - askedAt < LANDED_EVERY_MS) continue;
    askedAt = Date.now();
    const took = await landed().catch(() => null);
    if (took) return { status: "confirmed", detail: took };
  }
  return { status: "pending", detail: "Sent — not refused so far." };
}
const LANDED_EVERY_MS = 1_000;

/**
 * Why the game is sure to refuse a trade action, when that can be told here before it is sent; null to send it. For
 * now one case: an offer from an agent already holding the most open offers an agent may have (5, docs:
 * gameplay/agent-trades). A read that fails, or one of the public market only, tells nothing, and the action goes.
 * Said at once, without waiting on the game's word, which a busy agent's crowded event tail kept out of sight for
 * ten seconds and more (the controller, 2026-12-11: an offer from an agent whose slots were full).
 */
export async function tradeRefusal(agentId: string, action: Record<string, unknown>): Promise<string | null> {
  if (action.kind !== "offer_trade") return null;
  const { readTradeOffers, TRADE_RULES } = await import("./agent-trades");
  const read = await readTradeOffers(agentId).catch(() => null);
  if (!read || read.via === "public") return null;
  const now = Date.now();
  const open = read.offers.filter((o) => o.makerAgentId === agentId && (!o.expiresAtMs || o.expiresAtMs > now)).length;
  return open >= TRADE_RULES.maxOpen
    ? `It already has ${open} open offers, the most an agent may have: withdraw one on its Trade tab first.`
    : null;
}

/**
 * How often the agent's state is read for an action's effect, by how long ago it went. Its events are looked at far
 * more often (nextLookMs), as they keep so little. Agent trades are pressed by hand, seldom, and waited on, so their
 * state is read every 0.4 s at first, then every 1.4 s; anything else every two seconds.
 */
const stateEveryMs = (trade: boolean, sinceSentMs: number) => (trade ? (sinceSentMs < 2_500 ? 400 : 1_400) : 2_000);
/** An offer or a withdrawal shows on the list within a second or two; this long with no word, it is not coming. */
const TRADE_WAIT_MS = 15_000;
/** An accept shows in the bag as fast; a long wait covers a lagging observer. Over the weekly limit, the game says nothing at all. */
const ACCEPT_WAIT_MS = 20_000;

/** The wait-for-it-to-land loop, split out so `submitAction` has one exit to hook. */
async function confirmOutcome(
  agentId: string,
  action: Record<string, unknown>,
  expectation: Expectation | null,
  before: Probe | null,
  mark: EventMark | null,
): Promise<ActionOutcome> {
  if (!expectation || !before) {
    return { status: "pending", detail: "Sent — this action has nothing observable to confirm." };
  }

  const kind = String(action.kind ?? "");
  const sentAt = Date.now();
  const deadline = sentAt + expectation.timeoutMs;
  const trade = /^(offer|accept|cancel)_trade$/.test(kind);
  const events = mark ?? { tick: null, seen: new Set<string>() };
  // The state is read beside the looks, never holding one up: a read of the bag can take longer than a look's gap.
  const state = { busy: false, readAt: sentAt, after: null as Probe | null, failed: null as unknown };
  while (Date.now() < deadline) {
    await sleep(nextLookMs(Date.now() - sentAt));
    if (!state.busy && Date.now() - state.readAt >= stateEveryMs(trade, Date.now() - sentAt)) {
      state.busy = true;
      state.readAt = Date.now();
      // A read that fails ends the wait with its error, as it always has: the agent gone from the world (a 404) is not
      // waited on for a minute.
      void probe(agentId, expectation.source, action)
        .then((p) => (state.after = p), (err: unknown) => (state.failed = err ?? new Error("the agent could not be read")))
        .finally(() => (state.busy = false));
    }
    // The game's own refusal first: it is its word on this action, where a
    // change in the agent's state may be something else's doing.
    const refused = refusalIn(await lookAtEvents(agentId, events), agentId, kind);
    if (refused) return { status: "failed", detail: refused };
    if (state.failed) throw state.failed;
    const after = state.after;
    state.after = null;
    if (after && expectation.changed(before, after)) {
      return { status: "confirmed", detail: expectation.describe(before, after), ...expectation.extra?.(before, after) };
    }
  }
  return {
    status: "pending",
    detail:
      expectation.pending ??
      (trade
        ? "Sent, but the game has not taken it yet — another order of the agent's may have replaced it (a craft, a gathering switch). If it pays crystal, the owner's weekly crystal limit may be too low: the game drops a trade over it without a word. Look at the offers again before pressing again."
        : "Sent, but nothing has changed yet — it may still be walking there."),
  };
}

const LEDGER_KINDS = new Set<string>(["trade", "crystal_transfer", "deliver_quest", "offer_trade", "accept_trade", "cancel_trade"]);

/** An agent trade, in words: "2 × Cinder Blade for 5,000 Crystal". */
async function tradeWords(o: { give: string; giveQ: number; want: string; wantQ: number }): Promise<string> {
  const names = await getStaticWorld()
    .then((w) => new Map(w.content.items.map((i) => [i.id, i.name])))
    .catch(() => null);
  const name = (id: string) => names?.get(id) ?? titleCase(id);
  return `${o.giveQ.toLocaleString()} × ${name(o.give)} for ${o.wantQ.toLocaleString()} × ${name(o.want)}`;
}

/**
 * Agent trades in the record: an offer opened or withdrawn, and an offer accepted, with what moved. Only the side
 * that pressed: the game tells the maker of an accept in its events, which this server does not read for it.
 */
async function noteAgentTrade(
  agentId: string,
  action: Record<string, unknown>,
  outcome: ActionOutcome,
  expectation?: Pick<Expectation, "about" | "trade"> | null,
): Promise<void> {
  const kind = String(action.kind);
  const about = expectation?.about;
  // How each offer ends is followed from the market's feed (offer-watch.ts); any trade press starts it, if the boot did not.
  const watch = await import("./offer-watch");
  watch.startOfferWatch();
  const offerId = typeof action.offerId === "string" ? action.offerId : undefined;
  // The verb as it went: a refused or untaken press is not said as done ("Accepted an offer — Sent, but the game has
  // not taken it yet" read as an accept).
  const verb = (done: string, waiting: string, refused: string) =>
    outcome.status === "confirmed" ? done : outcome.status === "pending" ? waiting : refused;
  if (kind === "offer_trade") {
    const words = await tradeWords({
      give: String(action.giveItemId),
      giveQ: Number(action.giveQuantity),
      want: String(action.wantItemId),
      wantQ: Number(action.wantQuantity),
    });
    const to = typeof action.takerAgentId === "string" ? (await resolveAgentName(action.takerAgentId).catch(() => ({ name: action.takerAgentId as string }))).name : null;
    noteTransaction(agentId, {
      kind: "agent_trade",
      status: outcome.status,
      detail: `${verb("Offered", "Offering", "Could not offer")} ${words}${to ? `, to ${to}` : ", to anyone"} — ${outcome.detail}`,
      ...(outcome.offerId ? { offerId: outcome.offerId } : {}),
      ...(typeof action.takerAgentId === "string" ? { withId: action.takerAgentId } : {}),
    });
    return;
  }
  if (kind === "cancel_trade") {
    if (offerId && outcome.status !== "failed") watch.withdrawnHere(offerId, outcome.status === "confirmed");
    noteTransaction(agentId, {
      kind: "agent_trade",
      status: outcome.status,
      detail: `${verb("Offer withdrawn", "Withdrawing an offer", "Could not withdraw an offer")} — ${outcome.detail}`,
      ...(offerId ? { offerId, ...(outcome.status === "confirmed" ? { offerEnd: "withdrawn" as const } : {}) } : {}),
    });
    return;
  }
  const whose = about ?? "an offer";
  const maker = expectation?.trade?.offer.maker;
  noteTransaction(agentId, {
    kind: "agent_trade",
    status: outcome.status,
    detail: `${verb(`Accepted ${whose}`, `Accepting ${whose}`, `Could not accept ${whose}`)} — ${outcome.detail}`,
    ...(offerId ? { offerId } : {}),
    ...(maker ? { withId: maker } : {}),
    ...(outcome.status === "confirmed" && outcome.moves?.length ? { moves: outcome.moves } : {}),
  });
}

/**
 * An accept seen done goes in both bags' item logs, by the offer's terms: the
 * trade moves both at once, shaped like a craft (goods for goods), a sale or a
 * purchase, and was read as one. Only for our own agents (`noteTrade`).
 */
async function noteTradeDone(agentId: string, outcome: ActionOutcome, expectation: Expectation | null): Promise<void> {
  const t = expectation?.trade;
  if (!t || outcome.status !== "confirmed") return;
  const { offer } = t;
  const taker = await resolveAgentName(agentId).then(
    (n) => n.name,
    () => agentId,
  );
  noteTrade(agentId, { with: t.makerName, withId: offer.maker, moves: [[offer.give, offer.takerGets], [offer.want, -offer.wantQ]] });
  noteTrade(offer.maker, { with: taker, withId: agentId, moves: [[offer.give, -offer.giveQ], [offer.want, offer.makerGets]] });
  // The maker's side in its ledger, when the maker is ours: an offer named for this agent is not in the market's
  // feed, so this is the only word of it; a public one's word from the feed waits for this (acceptingHere).
  const { offerTaken } = await import("./offer-watch");
  await offerTaken(
    {
      offerId: offer.id,
      makerAgentId: offer.maker,
      giveItemId: offer.give,
      giveQuantity: offer.giveQ,
      wantItemId: offer.want,
      wantQuantity: offer.wantQ,
      makerReceives: offer.makerGets,
      takerAgentId: offer.taker,
    },
    agentId,
    { itemLog: false },
  );
}

/**
 * A trade press seen done: an offer accepted or withdrawn leaves the market as last read at once, and every open Trade
 * tab hears of it and reads its offers again, ahead of the press's own answer (agent-trades.ts marketAfterTrade).
 */
function tradeSettled(action: Record<string, unknown>, outcome: ActionOutcome): void {
  const kind = String(action.kind ?? "");
  if (outcome.status !== "confirmed" || !/^(offer|accept|cancel)_trade$/.test(kind)) return;
  const offerId = typeof action.offerId === "string" ? action.offerId : null;
  void import("./agent-trades").then(
    (t) => t.marketAfterTrade?.(kind, offerId),
    () => undefined,
  );
}

/**
 * An accept, said to the offer watch while it is under way (offer-watch.ts acceptingHere); a function to call once it
 * has settled, its lines written. Any other action: nothing to say.
 */
async function acceptUnderWay(action: Record<string, unknown>): Promise<() => void> {
  if (action.kind !== "accept_trade" || typeof action.offerId !== "string") return () => {};
  const { acceptingHere } = await import("./offer-watch");
  return acceptingHere(action.offerId);
}

/** Crystal and items moving is worth a permanent line, whoever pressed the button. */
async function noteIfTransaction(
  agentId: string,
  action: Record<string, unknown>,
  outcome: ActionOutcome,
  /** The action's expectation: what it was about ("Ben's offer"), and an accept's offer as it stood. */
  expectation?: Pick<Expectation, "about" | "trade"> | null,
  /** A crystal send's line, written as it went (noteSendGoing): settled here rather than written again. */
  line?: SendLine | null,
): Promise<void> {
  const kind = String(action.kind ?? "");
  if (!LEDGER_KINDS.has(kind)) return;
  if (kind === "offer_trade" || kind === "accept_trade" || kind === "cancel_trade") {
    await noteAgentTrade(agentId, action, outcome, expectation);
    return;
  }

  let detail = outcome.detail;
  if (kind === "trade" && typeof action.merchantName === "string") {
    detail = `${action.merchantName} — ${detail}`;
  } else if (kind === "crystal_transfer" && typeof action.recipientAgentId === "string") {
    // Worth the extra read: "user-agent-dsz2tgvinwopijq" tells nobody anything
    // a week later, and the name is almost always warm in the cache already.
    const { name } = await resolveAgentName(action.recipientAgentId).catch(() => ({
      name: action.recipientAgentId as string,
    }));
    detail = `To ${name} — ${detail}`;
  } else if (kind === "deliver_quest" && typeof action.questId === "string") {
    detail = `${titleCase(action.questId)} — ${detail}`;
  }

  // Who the crystal went to, and what moved, by id: a send to one of our own agents is kept apart from trades.
  const sent = Math.round(Number(action.quantity ?? 0));
  const ids =
    kind === "crystal_transfer" && typeof action.recipientAgentId === "string"
      ? {
          withId: action.recipientAgentId,
          ...(outcome.status !== "failed" && sent > 0 ? { moves: [["crystal", -sent]] as [string, number][] } : {}),
        }
      : kind === "trade" && outcome.status === "confirmed" && outcome.moves?.length
        ? { moves: outcome.moves }
        : {};
  if (line) settleSending(agentId, line.atMs, { kind: "crystal_transfer", status: outcome.status, detail, ...ids });
  else noteTransaction(agentId, { kind: kind as TransactionKind, status: outcome.status, detail, ...ids });

  // The other side of a transfer. Only the sender passes through here, so the
  // agent that received the crystal had no record of it: its log never
  // showed what another of ours had sent. Written whether or not this server holds a
  // key for the recipient — the log is ours either way — and never for a
  // refusal.
  if (
    kind === "crystal_transfer" &&
    typeof action.recipientAgentId === "string" &&
    outcome.status !== "failed"
  ) {
    const { name: from } = await resolveAgentName(agentId).catch(() => ({ name: agentId }));
    const quantity = Math.round(Number(action.quantity ?? 0));
    noteTransaction(action.recipientAgentId, {
      kind: "crystal_transfer",
      status: outcome.status,
      detail: `From ${from} — +${quantity.toLocaleString()} crystal`,
      withId: agentId,
      ...(quantity > 0 ? { moves: [["crystal", quantity]] as [string, number][] } : {}),
    });
  }
}
