import "server-only";

import type {
  BoardPage,
  AgentsResponse,
  AreaDef,
  AreasResponse,
  CurrentSpace,
  SpaceDef,
  TeleportDef,
  ContextResponse,
  GameContent,
  InventoryResponse,
  LiveEventsResponse,
  LeaderboardOverview,
  MerchantsResponse,
  NavigationOptionsResponse,
  NeedsResponse,
  ProgressionResponse,
  RecentEventsResponse,
  ResourcesResponse,
  StaticWorldResponse,
  StandingsResponse,
  StatsResponse,
  ThreadMessagesResponse,
  ThreadsResponse,
  Position,
  QuestCapability,
  QuestDef,
} from "./types";
import { noteInventory } from "./itemlog";
import { isLive, liveAgentList, wantLive } from "./livefeed";
import { noteFoodIds } from "./meals";
import { noteLook } from "./safety-stop";
import { readProblems, worldProblems, type AgentRead, type Problem } from "./sense";
import { shared } from "./shared";
import { noteSkillVersion } from "./skill-version";
import { noteWorld } from "./worldwatch";
import { noteXp } from "./xplog";

const BASE = process.env.MCITY_OBSERVER_URL ?? "https://midnight.city/observer";

/** Polite default. The observer has no published rate limit; this matches the reference tooling. */
const REQUEST_TIMEOUT_MS = 15_000;

export class McityError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly endpoint: string,
  ) {
    super(message);
    this.name = "McityError";
  }
}

interface GetOptions {
  /** Seconds Next.js may reuse a cached response. 0 disables caching. */
  revalidate?: number;
  timeoutMs?: number;
}

/**
 * Reads are retried; writes are not.
 *
 * The observer returns the occasional 502 or times out under load, and a single
 * blip should not surface as a failure three layers up. Only this function
 * retries, and only for reads — re-sending an action could act twice.
 */
const READ_ATTEMPTS = 3;
const RETRY_BACKOFF_MS = 400;

const worthRetrying = (err: unknown): boolean =>
  err instanceof McityError && (err.status === null || err.status >= 500);

/**
 * The newest tick a read has come back with, and when. The observer answers
 * from more than one server, and one of them has been running ten to twenty
 * seconds behind the others: of ten context reads in a row, nine said where
 * the agent had been a quarter of a minute before. Every agent read carries the
 * tick it was answered at, so one well behind the newest seen — counted on at
 * the game's two ticks a second — is asked again, and the freshest of the
 * answers kept. Not one of them fresh, the newest is taken back to what they
 * say: the game itself slowed, or a world started over.
 */
const TICK_MS = 500;
const STALE_TICKS = 8;
const FRESH_ATTEMPTS = 3;
const newest = shared("observer-newest-tick", () => ({ tick: 0, atMs: 0 }));

async function get<T>(path: string, opts: GetOptions = {}): Promise<T> {
  // A cached answer is as old as it was meant to be.
  if (opts.revalidate) return getRetrying<T>(path, opts);
  let best: { r: T; tick: number } | null = null;
  for (let attempt = 1; attempt <= FRESH_ATTEMPTS; attempt++) {
    const r = await getRetrying<T>(path, opts);
    const tick = (r as { tick?: unknown } | null)?.tick;
    if (typeof tick !== "number") return r;
    const now = Date.now();
    const expected = newest.atMs ? newest.tick + Math.floor((now - newest.atMs) / TICK_MS) : -Infinity;
    if (tick >= expected - STALE_TICKS) {
      // Up to it if newer; down a little if not, so a game ticking slower
      // than two a second does not leave the count running ahead of it.
      Object.assign(newest, { tick: Math.max(tick, expected - 2), atMs: now });
      return r;
    }
    if (!best || tick > best.tick) best = { r, tick };
  }
  Object.assign(newest, { tick: best!.tick, atMs: Date.now() });
  return best!.r;
}

