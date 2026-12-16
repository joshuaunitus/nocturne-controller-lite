// Reading the live game: the same public reads Lite makes, with no key and no
// action. Every answer is kept as it came, so a run can be saved and served
// again later (replay.mjs).
import { createHash } from "node:crypto";

const SITE = "https://midnight.city";
/** The game, or a saved one served again (replay.mjs). */
export const GAME = (process.env.GAME_WATCH_GAME ?? SITE).replace(/\/$/, "");
const TRIES = 3;

/** The game gave no usable answer: down, busy, or no network here. Not a change. */
export class Unreachable extends Error {}

export const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

export function createReader(game = GAME) {
  /** path -> { status, type, body } (pictures as base64), everything read. */
  const kept = new Map();

  async function read(path) {
    let last;
    for (let i = 1; i <= TRIES; i++) {
      try {
        const res = await fetch(game + path, { headers: { "user-agent": "game-watch", accept: "*/*" }, signal: AbortSignal.timeout(60_000) });
        const type = res.headers.get("content-type") ?? "";
        const picture = type.startsWith("image/");
        const body = picture ? Buffer.from(await res.arrayBuffer()).toString("base64") : await res.text();
        if (res.status < 500 && res.status !== 429) {
          const r = { status: res.status, type, body };
          kept.set(path, r);
          return r;
        }
        last = `HTTP ${res.status}`;
      } catch (err) {
        last = err?.cause?.code ?? err?.name ?? String(err);
      }
      if (i < TRIES) await new Promise((r) => setTimeout(r, 4000 * i));
    }
    throw new Unreachable(`${path}: ${last}`);
  }

  /** A JSON read: { status, json }, json undefined when the answer is not JSON (the site answers a page for a path it lacks). */
  async function json(path) {
    const r = await read(path);
    try {
      return { status: r.status, json: r.status === 200 ? JSON.parse(r.body) : undefined };
    } catch {
      return { status: r.status, json: undefined };
    }
  }

  return { kept, read, json };
}

const READS = ["context", "inventory", "needs", "progression", "areas", "navigation-options", "agents", "live-events", "recent-events", "resources", "social"];

/**
 * A few agents to read: doing different things, some of them players' own AI.
 * The same ones for the same map. `more` adds that many from across the city,
 * to see fields only some agents have.
 */
export function sampleAgents(agents, more = 0) {
  const players = agents.filter((a) => typeof a?.id === "string" && a.id.startsWith("user-agent-"));
  const first = (test) => players.find((a) => test(a))?.id;
  return [
    ...new Set(
      [
        first((a) => a.aiMode === "open" && a.status === "busy"),
        first((a) => a.aiMode === "open" && a.status === "idle"),
        first((a) => a.aiMode === "hosted" && a.status === "busy"),
        first((a) => a.status === "sleeping"),
        // Whatever the words for these become: someone to read, still.
        players[0]?.id,
        agents[0]?.id,
        ...Array.from({ length: more }, (_, i) => players[Math.floor((i * players.length) / more)]?.id),
      ].filter(Boolean),
    ),
  ];
}

