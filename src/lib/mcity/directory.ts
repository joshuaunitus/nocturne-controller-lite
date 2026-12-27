import "server-only";

import { resolveAgentName } from "./agent-names";
import { getLiveAgents, getStaticWorld, type LiveAgent } from "./client";
import { controllableAgentIds } from "./control";
import { districtOf } from "./places";
import { titleCase } from "@/lib/text";

/**
 * Every agent in the city, for the directory.
 *
 * The live map already carries the whole population — name, profession, where
 * they are, what they are doing, who runs them, their skills and their purse —
 * so this is that list, named and tagged: which are the city's seed agents,
 * which are its known figures, which are yours. Seed agents and yours that are
 * not live right now are listed too, marked asleep, so neither filter ever
 * comes up short.
 */

export type RunBy = "you" | "owner" | "city";

/** Who runs an agent on the live map: you, if this server holds its key; else the city's own AI (`aiMode: "hosted"`) or its owner's controller. */
const runByOnMap = (a: LiveAgent, mine: ReadonlySet<string>): RunBy => (mine.has(a.id) ? "you" : a.aiMode === "hosted" ? "city" : "owner");

/**
 * Who runs one agent, for the name on its page. Ours needs no reading of the
 * map; anyone else's is on it while its page can be read at all. Null when
 * the map does not have it, rather than a guess.
 */
export async function runByOf(agentId: string): Promise<RunBy | null> {
  const mine = new Set(await controllableAgentIds().catch(() => [] as string[]));
  if (mine.has(agentId)) return "you";
  const live = await getLiveAgents().catch(() => null);
  const a = live?.agents.find((x) => x.id === agentId);
  return a ? runByOnMap(a, mine) : null;
}

export interface DirectoryAgent {
  id: string;
  name: string;
  profession: string | null;
  rank: number | null;
  /** On the live map right now. A dormant agent is not. */
  live: boolean;
  status: string | null;
  /** What it is doing, in words, when it is doing something. */
  activity: string | null;
  /** Where it is, and the district around it — for its line badge. */
  space: { id: string; name: string; district: string | null } | null;
  /** You control it; another owner's controller does; the city's own AI does. */
  runBy: RunBy | null;
  seed: boolean;
  /** One of the city's named figures (`kol-…`). */
  figure: boolean;
  mine: boolean;
  totalLevel: number | null;
  topSkill: { id: string; level: number } | null;
  crystal: number | null;
  openToTalk: boolean | null;
}

export async function buildAgentDirectory(): Promise<{ at: number; agents: DirectoryAgent[] }> {
  const [{ at, agents: live }, { world, seedAgentIds }, mineIds] = await Promise.all([
    getLiveAgents(),
    getStaticWorld(),
    controllableAgentIds().catch(() => [] as string[]),
  ]);
  const seeds = new Set(seedAgentIds);
  const mine = new Set(mineIds);

  // Every agent's own room is a space of its own (agent-room:<id>); for
  // "where", they are all one place.
  const spaceOf = (spaceId: string) => {
    if (spaceId.startsWith("agent-room:")) return { id: "agent-room", name: "Agent rooms", district: null };
    const district = districtOf(world, spaceId);
    return {
      id: spaceId,
      name: world.spaces.get(spaceId)?.name ?? titleCase(spaceId),
      district: district ? (world.spaces.get(district)?.name ?? titleCase(district)) : null,
    };
  };

  const fromLive = (a: LiveAgent): DirectoryAgent => {
    const skills = Object.entries(a.skills ?? {});
    const top = skills.reduce<{ id: string; level: number } | null>(
      (best, [id, s]) => (!best || s.level > best.level ? { id, level: s.level } : best),
      null,
    );
    const act = a.activeAction;
    return {
      id: a.id,
      name: a.name || a.id,
      profession: a.profession ?? null,
      rank: a.professionRank ?? null,
      live: true,
      status: a.status ?? null,
      activity: act ? titleCase(act.activity || act.kind) : null,
      space: a.position ? spaceOf(a.position.spaceId) : null,
      runBy: runByOnMap(a, mine),
      seed: seeds.has(a.id),
      figure: a.id.startsWith("kol-"),
      mine: mine.has(a.id),
      // Trained skills only: a skill never used reads level 1 at 0 XP, and is no level earned.
      totalLevel: skills.length ? skills.reduce((n, [, s]) => n + (s.xp > 0 ? s.level : 0), 0) : null,
      topSkill: top,
      crystal: a.inventory?.crystal ?? null,
      openToTalk: a.isOpenToTalk ?? null,
    };
  };

  const listed = live.map(fromLive);
  const have = new Set(listed.map((a) => a.id));

  // Seed agents and yours that are not on the map right now: still listed,
  // with what is known of them, so those filters are never short.
  const missing = [...new Set([...seedAgentIds, ...mineIds])].filter((id) => !have.has(id));
  const asleep = await Promise.all(
    missing.map(async (id): Promise<DirectoryAgent> => {
      const known = await resolveAgentName(id).catch(() => ({ name: id, profession: null }));
      return {
        id,
        name: known.name === id ? id.replace(/^user-agent-/, "") : known.name,
        profession: known.profession,
        rank: null,
        live: false,
        status: null,
        activity: null,
        space: null,
        runBy: mine.has(id) ? "you" : null,
        seed: seeds.has(id),
        figure: id.startsWith("kol-"),
        mine: mine.has(id),
        totalLevel: null,
        topSkill: null,
        crystal: null,
        openToTalk: null,
      };
    }),
  );

  return { at, agents: [...listed, ...asleep] };
}

