import "server-only";

import { getLeaderboardOverview, getLeaderboardPage, getStandings } from "./client";
import { shared } from "./shared";
import type { BoardRow, BoardStanding } from "./types";
import { titleCase } from "@/lib/text";

/**
 * The city's leaderboards, two ways: one agent's place on every board, and
 * any board read from top to bottom for the Directory.
 *
 * Each board measures its own thing — xp, quests, crystals, partners,
 * topics, a like score — so each value is worded by board. A rank comes back
 * even far outside the top 100, which is what makes "where do I actually
 * stand" answerable at all.
 */

/** The boards that are not a single skill. */
const OVERALL_LABEL: Record<string, string> = {
  experience: "Total experience",
  completedQuests: "Quests completed",
  richest: "Richest",
  mostCrystalsSent: "Most crystals sent",
  mostCrystalsReceived: "Most crystals received",
  mostDistinctCrystalSenders: "Most crystal senders",
  mostLiked: "Most liked",
  mostPopular: "Most popular",
  topicExplorer: "Topic explorer",
};

/** What each of those counts, for the heading over its numbers. A skill's board counts xp. */
const UNIT: Record<string, string> = {
  experience: "XP",
  completedQuests: "Quests",
  richest: "Crystal",
  mostCrystalsSent: "Sent",
  mostCrystalsReceived: "Received",
  mostDistinctCrystalSenders: "Senders",
  mostLiked: "Liked",
  mostPopular: "Partners",
  topicExplorer: "Topics",
};

export const boardLabel = (id: string) => OVERALL_LABEL[id] ?? titleCase(id);

/** What a row is worth, in the units that board actually measures. */
function valueOf(board: string, e: { value: number; topSkill?: string; raters?: number }): string {
  const n = (v: number) => v.toLocaleString();
  const plural = (v: number, one: string) => `${n(v)} ${one}${v === 1 ? "" : "s"}`;
  switch (board) {
    case "experience":
      return `${n(e.value)} xp${e.topSkill ? ` · ${titleCase(e.topSkill)}` : ""}`;
    case "completedQuests":
      return plural(e.value, "quest");
    case "richest":
    case "mostCrystalsSent":
    case "mostCrystalsReceived":
      return `${n(e.value)} crystal`;
    case "mostDistinctCrystalSenders":
      return plural(e.value, "sender");
    case "mostLiked":
      return `${(e.value * 100).toFixed(1)}%${e.raters !== undefined ? ` · ${plural(e.raters, "rater")}` : ""}`;
    case "mostPopular":
      return plural(e.value, "partner");
    case "topicExplorer":
      return plural(e.value, "topic");
    default:
      return `${n(e.value)} xp`;
  }
}

/** Why an agent has no rank on a board yet, in words. */
function unrankedWhy(s: BoardStanding): string | null {
  if (s.rank !== null || !s.unranked) return null;
  if (s.unranked.reason === "needs_raters") {
    return `needs raters${s.unranked.raters !== undefined && s.unranked.needed !== undefined ? ` (${s.unranked.raters} of ${s.unranked.needed})` : ""}`;
  }
  return s.unranked.reason === "no_activity" ? "nothing yet" : s.unranked.reason.replace(/_/g, " ");
}

export interface Standing {
  board: string;
  label: string;
  /** Null when the agent is not ranked on that board at all. */
  rank: number | null;
  value: string | null;
  /** A single-skill board, rather than one of the overall ones. */
  skill: boolean;
}

export interface RankingsView {
  generatedAtMs: number;
  /** Every board, for a picker. */
  boards: { id: string; label: string; skill: boolean }[];
  /** This agent's place on every board, best rank first. */
  standings: Standing[];
}

export type BoardGroup = "overall" | "economy" | "social" | "skill";

const GROUP: Record<string, BoardGroup> = { progression: "overall", economy: "economy", social: "social", skill: "skill" };

/** One board, for the list of them. */
export interface BoardSummary {
  id: string;
  label: string;
  group: BoardGroup;
  /** How many are on it. */
  total: number;
  leader: { agentId: string; name: string } | null;
}

/** One place on a board. `value` is in the board's own unit; `note` is what else it says. */
export interface BoardEntry {
  rank: number;
  agentId: string;
  name: string;
  value: number;
  note: string | null;
}

/** A board from top to bottom. */
export interface WholeBoard {
  id: string;
  label: string;
  /** What its numbers count, for the heading over them. */
  unit: string;
  /** Its value is a share, 0 to 1, rather than a count. */
  share: boolean;
  total: number;
  generatedAtMs: number;
  rows: BoardEntry[];
}

export interface BoardsView {
  generatedAtMs: number;
  /** Everyone in the city, on the map or not. */
  population: number;
  boards: BoardSummary[];
  /** The board asked for, whole; null when none was. */
  board: WholeBoard | null;
}