/** Everything Lite reads, once. Answers { shared, agents, files, skill, notes }. */
export async function readGame(reader, { more = 0 } = {}) {
  const { read, json } = reader;
  const obs = "/observer/api";
  const shared = {};
  const missing = [];
  const take = async (name, path, into) => {
    const r = await json(path);
    if (r.json === undefined) missing.push({ name, status: r.status });
    else into[name] = r.json;
    return r.json;
  };

  const stats = await take("stats", `${obs}/stats`, shared);
  const boot = await take("bootstrap", `${obs}/spectator/bootstrap`, shared);
  const version = stats?.staticVersion ?? boot?.staticVersion;
  if (version) await take("static-world", `${obs}/static-world/${version}`, shared);
  else missing.push({ name: "static-world", status: "no version to ask for" });
  await take("merchants", `${obs}/skill/merchants`, shared);
  await take("looks", "/api/agent-look/appearance", shared);

  const ids = sampleAgents(Array.isArray(boot?.dynamicWorld?.agents) ? boot.dynamicWorld.agents : [], more);

  // The boards; the last place of the first one, past what a plain read gives; and one agent across them all.
  const boards = (await take("leaderboards", `${obs}/leaderboards`, shared))?.boards;
  if (Array.isArray(boards) && boards.length) {
    const b = boards[0];
    await take("leaderboard", `${obs}/leaderboards/${encodeURIComponent(b.id)}?${new URLSearchParams({ offset: String(Math.max(0, (b.total ?? 1) - 1)), limit: "500" })}`, shared);
    if (ids[0]) {
      const ask = new URLSearchParams({ agentIds: ids[0], boards: boards.map((x) => x.id).join(","), window: "1" });
      await take("standings", `${obs}/leaderboards/standings?${ask}`, shared);
    }
  }
  const agents = [];
  for (const id of ids) {
    const reads = {};
    const gone = [];
    for (const name of READS) {
      const r = await json(`${obs}/skill/agents/${encodeURIComponent(id)}/${name}`);
      if (r.json === undefined) gone.push({ name, status: r.status });
      else reads[name] = r.json;
    }
    const t = await json(`${obs}/agents/${encodeURIComponent(id)}/threads?limit=10`);
    if (t.json === undefined) gone.push({ name: "threads", status: t.status });
    else reads.threads = t.json;
    agents.push({ id, reads, gone });
  }
  // One agent can leave between two reads: a read is missing when no agent answers it.
  if (!ids.length && boot) missing.push({ name: "any agent to read", status: "none on the map" });
  for (const name of ids.length ? [...READS, "threads"] : []) {
    if (!agents.some((a) => name in a.reads)) missing.push({ name, status: agents[0]?.gone.find((g) => g.name === name)?.status });
  }

  // The pictures Lite draws agents and items with.
  const category = shared["static-world"]?.staticWorld?.gameContent?.items?.[0]?.category;
  const pictures = ["/characters/base_1.png", ...(category ? [`/assets/ui/items/catalog/${category.replace(/_/g, "-")}-0.webp`] : [])];
  for (const p of pictures) {
    const r = await read(p);
    if (!r.type.startsWith("image/")) missing.push({ name: `picture ${p}`, status: r.status });
  }

  // The rules for agents: their version, and the text itself.
  const latest = agents.map((a) => a.reads.context?.latestSkillVersion).find(Boolean);
  let skill = null;
  if (latest?.version) {
    const url = latest.updateUrl ? new URL(latest.updateUrl, SITE) : null;
    // Only from the game's own site, whatever the answer names.
    const text = url && url.hostname.replace(/^www\./, "") === new URL(SITE).hostname.replace(/^www\./, "") ? await read(url.pathname + url.search) : null;
    skill = { version: latest.version, text: text?.status === 200 ? sha(text.body) : null };
  }

  const page = await read("/docs/release-notes");
  const notes = [...page.body.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((m) => m[1].replace(/<a [\s\S]*?<\/a>/g, "").replace(/<[^>]*>/g, "").replace(/&#8203;|\u200b/g, "").trim()).filter(Boolean);

  return { shared, agents, missing, skill, notes };
}

/**
 * Whether the data still means what Lite takes it to: places on a map of whole
 * tiles, inside their space, with ground to walk on.
 */
export function makesSense({ shared }) {
  const out = [];
  const dyn = shared.bootstrap?.dynamicWorld;
  const world = shared["static-world"]?.staticWorld;
  if (dyn && dyn.tickRateMs !== 500) out.push(`A game tick is ${dyn.tickRateMs} ms, not 500: Lite's timing is written for 500.`);
  if (!Array.isArray(world?.spaces)) return out;
  const spaces = new Map(world.spaces.map((s) => [s.id, s]));

  if (Array.isArray(dyn?.agents) && dyn.agents.length) {
    const at = dyn.agents.map((a) => a?.position).filter((p) => p && !String(p.spaceId).startsWith("agent-room:"));
    const share = (n) => `${n} of ${at.length} agents`;
    const lost = at.filter((p) => !spaces.has(p.spaceId));
    const between = at.filter((p) => !Number.isInteger(p.x) || !Number.isInteger(p.y));
    const outside = at.filter((p) => spaces.has(p.spaceId) && (p.x < 0 || p.y < 0 || p.x >= spaces.get(p.spaceId).width || p.y >= spaces.get(p.spaceId).height));
    if (lost.length > at.length * 0.02) out.push(`${share(lost.length)} are in places the world file does not have (${[...new Set(lost.map((p) => p.spaceId))].slice(0, 4).join(", ")}).`);
    if (between.length > at.length * 0.02) out.push(`${share(between.length)} stand between tiles: Lite walks in whole tiles.`);
    if (outside.length > at.length * 0.02) out.push(`${share(outside.length)} stand outside their map's edges.`);
  }
  const ground = [];
  for (const s of world.spaces) {
    const g = world.grids?.[s.id];
    if (!Array.isArray(g?.cells) || !Array.isArray(g.cellPalette)) {
      ground.push(`${s.name} has none`);
      continue;
    }
    const tiles = g.cells.reduce((n, c) => n + (c?.[1] ?? 0), 0);
    const open = g.cells.reduce((n, c) => n + (g.cellPalette[c?.[0]]?.traversability === "walkable" ? c[1] : 0), 0);
    if (tiles !== s.width * s.height) ground.push(`${s.name} has ${tiles} tiles for ${s.width} by ${s.height}`);
    else if (!open) ground.push(`${s.name} has nowhere to walk`);
  }
  if (ground.length) out.push(`The ground of ${ground.length} of ${world.spaces.length} maps is wrong: ${ground.slice(0, 3).join("; ")}${ground.length > 3 ? "…" : "."}`);
  return out;
}

/** The game's content in brief, to say what came and went. */
export function contentOf({ shared }) {
  const w = shared["static-world"]?.staticWorld;
  if (!w) return null;
  const ids = (rows) => (Array.isArray(rows) ? rows.map((r) => r?.id ?? r).sort() : []);
  const c = w.gameContent ?? {};
  return {
    maps: Object.fromEntries((w.spaces ?? []).map((s) => [s.id, `${s.width} by ${s.height}`])),
    ground: Object.fromEntries(Object.entries(w.grids ?? {}).map(([id, g]) => [id, sha(JSON.stringify(g))])),
    places: ids(w.areas),
    items: ids(c.items),
    recipes: ids(c.recipes),
    sources: ids(c.sources),
    quests: ids(c.quests),
    enemies: ids(c.enemies),
    skills: ids(c.skillIds),
  };
}
