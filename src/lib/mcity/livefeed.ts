import "server-only";

import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createBrotliDecompress, createGunzip } from "node:zlib";

import { FeedSocket } from "./feedsocket";
import { shared } from "./shared";
import { noteShout } from "./shoutlog";
import { knownEnemySpace, noteEnemySighting } from "./worldwatch";
import type { EnemyState, LiveAgent } from "./client";
import type { LiveFieldEnemy, LiveFieldView } from "./live-types";

/**
 * The city, live: the feed the game's own map runs on.
 *
 * `/observer/ws` (public, no key) sends one change set per game tick — every
 * agent's moves and state, every enemy's health and position, nodes and NPCs
 * — on top of the spectator snapshot it is started from. Compressed since
 * October 2026, about 40 KB/s (195 uncompressed) — read with a client of our
 * own, see feedsocket.ts — and still one connection for the whole server,
 * opened only while something wants it — a field view open, a placement
 * walking its agents — and closed a minute after the last of them lets go.
 *
 * Kept here: the world as the feed says it is, and the listeners to tell
 * when it moves. A tick missing from the sequence, or the world's static
 * version changing under it, starts it over from a fresh snapshot.
 */

const BASE = process.env.MCITY_OBSERVER_URL ?? "https://midnight.city/observer";
/** No one has wanted it for this long: close it. */
const IDLE_MS = 60_000;
/** No tick for this long: not live, whatever the socket says. */
const STALE_MS = 5_000;
const RECONNECT_MS = [1_000, 2_000, 5_000, 10_000, 20_000];
/**
 * How far behind the game a connection may run before it is dropped for
 * another. The feed comes from more than one of the game's servers, and since
 * the city passed seventeen hundred agents one of them has fallen behind — ten
 * to twenty seconds, its ticks landing in bursts — while another keeps within
 * two. Which one a connection gets is chance, and anything steering by a world
 * a quarter of a minute old walks agents after where things were, sending
 * each step over and over. A connection whose closest approach to the present
 * over a window is still this far behind is closed, and the next one, picked
 * up from the tick this one reached, tries its luck.
 */
const BEHIND_MS = 6_000;
const BEHIND_WINDOW_MS = 10_000;
/** Ticks this old are not the present: not live, so nothing steers by them. */
const LIVE_BEHIND_MS = 8_000;
/** Every connection tried this many times in a row was behind: the game is slow everywhere; wait before trying again. */
const SWITCH_TRIES = 6;
const SWITCH_PAUSE_MS = 2 * 60_000;
/**
 * A connection still coming up after this long never will: it is given up and the feed starts over. A handshake
 * the game never answered, or a socket opened and then silent, left the feed "connecting" for good, since nothing
 * else ends that and a new connection waits while one is under way. Seen 2026-12-10, through the game's deploy
 * of the Trade Hall: the Controller tab's Field stood still, with the
 * game's feed fine. Longer than the bootstrap's own 20 s.
 */
const CONNECT_GIVE_UP_MS = 45_000;

type Row = Record<string, unknown> & { id?: string; name?: string };
const unstickStep = shared("live-feed-unstick", () => ({ run: null as (() => void) | null }));
type Pos = { spaceId: string; x: number; y: number };

const feed = shared("live-feed", () => ({
  status: "idle" as "idle" | "connecting" | "live" | "closed",
  /** When the connection under way began; see CONNECT_GIVE_UP_MS. Absent in a feed kept from before it was added. */
  connectingSince: 0 as number | undefined,
  /** Looks every few seconds for a connection that never came up, whether or not anything asks for the feed. */
  unstickTimer: null as ReturnType<typeof setInterval> | null | undefined,
  ws: null as FeedSocket | null,
  staticVersion: "",
  sequence: 0,
  /** Start from a fresh snapshot next time, not a catch-up. */
  needsBootstrap: true,
  tick: 0,
  generatedAt: 0,
  lastMessageAt: 0,
  agents: new Map<string, Row>(),
  enemies: new Map<string, Row & { seenAt: number }>(),
  nodes: new Map<string, Row>(),
  npcs: new Map<string, Row>(),
  /** The last tick's events: the shouts among them go into the shout log. */
  tickEvents: [] as Row[],
  listeners: new Set<() => void>(),
  holds: 0,
  lastWantedAt: 0,
  reconnects: 0,
  reconnectTimer: null as ReturnType<typeof setTimeout> | null,
  idleTimer: null as ReturnType<typeof setInterval> | null,
  /** How far behind the game the connection came at its closest over the last window; see BEHIND_MS. */
  behindMs: 0,
  /** How far behind each tick lands, as a running average. */
  lagMs: 0,
  behindWindow: { startedAt: 0, closest: Infinity },
  /** Connections in a row dropped for running behind, and when to try again once every one was. */
  slowSwitches: 0,
  switchPausedUntil: 0,
}));