/** What a typed name is compared on: lower case, accents off, ends trimmed. */
const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
const byText = new Intl.Collator(undefined, { sensitivity: "base", numeric: true }).compare;

/**
 * How well an agent fits what was typed, best first: the whole name (or the
 * whole id), the name's start, the start of a word in it, anywhere in it, and
 * last a piece of the id, for a pasted one. Null when it does not fit.
 */
function fit(a: DirectoryAgent, q: string): number | null {
  const name = fold(a.name);
  if (name === q || a.id.toLowerCase() === q) return 0;
  if (name.startsWith(q)) return 1;
  if (name.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(q))) return 2;
  if (name.includes(q)) return 3;
  if (q.length >= 5 && a.id.toLowerCase().includes(q)) return 4;
  return null;
}

/**
 * Agents for a name typed into a picker, best fit first, yours first at each
 * step. With nothing typed, yours alone: what a picker offers before a name.
 *
 * Names are not unique: on 2026-11-25, 282 of them were shared among the
 * 5,789 agents on the map, seven Daves among them. So a match comes whole,
 * with everything that tells namesakes apart. `total` is how many fit in all;
 * `population`, how many are on the map.
 */
export async function findAgents(
  query: string,
  { limit = 12, not = null }: { limit?: number; not?: string | null } = {},
): Promise<{ at: number; total: number; population: number; agents: DirectoryAgent[] }> {
  const { at, agents } = await buildAgentDirectory();
  const population = agents.filter((a) => a.live).length;
  const pool = not ? agents.filter((a) => a.id !== not) : agents;
  const q = fold(query);
  if (!q) {
    const mine = pool.filter((a) => a.mine).sort((x, y) => byText(x.name, y.name));
    return { at, total: mine.length, population, agents: mine.slice(0, limit) };
  }
  // One that can take crystal now — on the map, or ours to wake — before one that cannot.
  const reachable = (a: DirectoryAgent) => a.live || a.mine;
  const hits: { a: DirectoryAgent; step: number }[] = [];
  for (const a of pool) {
    const step = fit(a, q);
    if (step !== null) hits.push({ a, step });
  }
  hits.sort(
    (x, y) =>
      x.step - y.step ||
      Number(reachable(y.a)) - Number(reachable(x.a)) ||
      Number(y.a.mine) - Number(x.a.mine) ||
      x.a.name.length - y.a.name.length ||
      byText(x.a.name, y.a.name) ||
      (y.a.totalLevel ?? 0) - (x.a.totalLevel ?? 0),
  );
  return { at, total: hits.length, population, agents: hits.slice(0, limit).map((h) => h.a) };
}