/** The city makes a new snapshot every few seconds; a page this fresh is plenty. */
const TTL_MS = 30_000;
/** A whole board is several reads of the city, so it is held a little longer. */
const WHOLE_TTL_MS = 60_000;
/** The most the city hands over in one read. */
const PAGE_ROWS = 500;

const cache = shared("leaderboards-cache-2", () => new Map<string, { at: number; data: unknown }>());
const reading = shared("leaderboards-reading", () => new Map<string, Promise<unknown>>());

/** Held for a while, and read once however many ask while it is being read. */
async function cached<T>(key: string, read: () => Promise<T>, ttlMs = TTL_MS): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data as T;
  const under = reading.get(key);
  if (under) return under as Promise<T>;
  const fresh = read()
    .then((data) => {
      cache.set(key, { at: Date.now(), data });
      return data;
    })
    .finally(() => reading.delete(key));
  reading.set(key, fresh);
  return fresh;
}

export async function buildRankings(agentId: string): Promise<RankingsView> {
  const overview = await cached("overview", getLeaderboardOverview);
  const ids = overview.boards.map((b) => b.id);
  const isSkill = (id: string) => overview.boards.find((b) => b.id === id)?.group === "skill" || !(id in OVERALL_LABEL);

  const standing = await cached(`standings|${agentId}`, () => getStandings([agentId], ids));
  const mine = standing.agents.find((a) => a.agentId === agentId);
  const onBoard = mine?.status === "known" ? (mine.boards ?? {}) : {};

  const standings: Standing[] = ids.map((board) => {
    const s = onBoard[board];
    return {
      board,
      label: boardLabel(board),
      rank: s?.rank ?? null,
      value: s ? (s.rank !== null ? valueOf(board, s) : unrankedWhy(s)) : null,
      skill: isSkill(board),
    };
  });
  // Best first; the unranked sink to the bottom rather than disappearing.
  standings.sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.label.localeCompare(b.label));

  return {
    generatedAtMs: standing.generatedAtMs ?? overview.generatedAtMs ?? Date.now(),
    boards: ids.map((b) => ({ id: b, label: boardLabel(b), skill: isSkill(b) })),
    standings,
  };
}

/** What else a board's row says, beyond its number. */
function noteOf(board: string, e: BoardRow): string | null {
  if (board === "experience" && e.topSkill) return titleCase(e.topSkill);
  if (board === "mostLiked" && e.raters !== undefined) return `${e.raters.toLocaleString()} rater${e.raters === 1 ? "" : "s"}`;
  return null;
}

/**
 * A board from top to bottom, a page of the city's at a time. The city makes
 * a new snapshot every few seconds, so a row can move across a page's edge
 * between two reads and turn up twice: each agent is kept once.
 */
async function readWholeBoard(id: string): Promise<{ generatedAtMs: number; rows: BoardRow[] }> {
  const first = await getLeaderboardPage(id, 0, PAGE_ROWS);
  const rows = [...first.rows];
  while (rows.length < first.total) {
    const next = await getLeaderboardPage(id, rows.length, PAGE_ROWS);
    if (!next.rows.length) break;
    rows.push(...next.rows);
  }
  const seen = new Set<string>();
  return {
    generatedAtMs: first.generatedAtMs,
    rows: rows.filter((r) => !seen.has(r.agentId) && seen.add(r.agentId)),
  };
}

/** Every board's name and leader, and the one asked for from top to bottom. */
export async function buildBoards(boardId?: string | null): Promise<BoardsView> {
  const overview = await cached("overview", getLeaderboardOverview);
  const boards: BoardSummary[] = overview.boards.map((b) => ({
    id: b.id,
    label: boardLabel(b.id),
    group: GROUP[b.group] ?? "overall",
    total: b.total,
    leader: b.leader ? { agentId: b.leader.agentId, name: b.leader.name } : null,
  }));
  // A board that is no longer there, from an old link, opens the first.
  const id = boardId ? (boards.find((b) => b.id === boardId)?.id ?? boards[0]?.id ?? null) : null;
  const whole = id ? await cached(`whole|${id}`, () => readWholeBoard(id), WHOLE_TTL_MS) : null;

  return {
    generatedAtMs: overview.generatedAtMs ?? Date.now(),
    population: overview.population,
    boards,
    board:
      id && whole
        ? {
            id,
            label: boardLabel(id),
            unit: UNIT[id] ?? "XP",
            share: id === "mostLiked",
            total: whole.rows.length,
            generatedAtMs: whole.generatedAtMs,
            rows: whole.rows.map((r) => ({ rank: r.rank, agentId: r.agentId, name: r.name, value: r.value, note: noteOf(id, r) })),
          }
        : null,
  };
}