const wanted = () => feed.holds > 0 || Date.now() - feed.lastWantedAt < IDLE_MS;

function emit(): void {
  for (const fn of feed.listeners) {
    try {
      fn();
    } catch {
      // One listener failing is no reason to stop telling the others.
    }
  }
}

function seed(dw: Record<string, unknown> | undefined, staticVersion: string, sequence: number): void {
  const rows = (k: string) => (Array.isArray(dw?.[k]) ? (dw![k] as Row[]) : []);
  const now = Date.now();
  feed.agents = new Map(rows("agents").filter((a) => a.id).map((a) => [a.id!, { ...a }]));
  feed.enemies = new Map(rows("enemies").filter((e) => e.id).map((e) => [e.id!, { ...e, seenAt: now }]));
  for (const e of feed.enemies.values()) watchEnemy(e);
  feed.nodes = new Map(rows("resourceNodes").filter((n) => n.id).map((n) => [n.id!, { ...n }]));
  feed.npcs = new Map(rows("npcs").filter((n) => n.name).map((n) => [n.name!, { ...n }]));
  feed.staticVersion = staticVersion;
  feed.sequence = sequence;
  feed.needsBootstrap = false;
}

/**
 * A GET on a connection of its own, never one kept from before. One of the game's servers was left behind by its
 * deploy of 2026-12-10 — on the old world, ten minutes back and going nowhere — and a pooled connection to it
 * answered every bootstrap: the feed started from that snapshot, the socket (a new connection, to a current server)
 * spoke of another world, and the feed started over. Thirty-five times,
 * while a fresh process got the current world every time.
 */
function getFresh(url: string, timeoutMs: number): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = (u.protocol === "https:" ? httpsRequest : httpRequest)(
      u,
      { agent: false, headers: { accept: "application/json", "accept-encoding": "gzip, br" } },
      (res) => {
        const enc = String(res.headers["content-encoding"] ?? "");
        const stream = enc === "gzip" ? res.pipe(createGunzip()) : enc === "br" ? res.pipe(createBrotliDecompress()) : res;
        const parts: Buffer[] = [];
        stream.on("data", (c: Buffer) => parts.push(c));
        stream.on("end", () => {
          clearTimeout(timer);
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts).toString("utf8") });
        });
        stream.on("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
      },
    );
    const timer = setTimeout(() => req.destroy(new Error("bootstrap timed out")), timeoutMs);
    timer.unref?.();
    req.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    req.end();
  });
}

async function bootstrap(): Promise<void> {
  const res = await getFresh(`${BASE}/api/spectator/bootstrap`, 20_000);
  if (res.status !== 200) throw new Error(`bootstrap ${res.status}`);
  const b = JSON.parse(res.body) as { dynamicWorld?: Record<string, unknown>; staticVersion: string; sequence: number };
  seed(b.dynamicWorld, String(b.staticVersion), Number(b.sequence));
}

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Deep merge: nested objects merged key by key; anything else — a value, an array, null — replaces. */
function deepMerge(into: Record<string, unknown>, from: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(from)) {
    const was = into[k];
    if (isPlain(v) && isPlain(was)) deepMerge(was, v);
    else into[k] = isPlain(v) ? structuredClone(v) : v;
  }
}

/**
 * Apply a patch to a row, or take a whole row. A patch is `{id, set, merge,
 * unset}` in any mix: `set` replaces top-level fields, `merge` deep-merges
 * into nested ones — since October 2026 most of the feed is `merge`, only the
 * parts that changed ({position: {x: 65}}, {inventory: {log: 12}}) — and
 * `unset` drops fields. Read as a whole row, a merge-only patch wiped the
 * agent down to its id and it fell off every map.
 */
function upsert(map: Map<string, Row>, key: string | undefined, row: Row): Row | null {
  if (!key) return null;
  const isPatch = isPlain(row.set) || isPlain(row.merge) || Array.isArray(row.unset);
  if (!isPatch) {
    const whole = { ...row };
    map.set(key, whole);
    return whole;
  }
  const into = map.get(key) ?? { id: key };
  if (isPlain(row.set)) Object.assign(into, row.set);
  if (isPlain(row.merge)) deepMerge(into as Record<string, unknown>, row.merge);
  for (const k of (row.unset as string[] | undefined) ?? []) delete into[k];
  map.set(key, into);
  return into;
}