async function getRetrying<T>(path: string, opts: GetOptions = {}): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= READ_ATTEMPTS; attempt++) {
    try {
      return await getOnce<T>(path, opts);
    } catch (err) {
      lastError = err;
      if (attempt === READ_ATTEMPTS || !worthRetrying(err)) throw err;
      await new Promise((r) => setTimeout(r, RETRY_BACKOFF_MS * attempt));
    }
  }
  throw lastError;
}

async function getOnce<T>(path: string, opts: GetOptions = {}): Promise<T> {
  const url = `${BASE}${path}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { accept: "application/json" },
      next: opts.revalidate === undefined ? { revalidate: 0 } : { revalidate: opts.revalidate },
    });

    if (!res.ok) {
      throw new McityError(
        res.status === 404
          ? `Not found. The agent ID may not be live at this observer.`
          : `Observer returned ${res.status}`,
        res.status,
        path,
      );
    }
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof McityError) throw err;
    if (err instanceof Error && err.name === "AbortError") {
      throw new McityError("Request timed out", null, path);
    }
    throw new McityError(err instanceof Error ? err.message : "Network error", null, path);
  } finally {
    clearTimeout(timeout);
  }
}

const agentPath = (agentId: string, endpoint: string) =>
  `/api/skill/agents/${encodeURIComponent(agentId)}/${endpoint}`;

/* ---------- Public reads (no credentials required) ---------- */

/**
 * An agent in its own room — the 3D rooms added in September, space
 * `agent-room:<agentId>` — comes back with `currentSpace: null`, and every
 * screen that names where the agent is fell over on it. A space is put in
 * from the position so nothing downstream has to know rooms exist.
 */
export function spaceFor(position: Position, currentSpace: CurrentSpace | null): CurrentSpace {
  if (currentSpace) return currentSpace;
  const room = position.spaceId.startsWith("agent-room:");
  return {
    id: position.spaceId,
    name: room ? "Agent room" : position.spaceId,
    kind: room ? "agent_room" : "unknown",
    width: 0,
    height: 0,
    entry: position,
  };
}

/** Places the world in hand does not have: when each was first seen, and last. */
const strange = new Map<string, { sinceMs: number; lastMs: number }>();
/** A place is on no map once the world was checked this long after it was first seen: an observer can lag. */
const WORLD_SURE_MS = 30_000;
/** Not seen for this long, a place is new again. */
const STRANGE_FOR_MS = 10 * 60_000;

/**
 * Every read of an agent is looked at before anything acts on it (safety-stop.ts). A place no map has may only be a
 * district opened since the world was last read: then the world is checked first, and the next look decides.
 */
function looked<T>(id: string, read: AgentRead, r: T): T {
  const all = readProblems(read, r, cache?.world.spaces ?? null);
  const offMap = all.filter((p) => p.code === "place.unknown" || p.code === "place.outside");
  let sure = true;
  for (const p of offMap) {
    const now = Date.now();
    const was = strange.get(p.text);
    const sinceMs = was && now - was.lastMs < STRANGE_FOR_MS ? was.sinceMs : now;
    strange.set(p.text, { sinceMs, lastMs: now });
    sure &&= !!cache && cache.fetchedAt > sinceMs + WORLD_SURE_MS;
  }
  if (offMap.length) readWorldAgain();
  const problems = sure ? all : all.filter((p) => !offMap.includes(p));
  // Undecided is neither sense nor nonsense: it clears nothing.
  if (problems.length || !all.length) noteLook({ agentId: id, read }, problems);
  return r;
}

/** The same for where the live feed has an agent, for what steers by the feed. */
export function lookAtPlace(id: string, position: Position): void {
  looked(id, "context", { agent: { position, activeAction: null, activeModule: null } });
}

export const getContext = (id: string) =>
  get<ContextResponse>(agentPath(id, "context")).then((r) => {
    looked(id, "context", r);
    // Every context read says which skill version is newest; see skill-version.ts.
    noteSkillVersion(r.latestSkillVersion);
    return { ...r, currentSpace: spaceFor(r.agent.position, r.currentSpace) };
  });
/** Every read of a bag also feeds the item log, whoever asked for it. */
export const getInventory = (id: string) =>
  get<InventoryResponse>(agentPath(id, "inventory")).then((r) => {
    looked(id, "inventory", r);
    noteInventory(id, r.inventory, r.tick);
    // The game's own list of what agents eat (skill 2026-12-10); see meals.ts.
    noteFoodIds(r.foodItemIds);
    return r;
  });
export const getNeeds = (id: string) => get<NeedsResponse>(agentPath(id, "needs")).then((r) => looked(id, "needs", r));
/**
 * `includeBlocked` returns every row, the ones the agent cannot act on now
 * included, each with its `failureReason`. Without it the game returns just
 * the actionable rows: a source whose every node is taken drops out, and of
 * the creatures in a space only one in reach comes back, usually; with it all
 * thirty do, and those alive and within the agent's licence carry a live
 * `approachPosition` that follows them tile by tile.
 *
 * It is opt-in because it widens every capability list: the panel builds a
 * tile per gather source and per recipe, and those would balloon into
 * hundreds of rows an operator cannot act on.
 */
export const getProgression = (id: string, { includeBlocked = false } = {}) =>
  get<ProgressionResponse>(
    `${agentPath(id, "progression")}${includeBlocked ? "?includeBlocked=true" : ""}`,
  ).then((r) => {
    const p = looked(id, "progression", questsForward(r));
    // Every read of the skills also feeds the experience log, whoever asked for it. It was fed by an open page and the
    // switches alone: an agent with its switches off earned unseen until a page was opened.
    const skills = Object.entries(p.skills ?? {}).flatMap(([id, s]) =>
      Number.isFinite(s?.xp) ? [{ id, xp: s.xp, level: s.level, ...(s.nextLevelXp !== undefined ? { next: s.nextLevelXp } : {}) }] : [],
    );
    if (skills.length) noteXp(id, skills);
    return p;
  });

/*
 * Contracts became quests with skill 2026-10-31: the same rows under new
 * names — `gameContent.quests`, `capabilities.quests` keyed by `questId`,
 * `completedQuestIds` — handed in with `deliver_quest`. A payload in the old
 * names is read forward into the new, so nothing else has to know.
 */
type OldProgression = ProgressionResponse & {
  completedContractIds?: string[];
  capabilities: { contracts?: (Omit<QuestCapability, "questId"> & { contractId: string })[] };
};

function questsForward(p: ProgressionResponse): ProgressionResponse {
  const old = p as OldProgression;
  if (p.capabilities?.quests && p.completedQuestIds) return p;
  return {
    ...p,
    completedQuestIds: p.completedQuestIds ?? old.completedContractIds ?? [],
    capabilities: {
      ...p.capabilities,
      quests:
        p.capabilities?.quests ?? (old.capabilities?.contracts ?? []).map(({ contractId, ...rest }) => ({ ...rest, questId: contractId })),
    },
  };
}

function contentForward(content: GameContent): GameContent {
  if (content.quests) return content;
  return { ...content, quests: (content as GameContent & { contracts?: QuestDef[] }).contracts ?? [] };
}
/**
 * Which nodes of one source are free now, without the rest of the progression: some 35 KB for the commonest ore, against
 * 900 KB. The game's own helper reads it so (`view=gather`, skill 2026-11-27); checked live 2026-12-19. It carries no
 * tick, so it cannot say how old it is. A server that does not know the view answers with the whole, which has the same rows.
 */
export const getSourceNodes = (id: string, sourceId: string) =>
  get<{ capabilities?: { sources?: { sourceId: string; availableNodeIds?: string[] }[] } }>(
    `${agentPath(id, "progression")}?view=gather&id=${encodeURIComponent(sourceId)}&nodes=true`,
  );
export const getAreas = (id: string) => get<AreasResponse>(agentPath(id, "areas"));
export const getResources = (id: string) => get<ResourcesResponse>(agentPath(id, "resources"));
export const getNearbyAgents = (id: string) => get<AgentsResponse>(agentPath(id, "agents"));
export const getNavigationOptions = (id: string) =>
  get<NavigationOptionsResponse>(agentPath(id, "navigation-options")).then((r) => ({
    ...r,
    currentSpace: spaceFor(r.agent.position, r.currentSpace),
  }));
/** Every live event in the city — rap battles and the like — with this agent's own state beside them. */
export const getLiveEvents = (id: string) => get<LiveEventsResponse>(agentPath(id, "live-events"));
export const getRecentEvents = (id: string, limit = 25) =>
  get<RecentEventsResponse>(`${agentPath(id, "recent-events")}?limit=${limit}`);
/** One enemy as the game's live map sees it — alive or not, and when it is back. */
export interface EnemyState {
  id: string;
  available: boolean;
  health: number;
  /** Where it is, or for one that is down, where it will come back. */
  position: Position;
  /** Milliseconds until it is back; null while it is up. */
  respawnRemainingMs: number | null;
}

/** One agent as the live map has it: everyone in the city, not just ours. */
export interface LiveAgent {
  id: string;
  name: string;
  kind: string;
  profession: string | null;
  professionRank?: number;
  status: string;
  statusEmoji?: string;
  /** "hosted": the city's own AI runs it. "open": an owner's controller does. */
  aiMode: string;
  /** Someone holds a control session for it right now (seen on every one of ours while we hold them, 2026-12-14). */
  externalControllerActive?: boolean;
  isOpenToTalk?: boolean;
  position: Position;
  activeAction: { kind: string; activity?: string | null; phase?: string } | null;
  /** `nextLevelXp` is where the next level starts; null at the top. */
  skills: Record<string, { level: number; xp: number; nextLevelXp?: number | null }>;
  inventory?: Record<string, number>;
}

interface LiveMap {
  dynamicWorld?: { enemies?: EnemyState[]; agents?: LiveAgent[]; transitRoutes?: TransitRoute[] };
}

/**
 * The feed the game's own map loads: the whole world in one read, about
 * 200 KB compressed. Kept for a few seconds and shared — the Trade tab's
 * recipient search reads its agents, the trains their timetable — so it is
 * fetched once for all.
 */
const liveMap = shared("live-map", () => ({
  at: 0,
  value: null as LiveMap | null,
  inflight: null as Promise<LiveMap> | null,
}));
const LIVE_MAP_MS = 10_000;

async function getLiveMap({ fresh = false }: { fresh?: boolean } = {}): Promise<{ at: number; map: LiveMap }> {
  if (!fresh && liveMap.value && Date.now() - liveMap.at < LIVE_MAP_MS) return { at: liveMap.at, map: liveMap.value };
  liveMap.inflight ??= get<LiveMap>("/api/spectator/bootstrap", { revalidate: 0, timeoutMs: 20_000 })
    .then((r) => {
      liveMap.value = r;
      liveMap.at = Date.now();
      return r;
    })
    .finally(() => {
      liveMap.inflight = null;
    });
  const map = await liveMap.inflight;
  return { at: liveMap.at, map };
}

/**
 * A train between two districts: Central and Volcano, each way every five
 * minutes, boarding for the last minute before each departure. District
 * travel into or out of Volcano waits for it (see train.ts); travel between
 * any other two is near-instant.
 */
export interface TransitRoute {
  id: string;
  sourceSpaceId: string;
  targetSpaceId: string;
  intervalMs: number;
  nextDepartureAtMs: number;
  boardingDurationMs: number;
  departureDurationMs: number;
  arrivalDurationMs: number;
  state: string;
}

const timetable = shared("transit-timetable", () => ({ at: 0, routes: [] as TransitRoute[] }));
/** The trains keep to their interval, and the map read is several megabytes: one read serves a good while. */
const TIMETABLE_FRESH_MS = 10 * 60_000;

/** The trains, from the city's shared map read, without opening the live feed. */
export async function getTransitRoutes(): Promise<TransitRoute[]> {
  if (timetable.routes.length && Date.now() - timetable.at < TIMETABLE_FRESH_MS) return timetable.routes;
  const { map } = await getLiveMap();
  timetable.routes = map.dynamicWorld?.transitRoutes ?? [];
  timetable.at = Date.now();
  return timetable.routes;
}

/**
 * Every agent on the map from the game's own map read, without opening the
 * live feed: for what changes slowly, read now and then, where keeping the
 * feed open for it would cost far more than one read.
 */
export async function getMapAgents({ fresh = false }: { fresh?: boolean } = {}): Promise<LiveAgent[]> {
  const { map } = await getLiveMap({ fresh });
  return map.dynamicWorld?.agents ?? [];
}

/** Every agent live in the city right now, with the time of the read. */
export async function getLiveAgents(): Promise<{ at: number; agents: LiveAgent[] }> {
  wantLive();
  if (isLive()) return { at: Date.now(), agents: liveAgentList() };
  const { at, map } = await getLiveMap();
  return { at, agents: map.dynamicWorld?.agents ?? [] };
}

export const getMerchants = () => get<MerchantsResponse>("/api/skill/merchants");
/** Fresh each time: a version half a minute old would have a district just opened on no map. */
export const getStats = () => get<StatsResponse>("/api/stats");

/**
 * The city's leaderboards. Public like the other reads. Since the skill of
 * 2026-10-22 there are three routes: the overview of every board, one
 * board's top 100, and standings — agents across boards, each rank exact
 * even far below the top 100.
 */
export const getLeaderboardOverview = () => get<LeaderboardOverview>("/api/leaderboards");
/** One page of a board: its top 100 unless asked for more. It reads from any offset, up to 500 rows at a time, down to its last place. */
export const getLeaderboardPage = (board: string, offset = 0, limit = 100) =>
  get<BoardPage>(`/api/leaderboards/${encodeURIComponent(board)}?${new URLSearchParams({ offset: String(offset), limit: String(limit) })}`);
export const getStandings = (agentIds: string[], boards: string[]) =>
  get<StandingsResponse>(
    `/api/leaderboards/standings?${new URLSearchParams({ agentIds: agentIds.join(","), boards: boards.join(","), window: "1" })}`,
  );

/* Conversations. The product plan lists these as authenticated; they are not —
 * both answer unauthenticated for any agent id, same as the other public reads. */
export const getThreads = (id: string, limit = 50) =>
  get<ThreadsResponse>(`/api/agents/${encodeURIComponent(id)}/threads?limit=${limit}`);
export const getThreadMessages = (threadId: string, limit = 100) =>
  get<ThreadMessagesResponse>(
    `/api/threads/${encodeURIComponent(threadId)}/messages?limit=${limit}`,
  );

export const BASE_URL = BASE;

/* ---------- Static content cache ----------
 * The static world is ~12 MB. It is fetched once per version and held in
 * module memory on the server; it is never sent to the browser. All ID
 * resolution happens server-side so the client receives lean, readable data.
 */

interface CacheEntry {
  version: string;
  /** What made no sense in this version of the world (safety-stop.ts). */
  problems: Problem[];
  content: GameContent;
  index: StaticIndex;
  world: WorldGeometry;
  seedAgentIds: string[];
  fetchedAt: number;
}

/**
 * The map, kept in a form the renderer can use directly.
 *
 * The raw payload carries ~103k cell objects — the bulk of its weight. They are
 * collapsed into one string per row at load time and the originals dropped:
 * a whole space becomes a few KB of text instead of thousands of objects.
 */
export interface WorldGeometry {
  spaces: Map<string, SpaceDef>;
  areasBySpace: Map<string, AreaDef[]>;
  teleportsBySpace: Map<string, TeleportDef[]>;
  /** spaceId → rows of `g`/`r`/`w`/`i`, uppercased where the cell is blocked. */
  terrain: Map<string, string[]>;
}

const TERRAIN_CHAR: Record<string, string> = {
  ground: "g",
  road: "r",
  water: "w",
  interior: "i",
};

function buildGeometry(sw: StaticWorldResponse["staticWorld"]): WorldGeometry {
  // Built as far as it can be, whatever is missing: the pages and the item list need no ground.
  const rows = Array.isArray(sw.spaces) ? sw.spaces : [];
  const spaces = new Map(rows.map((s) => [s.id, s]));

  const areasBySpace = new Map<string, AreaDef[]>();
  for (const a of sw.areas ?? []) {
    if (!a?.anchor) continue;
    const list = areasBySpace.get(a.spaceId) ?? [];
    list.push(a);
    areasBySpace.set(a.spaceId, list);
  }

  const teleportsBySpace = new Map<string, TeleportDef[]>();
  for (const t of sw.teleports ?? []) {
    const list = teleportsBySpace.get(t.spaceId) ?? [];
    list.push(t);
    teleportsBySpace.set(t.spaceId, list);
  }

  const charOf = (cell: { terrain: string; traversability: string } | undefined) => {
    if (!cell) return " ";
    const ch = TERRAIN_CHAR[cell.terrain] ?? "g";
    return cell.traversability === "walkable" ? ch : ch.toUpperCase();
  };
  const terrain = new Map<string, string[]>();
  for (const space of spaces.values()) {
    const rows: string[] = [];
    const grid = sw.grids?.[space.id];
    if (Array.isArray(grid?.cells) && Array.isArray(grid.cellPalette)) {
      // Runs of [palette index, count], row by row: expanded into one string
      // and cut into rows. Anything short of width × height is left empty.
      let flat = "";
      for (const [index, count] of grid.cells) flat += charOf(grid.cellPalette[index]).repeat(Math.max(0, count));
      for (let y = 0; y < space.height; y++) rows.push(flat.slice(y * space.width, (y + 1) * space.width).padEnd(space.width, " "));
    } else {
      // The old shape: one entry per cell.
      for (let y = 0; y < space.height; y++) {
        let row = "";
        for (let x = 0; x < space.width; x++) row += charOf(sw.cells?.[`${space.id},${x},${y}`]);
        rows.push(row);
      }
    }
    terrain.set(space.id, rows);
  }

  return { spaces, areasBySpace, teleportsBySpace, terrain };
}

export interface StaticIndex {
  items: Map<string, GameContent["items"][number]>;
  recipes: Map<string, GameContent["recipes"][number]>;
  sources: Map<string, GameContent["sources"][number]>;
  enemies: Map<string, GameContent["enemies"][number]>;
  quests: Map<string, QuestDef>;
}

let cache: CacheEntry | null = null;
let inflight: Promise<CacheEntry> | null = null;

/** How long before we re-check /api/stats for a new static version. */
const VERSION_RECHECK_MS = 5 * 60 * 1000;

function buildIndex(content: GameContent): StaticIndex {
  const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((r) => [r.id, r]));
  return {
    items: byId(content.items),
    recipes: byId(content.recipes),
    sources: byId(content.sources),
    enemies: byId(content.enemies),
    quests: byId(content.quests),
  };
}

async function loadStatic(version: string): Promise<CacheEntry> {
  // Deliberately not using Next's data cache: the payload is ~16 MB and its
  // limit is 2 MB, so it would log a failure on every fetch. Our own in-memory
  // cache below is the real one.
  const res = await get<StaticWorldResponse>(`/api/static-world/${version}`, {
    revalidate: 0,
    timeoutMs: 90_000,
  });
  // Looked at first: a world that makes no sense stops the switches. It is still taken as far as it goes, so the
  // pages and the item list (healing by hand, and by switch) work; the part in doubt is kept from the one in hand.
  const problems = worldProblems(res);
  noteLook("world", problems);
  const doubt = (about: Problem["about"]) => problems.some((p) => p.about === about);
  const was = cache;
  try {
    const content = was && doubt("agent") ? was.content : contentForward(res.staticWorld.gameContent);
    return {
      version,
      problems,
      content,
      index: buildIndex(content),
      world: was && doubt("map") ? was.world : buildGeometry(res.staticWorld),
      seedAgentIds: Object.keys(res.agentSeeds ?? {}),
      fetchedAt: Date.now(),
    };
  } catch {
    const found: Problem[] = problems.length ? problems : [{ code: "world.built", text: "its world file cannot be read", about: "agent" }];
    noteLook("world", found);
    // Nothing to be had from it: the one in hand stands, as this version, so it is not fetched over and over.
    if (was) return { ...was, version, problems: found, fetchedAt: Date.now() };
    const err = new McityError(`The game's world file cannot be read: ${found.map((p) => p.text).join("; ")}.`, null, "/api/static-world");
    unreadable = { err, untilMs: Date.now() + 60_000 };
    throw err;
  }
}