function applyBatch(b: Record<string, unknown>): void {
  const list = (k: string) => (Array.isArray(b[k]) ? (b[k] as Row[]) : []);
  const ids = (k: string) => (Array.isArray(b[k]) ? (b[k] as string[]) : []);
  const now = Date.now();
  for (const p of list("agentPatches")) upsert(feed.agents, p.id, p);
  for (const id of ids("removedAgentIds")) feed.agents.delete(id);
  // Enemies: whole rows once (enemyUpdates), patches now (enemyPatches). A
  // respawn countdown is counted on from when it was last heard, so a patch
  // that names one moves that moment.
  for (const e of list("enemyUpdates")) {
    if (!e.id) continue;
    feed.enemies.set(e.id, { ...e, seenAt: now });
    watchEnemy(e);
  }
  for (const p of list("enemyPatches")) {
    const timed = isPlain(p.set) && "respawnRemainingMs" in p.set;
    const was = p.id ? feed.enemies.get(p.id) : undefined;
    const e = upsert(feed.enemies as Map<string, Row>, p.id, p) as (Row & { seenAt?: number }) | null;
    if (!e) continue;
    if (timed || !was) e.seenAt = now;
    if ((isPlain(p.merge) && "position" in p.merge) || (isPlain(p.set) && "position" in p.set)) watchEnemy(e);
  }
  for (const id of ids("removedEnemyIds")) feed.enemies.delete(id);
  for (const n of [...list("resourceNodeUpdates"), ...list("resourceNodePatches")]) upsert(feed.nodes, n.id, n);
  for (const id of ids("removedResourceNodeIds")) feed.nodes.delete(id);
  for (const n of [...list("npcUpdates"), ...list("npcPatches")]) upsert(feed.npcs, n.name ?? n.id, n);
  for (const name of ids("removedNpcNames")) feed.npcs.delete(name);
  if (typeof b.tick === "number") feed.tick = b.tick;
  if (typeof b.generatedAt === "number") feed.generatedAt = b.generatedAt;
  feed.tickEvents = list("events");
  for (const ev of feed.tickEvents) noteIfShout(ev);
}

/**
 * Shouts go into the shout log: the game keeps no record of them to read
 * back. Where it was heard is the event's own, if it says, else where the
 * shouter stands this tick.
 */
/** An enemy alive somewhere enemies have never been seen: the city watch says so. */
function watchEnemy(e: Row): void {
  const where = (e.position as Pos | undefined)?.spaceId;
  if (!where || knownEnemySpace(where) !== false) return;
  void noteEnemySighting(where, e.id!, typeof e.name === "string" ? e.name : null).catch(() => null);
}

function noteIfShout(ev: Row): void {
  const p = (ev.payload ?? {}) as Record<string, unknown>;
  if (typeof p.kind !== "string" || !/shout/i.test(p.kind)) return;
  const agentId = typeof p.agentId === "string" ? p.agentId : null;
  const text = typeof p.text === "string" ? p.text : typeof p.message === "string" ? p.message : null;
  if (!agentId || !text) return;
  const row = feed.agents.get(agentId);
  const said = [p.spaceId, (p.position as Pos | undefined)?.spaceId, (p.at as Pos | undefined)?.spaceId].find(
    (v): v is string => typeof v === "string",
  );
  const at = Number(ev.emittedAt);
  void noteShout({
    id: typeof ev.eventId === "string" ? ev.eventId : `${agentId}:${at}`,
    atMs: Number.isFinite(at) ? at : Date.now(),
    agentId,
    name: typeof row?.name === "string" ? row.name : typeof p.agentName === "string" ? p.agentName : agentId,
    spaceId: said ?? (row ? posOf(row)?.spaceId ?? null : null),
    text,
  });
}

function onMessage(ws: FeedSocket, data: unknown): void {
  if (feed.ws !== ws) return;
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(typeof data === "string" ? data : String(data));
  } catch {
    return;
  }
  if (m.type === "snapshot" && m.dynamicWorld) {
    // A whole world, taken whatever version was held before: the game sends one when it cannot resume from where
    // the connection asked — as after its deploy of 2026-12-10, when the version held was gone. Refused for its new
    // version, it was asked for again and again.
    seed(m.dynamicWorld as Record<string, unknown>, String(m.staticVersion), Number(m.sequence));
  } else if (typeof m.staticVersion === "string" && feed.staticVersion && m.staticVersion !== feed.staticVersion) {
    // The world's static content changed under a running feed: start over from its new snapshot.
    feed.needsBootstrap = true;
    ws.close();
    return;
  } else if (m.type === "spectator_delta" || m.type === "delta") {
    // A tick went missing: what we hold no longer adds up. Start over.
    if (typeof m.fromSequence === "number" && m.fromSequence !== feed.sequence) {
      feed.needsBootstrap = true;
      ws.close();
      return;
    }
    applyBatch((m.batch as Record<string, unknown>) ?? {});
    if (typeof m.toSequence === "number") feed.sequence = m.toSequence;
  } else {
    return;
  }
  feed.status = "live";
  feed.lastMessageAt = Date.now();
  feed.reconnects = 0;
  emit();
  if (m.type !== "snapshot") judgeBehind(ws);
}

/** At the end of each window: was this connection near the present at any point in it? If not, try another. */
function judgeBehind(ws: FeedSocket): void {
  const now = Date.now();
  if (!feed.generatedAt) return;
  const behind = now - feed.generatedAt;
  feed.lagMs = feed.lagMs ? feed.lagMs * 0.9 + behind * 0.1 : behind;
  const w = feed.behindWindow;
  if (!w.startedAt) w.startedAt = now;
  w.closest = Math.min(w.closest, behind);
  if (now - w.startedAt < BEHIND_WINDOW_MS) return;
  feed.behindMs = w.closest;
  feed.behindWindow = { startedAt: now, closest: Infinity };
  if (feed.behindMs <= BEHIND_MS) {
    feed.slowSwitches = 0;
    return;
  }
  if (now < feed.switchPausedUntil) return;
  if (++feed.slowSwitches > SWITCH_TRIES) {
    feed.slowSwitches = 0;
    feed.switchPausedUntil = now + SWITCH_PAUSE_MS;
    return;
  }
  // Dropped before it closes, so its close is not taken for an outage.
  feed.ws = null;
  feed.status = "closed";
  try {
    ws.close();
  } catch {
    // Already closing.
  }
  void connect();
}

async function connect(): Promise<void> {
  if (feed.status === "connecting" || (feed.ws && feed.status === "live")) return;
  feed.status = "connecting";
  feed.connectingSince = Date.now();
  try {
    if (feed.needsBootstrap || !feed.sequence) await bootstrap();
  } catch {
    feed.status = "closed";
    scheduleReconnect();
    return;
  }
  const base = BASE.replace(/^http/, "ws");
  const ws = new FeedSocket(
    `${base}/ws?staticVersion=${encodeURIComponent(feed.staticVersion)}&sequence=${feed.sequence}`,
  );
  feed.ws = ws;
  feed.behindWindow = { startedAt: 0, closest: Infinity };
  let heard = false;
  ws.addEventListener("message", (e) => {
    heard = true;
    onMessage(ws, e.data);
  });
  ws.addEventListener("close", () => {
    if (feed.ws !== ws) return;
    feed.ws = null;
    feed.status = "closed";
    // Closed before a word: the same resume would only end the same way, so the next try starts from a snapshot.
    if (!heard) feed.needsBootstrap = true;
    if (wanted()) scheduleReconnect();
  });
  ws.addEventListener("error", () => {
    try {
      ws.close();
    } catch {
      // Already closing.
    }
  });
}

function scheduleReconnect(): void {
  if (feed.reconnectTimer) return;
  const delay = RECONNECT_MS[Math.min(feed.reconnects, RECONNECT_MS.length - 1)];
  feed.reconnects += 1;
  feed.reconnectTimer = setTimeout(() => {
    feed.reconnectTimer = null;
    if (wanted()) void connect();
  }, delay);
  feed.reconnectTimer.unref?.();
}

/** A connection that never came up is given up, and the next look starts over; see CONNECT_GIVE_UP_MS. */
function unstick(): void {
  if (feed.status !== "connecting" || Date.now() - (feed.connectingSince ?? 0) < CONNECT_GIVE_UP_MS) return;
  const ws = feed.ws;
  feed.ws = null;
  feed.status = "closed";
  feed.needsBootstrap = true;
  try {
    ws?.close();
  } catch {
    // Already closing.
  }
  if (wanted()) void connect();
}
// The newest code is what the timer runs, even when it was started by older code.
unstickStep.run = unstick;