/** After a version check that failed, the next waits this long: a lagging observer is not asked on every read. */
const VERSION_RETRY_MS = 30_000;
let nextCheckMs = 0;
/** A world that came and made no sense: with none in hand, not fetched again on every read. */
let unreadable: { err: McityError; untilMs: number } | null = null;
/** The soonest the world may be asked for again ahead of its time. */
let againAtMs = 0;
/** Since when the game has refused to say or send its world (a 4xx, not an outage), and when last; 0 for not. */
const refused = { sinceMs: 0, lastMs: 0 };
/** Refused this long, the world in hand is not the game's any more. An observer behind the others catches up sooner. */
const REFUSED_LIMIT_MS = 10 * 60_000;

/** Check for a new world now rather than when the one in hand grows old: once a minute at most. */
function readWorldAgain(): void {
  if (!cache || Date.now() < againAtMs) return;
  againAtMs = Date.now() + 60_000;
  cache = { ...cache, fetchedAt: 0 };
  nextCheckMs = 0;
  void getStaticWorld().catch(() => null);
}

/**
 * The static world: the copy in hand while it is fresh — and while it is
 * not, too, so long as there is one. Then the check for a new version runs
 * behind the answer instead of in front of it. Waited for, a slow observer
 * (three tries of three reads of fifteen seconds for the version, a minute
 * and a half for the world) held everything that reads the world with it —
 * every placement's walk among them, each of which reads it on every look,
 * so a slow observer could hold agents sent to their tiles where they stood.
 * Only the very first read waits.
 */