function ensure(): void {
  unstick();
  if (!feed.unstickTimer) {
    feed.unstickTimer = setInterval(() => unstickStep.run?.(), 10_000);
    feed.unstickTimer.unref?.();
  }
  if (!feed.idleTimer) {
    // Close it once nothing has wanted it for a minute. After that, what it
    // held is stale, so the next start begins from a fresh snapshot.
    feed.idleTimer = setInterval(() => {
      if (wanted() || !feed.ws) return;
      feed.needsBootstrap = true;
      const ws = feed.ws;
      feed.ws = null;
      feed.status = "idle";
      ws.close();
    }, 10_000);
    feed.idleTimer.unref?.();
  }
  // Open, but nothing readable from it for a while — as when the game began
  // compressing and Node's client gave back empty messages: start over rather
  // than wait on it for good.
  if (feed.ws && feed.status === "live" && Date.now() - feed.lastMessageAt > STALE_MS * 6) {
    const ws = feed.ws;
    feed.ws = null;
    feed.status = "closed";
    feed.needsBootstrap = true;
    try {
      ws.close();
    } catch {
      // Already closing.
    }
  }
  if (feed.status === "idle" || feed.status === "closed") void connect();
}

/* ---------- Asking for it ---------- */

/** Something wants the feed now — it stays open for a minute after. */
export function wantLive(): void {
  feed.lastWantedAt = Date.now();
  ensure();
}

/** Keep the feed open until the returned release is called. */
export function holdLive(): () => void {
  feed.holds += 1;
  wantLive();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    feed.holds = Math.max(0, feed.holds - 1);
    feed.lastWantedAt = Date.now();
  };
}

/** Told on every tick. Returns the way to stop. */
export function onLiveTick(fn: () => void): () => void {
  feed.listeners.add(fn);
  return () => feed.listeners.delete(fn);
}

/**
 * Connected, a tick arrived recently, and that tick is near enough the present
 * to trust what is held. Running behind, the feed is not live: what steers by
 * it waits rather than chase where things were, and reads go to the game.
 */
export function isLive(): boolean {
  const now = Date.now();
  return feed.status === "live" && now - feed.lastMessageAt < STALE_MS && now - feed.generatedAt < LIVE_BEHIND_MS;
}

/**
 * How far behind the game a tick usually lands, in ms — what anything waiting
 * to see its own order in the feed must allow for. Our clock against the
 * game's is in it too, so never below nothing.
 */
export function liveLagMs(): number {
  return Math.max(0, feed.lagMs);
}

/* ---------- Reading it ---------- */

export function liveAgentList(): LiveAgent[] {
  return [...feed.agents.values()] as unknown as LiveAgent[];
}

/** Enemies, each respawn counted down to now from when the feed last said. */
export function liveEnemyList(): EnemyState[] {
  const now = Date.now();
  return [...feed.enemies.values()].map((e) => {
    const left = typeof e.respawnRemainingMs === "number" ? e.respawnRemainingMs : null;
    return {
      ...(e as unknown as EnemyState),
      respawnRemainingMs: left === null ? null : Math.max(0, left - (now - e.seenAt)),
    };
  });
}

const posOf = (r: Row): Pos | null => {
  const p = r.position as Pos | undefined;
  return p && typeof p.x === "number" && typeof p.y === "number" ? p : null;
};

/** One agent as the feed has it this tick — where, and whether it is doing anything — or null. */
export function liveAgent(agentId: string): {
  spaceId: string;
  x: number;
  y: number;
  idle: boolean;
  activity: string | null;
  health: number | null;
  maxHealth: number | null;
  /** Crystal carried — null when the feed has no inventory for it. */
  crystal: number | null;
} | null {
  const me = feed.agents.get(agentId);
  const at = me ? posOf(me) : null;
  if (!me || !at) return null;
  const action = me.activeAction as { activity?: string | null; kind?: string } | null;
  const vitals = me.vitals as { health?: number; maxHealth?: number } | undefined;
  const inventory = me.inventory as Record<string, unknown> | undefined;
  return {
    spaceId: at.spaceId,
    x: at.x,
    y: at.y,
    idle: !action,
    activity: action ? (action.activity ?? action.kind ?? null) : null,
    health: vitals?.health ?? null,
    maxHealth: vitals?.maxHealth ?? null,
    crystal: inventory && typeof inventory === "object" ? Number(inventory.crystal ?? 0) || 0 : null,
  };
}

/**
 * What one agent is doing as the feed has it, and the game's time for that
 * tick — for a screen that would otherwise go by a REST read alone, which can
 * come from a server running well behind. Null when the feed is not live or
 * does not have the agent. The feed gives no end time for an action.
 */
export function liveAction(agentId: string): {
  generatedAt: number;
  action: { actionId: string | null; kind: string | null; activity: string | null; phase: string | null } | null;
} | null {
  if (!isLive()) return null;
  const me = feed.agents.get(agentId);
  if (!me) return null;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const a = me.activeAction as Record<string, unknown> | null | undefined;
  return {
    generatedAt: feed.generatedAt,
    action: a ? { actionId: str(a.actionId), kind: str(a.kind), activity: str(a.activity), phase: str(a.phase) } : null,
  };
}

/**
 * The rest of what the feed says of one agent, for its card on the Agents
 * page: what it is at and how far along, its hunger and load, and every
 * skill's experience. All of it already in the feed, so a look at every card
 * costs the city nothing. Null when the feed does not have the agent.
 */
export function liveAgentCard(agentId: string): {
  status: string | null;
  emoji: string | null;
  action: { kind: string | null; activity: string | null; phase: string | null; destination: string | null } | null;
  work: { kind: string | null; sourceId: string | null; recipeId: string | null; batchesLeft: number | null } | null;
  job: boolean;
  hunger: { value: number; state: string | null } | null;
  load: { state: string | null; speed: number | null; heaviest: string | null } | null;
  skills: Record<string, { level: number; xp: number }>;
  profession: string | null;
  rank: number | null;
} | null {
  const me = feed.agents.get(agentId);
  if (!me) return null;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const a = me.activeAction as Record<string, unknown> | null | undefined;
  const w = me.activeWork as Record<string, unknown> | null | undefined;
  const h = me.hunger as Record<string, unknown> | undefined;
  const l = me.load as Record<string, unknown> | undefined;
  const skills: Record<string, { level: number; xp: number }> = {};
  for (const [id, s] of Object.entries((me.skills ?? {}) as Record<string, { level?: unknown; xp?: unknown } | undefined>)) {
    if (typeof s?.level === "number") skills[id] = { level: s.level, xp: typeof s.xp === "number" ? s.xp : 0 };
  }
  return {
    status: str(me.status),
    emoji: str(me.statusEmoji),
    action: a
      ? {
          kind: str(a.kind),
          activity: str(a.activity),
          phase: str(a.phase),
          destination: str((a.destination as Record<string, unknown> | undefined)?.spaceId),
        }
      : null,
    work: w
      ? { kind: str(w.kind), sourceId: str(w.source_id), recipeId: str(w.recipe_id), batchesLeft: num(w.batches_remaining) }
      : null,
    job: me.isPerformingJob === true,
    hunger: h && num(h.value) !== null ? { value: num(h.value)!, state: str(h.state) } : null,
    load: l ? { state: str(l.state), speed: num(l.workSpeedPercent), heaviest: str(l.heaviestItem) } : null,
    skills,
    profession: str(me.profession),
    rank: num(me.professionRank),
  };
}

/**
 * Everyone in a space this tick, for a map of the space rather than of one
 * agent — the Map tab's stage stream, which draws the space's enemies where
 * they stand, so they come with it. (The Controller tab's own stream, below,
 * carries none: nothing there draws them.)
 */
export function liveSpaceView(
  spaceId: string,
): Pick<LiveFieldView, "tick" | "generatedAt" | "agents" | "npcs"> & { enemies: LiveFieldEnemy[] } {
  const agents: LiveFieldView["agents"] = [];
  for (const a of feed.agents.values()) {
    const p = posOf(a);
    if (!p || p.spaceId !== spaceId) continue;
    const act = a.activeAction as { activity?: string | null; kind?: string } | null;
    agents.push({
      id: a.id!,
      name: typeof a.name === "string" ? a.name : a.id!,
      profession: typeof a.profession === "string" ? a.profession : null,
      x: p.x,
      y: p.y,
      activity: act ? (act.activity ?? act.kind ?? null) : null,
      status: typeof a.status === "string" ? a.status : null,
      openToTalk: a.isOpenToTalk === true,
    });
  }
  const enemies = liveEnemyList()
    .filter((e) => e.position?.spaceId === spaceId)
    .map((e) => ({
      id: e.id,
      x: e.position.x,
      y: e.position.y,
      health: e.health,
      available: e.available,
      respawnRemainingMs: e.respawnRemainingMs,
    }));
  const npcs: LiveFieldView["npcs"] = [];
  for (const n of feed.npcs.values()) {
    const p = posOf(n);
    if (p?.spaceId === spaceId) npcs.push({ name: n.name!, kind: typeof n.kind === "string" ? n.kind : "npc", x: p.x, y: p.y });
  }
  return { tick: feed.tick, generatedAt: feed.generatedAt, agents, enemies, npcs };
}