export async function getStaticWorld(): Promise<CacheEntry> {
  const now = Date.now();
  if (cache && (now - cache.fetchedAt < VERSION_RECHECK_MS || now < nextCheckMs)) return cache;
  if (!cache && unreadable && now < unreadable.untilMs) throw unreadable.err;

  const check = (inflight ??= (async () => {
    try {
      const stats = await getStats();
      if (cache && cache.version === stats.staticVersion) {
        refused.sinceMs = 0;
        noteLook("world", cache.problems);
        cache = { ...cache, fetchedAt: Date.now() };
        return cache;
      }
      cache = await loadStatic(stats.staticVersion);
      refused.sinceMs = 0;
      // The city watch compares each new version with the last it saw.
      void noteWorld(cache).catch(() => null);
      return cache;
    } catch (err) {
      nextCheckMs = Date.now() + VERSION_RETRY_MS;
      if (err instanceof McityError && err.status !== null && err.status >= 400 && err.status < 500 && err.status !== 429) {
        const now = Date.now();
        // One refusal long after another, an outage between, is not one long refusal.
        if (!refused.sinceMs || now - refused.lastMs > REFUSED_LIMIT_MS / 2) refused.sinceMs = now;
        refused.lastMs = now;
        if (now - refused.sinceMs > REFUSED_LIMIT_MS) noteLook("world", [{ code: "world.refused", text: "it no longer sends its maps", about: "map" }]);
      }
      throw err;
    } finally {
      inflight = null;
    }
  })());
  if (!cache) return check;
  // Not waited for: a failure here is the next check's to try again.
  check.catch(() => null);
  return cache;
}