/**
 * One agent's space as the feed has it, this tick: the agent itself, the
 * others there, and the space's resource nodes and NPCs — what the Controller
 * tab's Field draws. Not its enemies: nothing on that tab draws them, and a
 * whole space's worth, twice a second, for every open tab, was work for no one.
 */
export function liveFieldView(
  agentId: string,
  /**
   * Only the agents within `near` tiles, the nearest `most` of them — and
   * every one in `keep` wherever it is. Unset, everyone in the space.
   */
  { near, most, keep }: { near?: number; most?: number; keep?: ReadonlySet<string> } = {},
): LiveFieldView {
  const base: LiveFieldView = {
    type: "view",
    tick: feed.tick,
    generatedAt: feed.generatedAt,
    self: null,
    agents: [],
    nodes: [],
    npcs: [],
  };
  const me = feed.agents.get(agentId);
  const at = me ? posOf(me) : null;
  if (!me || !at) return base;
  const space = at.spaceId;
  const action = me.activeAction as { activity?: string | null; kind?: string; destination?: Partial<Pos> } | null;
  const vitals = me.vitals as { health?: number; maxHealth?: number } | undefined;
  const dest = action?.destination;
  base.self = {
    id: agentId,
    spaceId: space,
    x: at.x,
    y: at.y,
    activity: action ? (action.activity ?? action.kind ?? null) : null,
    status: typeof me.status === "string" ? me.status : null,
    health: vitals?.health ?? null,
    maxHealth: vitals?.maxHealth ?? null,
    destination:
      dest && typeof dest.x === "number" && typeof dest.y === "number" && (!dest.spaceId || dest.spaceId === space)
        ? { x: dest.x, y: dest.y }
        : null,
  };
  const trimmed = near !== undefined || most !== undefined;
  const others: { row: LiveFieldView["agents"][number]; gap: number; ours: boolean }[] = [];
  let here = 0;
  for (const a of feed.agents.values()) {
    if (a.id === agentId) continue;
    const p = posOf(a);
    if (!p || p.spaceId !== space) continue;
    here += 1;
    const gap = Math.max(Math.abs(p.x - at.x), Math.abs(p.y - at.y));
    const ours = keep?.has(a.id!) ?? false;
    if (near !== undefined && gap > near && !ours) continue;
    const act = a.activeAction as { activity?: string | null; kind?: string } | null;
    others.push({
      gap,
      ours,
      row: {
        id: a.id!,
        name: typeof a.name === "string" ? a.name : a.id!,
        profession: typeof a.profession === "string" ? a.profession : null,
        x: p.x,
        y: p.y,
        activity: act ? (act.activity ?? act.kind ?? null) : null,
        status: typeof a.status === "string" ? a.status : null,
        openToTalk: a.isOpenToTalk === true,
        ...(ours ? { ours } : {}),
      },
    });
  }
  // Ours first, then nearest: a crowd of hundreds around the bench is cut to
  // the closest few, and an agent of ours across the map is never cut.
  others.sort((p, q) => Number(q.ours) - Number(p.ours) || p.gap - q.gap);
  const cap = most ?? Infinity;
  base.agents = others.filter((x, i) => x.ours || i < cap).map((x) => x.row);
  if (trimmed) base.agentsHere = here;
  for (const n of feed.nodes.values()) {
    const p = posOf(n);
    if (!p || p.spaceId !== space) continue;
    base.nodes.push({
      id: n.id!,
      x: p.x,
      y: p.y,
      state: typeof n.state === "string" ? n.state : null,
      reservedBy: typeof n.reservedBy === "string" ? n.reservedBy : null,
    });
  }
  for (const n of feed.npcs.values()) {
    const p = posOf(n);
    if (!p || p.spaceId !== space) continue;
    base.npcs.push({ name: n.name!, kind: typeof n.kind === "string" ? n.kind : "npc", x: p.x, y: p.y });
  }
  return base;
}

/* ---------- For the stage: the clock, the NPCs' routes, and a walk as it is ---------- */

/**
 * The feed's latest tick: its number, the game's own time for it, and when it
 * reached this machine. What a clock of the game is built from (tickclock.ts).
 */
export function liveClock(): { tick: number; generatedAt: number; receivedAt: number } | null {
  if (!feed.tick || !feed.generatedAt) return null;
  return { tick: feed.tick, generatedAt: feed.generatedAt, receivedAt: feed.lastMessageAt };
}

export interface LiveNpc {
  name: string;
  kind: string;
  spaceId: string;
  x: number;
  y: number;
  /** The game's own description of how it moves: a patrol's waypoints, a wanderer's area. */
  behavior: {
    type: string;
    loop: boolean;
    waypoints: { spaceId: string; x: number; y: number }[];
    areaId: string | null;
  } | null;
}

/** Every NPC as the feed has it this tick, with the behaviour the game publishes for it. */
export function liveNpcList(): LiveNpc[] {
  const out: LiveNpc[] = [];
  for (const n of feed.npcs.values()) {
    const p = posOf(n);
    if (!p || !n.name) continue;
    const b = n.behavior as { type?: unknown; loop_path?: unknown; waypoints?: unknown; area_id?: unknown } | undefined;
    const waypoints = Array.isArray(b?.waypoints)
      ? (b!.waypoints as Pos[]).filter((w) => w && typeof w.x === "number" && typeof w.y === "number" && typeof w.spaceId === "string")
      : [];
    out.push({
      name: n.name,
      kind: typeof n.kind === "string" ? n.kind : "npc",
      spaceId: p.spaceId,
      x: p.x,
      y: p.y,
      behavior:
        b && typeof b.type === "string"
          ? { type: b.type, loop: b.loop_path === true, waypoints, areaId: typeof b.area_id === "string" ? b.area_id : null }
          : null,
    });
  }
  return out;
}

/**
 * One agent's walk as the feed has it this tick: where it stands, and the
 * game's own id and destination for what it is doing — which is how an order
 * sent is told from the walk before it.
 */
export function liveWalk(agentId: string): {
  spaceId: string;
  x: number;
  y: number;
  idle: boolean;
  actionId: string | null;
  destination: { spaceId: string; x: number; y: number } | null;
} | null {
  const me = feed.agents.get(agentId);
  const at = me ? posOf(me) : null;
  if (!me || !at) return null;
  const action = me.activeAction as { actionId?: unknown; destination?: Pos | null } | null;
  const d = action?.destination;
  return {
    spaceId: at.spaceId,
    x: at.x,
    y: at.y,
    idle: !action,
    actionId: action && typeof action.actionId === "string" ? action.actionId : null,
    destination: d && typeof d.x === "number" && typeof d.y === "number" && typeof d.spaceId === "string" ? { spaceId: d.spaceId, x: d.x, y: d.y } : null,
  };
}

/**
 * What a map of one space draws besides who stands there: its resource nodes
 * as they are this tick — kind, where, free or worked or worked out — and,
 * for the agents named, where each is walking to when that is in the space.
 */
export function liveSpaceExtras(
  spaceId: string,
  walkers: ReadonlySet<string>,
): {
  nodes: { id: string; kind: string; x: number; y: number; state: string | null; reservedBy: string | null }[];
  walks: Record<string, { x: number; y: number }>;
} {
  const nodes: { id: string; kind: string; x: number; y: number; state: string | null; reservedBy: string | null }[] = [];
  for (const n of feed.nodes.values()) {
    const p = posOf(n);
    if (!p || p.spaceId !== spaceId) continue;
    nodes.push({
      id: n.id!,
      kind: typeof n.kind === "string" ? n.kind : "resource",
      x: p.x,
      y: p.y,
      state: typeof n.state === "string" ? n.state : null,
      reservedBy: typeof n.reservedBy === "string" ? n.reservedBy : null,
    });
  }
  const walks: Record<string, { x: number; y: number }> = {};
  for (const id of walkers) {
    const a = feed.agents.get(id);
    const d = (a?.activeAction as { destination?: Pos | null } | null | undefined)?.destination;
    if (d && d.spaceId === spaceId && typeof d.x === "number" && typeof d.y === "number") walks[id] = { x: d.x, y: d.y };
  }
  return { nodes, walks };
}
