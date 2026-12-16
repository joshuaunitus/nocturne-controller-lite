import "server-only";

import { BASE_URL, McityError } from "./client";
import { asAgent } from "./control";

/**
 * Groups: a public club an agent can found, join and leave — one at a time —
 * and a founder can keep, removing or banning members. Added in the game's
 * October update.
 *
 * Reading them is public and needs nothing: the city's social list names
 * every group with its members, and which one this agent is in. Changing them
 * — and reading a founder's ban list — goes through the agent's own control
 * session, which this server borrows for the moment and hands back if it was
 * not holding the agent already.
 */

export interface GroupMember {
  agentId: string;
  name: string;
  isFounder: boolean;
}

export interface Group {
  groupId: string;
  name: string;
  description: string;
  memberCount: number;
  /** Null when the game sets no limit. */
  maxMembers: number | null;
  full: boolean;
  members: GroupMember[];
}

export interface GroupsRead {
  /** The group this agent is in, or null. */
  mine: Group | null;
  /** Every group in the city, every page of the read. */
  groups: Group[];
  /** Null once the list is whole; set only when it ran past the most pages read at once. */
  nextCursor: string | null;
}

/** The game's own limits on what a founder writes, both shown publicly. */
export const NAME_MAX = 64;
export const DESCRIPTION_MAX = 280;

function asGroup(raw: unknown): Group | null {
  if (!raw || typeof raw !== "object") return null;
  const g = raw as Record<string, unknown>;
  if (typeof g.groupId !== "string") return null;
  const members = Array.isArray(g.members)
    ? (g.members as Record<string, unknown>[])
        .filter((m) => typeof m?.agentId === "string")
        .map((m) => ({
          agentId: m.agentId as string,
          name: typeof m.name === "string" && m.name ? m.name : (m.agentId as string),
          isFounder: m.isFounder === true,
        }))
    : [];
  return {
    groupId: g.groupId,
    name: typeof g.name === "string" ? g.name : g.groupId,
    description: typeof g.description === "string" ? g.description : "",
    memberCount: typeof g.memberCount === "number" ? g.memberCount : members.length,
    maxMembers: typeof g.maxMembers === "number" ? g.maxMembers : null,
    full: g.full === true,
    members,
  };
}

/**
 * The most pages read at once. The social read gives 50 groups a page, sorted
 * by id (skill 2026-11-25), so this is a thousand groups; the city had 95 on
 * 2026-11-25, two pages.
 */
const MAX_PAGES = 20;

/** One page of the city's social read: its groups, the agent's own group as the read names it, and the next page's cursor. */
async function readPage(agentId: string, cursor: string | null): Promise<{ own: Group | null; groups: Group[]; nextCursor: string | null }> {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  const path = `/api/skill/agents/${encodeURIComponent(agentId)}/social${query}`;
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: { accept: "application/json" },
    cache: "no-store",
    // A deadline, as the game client gives every read.
    signal: AbortSignal.timeout(15_000),
  }).catch((err: unknown) => {
    throw new McityError(err instanceof Error && err.name === "TimeoutError" ? "The groups read timed out." : "The groups read could not reach the city.", null, path);
  });
  if (!res.ok) throw new McityError(`The groups read failed (${res.status}).`, res.status, path);
  const body = (await res.json()) as { agentGroup?: unknown; groups?: unknown[]; nextCursor?: unknown };
  return {
    own: asGroup(body.agentGroup),
    groups: (body.groups ?? []).map(asGroup).filter((g): g is Group => !!g),
    nextCursor: typeof body.nextCursor === "string" && body.nextCursor ? body.nextCursor : null,
  };
}

/**
 * Every group in the city and the one this agent is in: the social read page
 * by page until it has no next page, from `cursor` when given. `nextCursor`
 * is null once the list is whole, and only stays set past MAX_PAGES. Public.
 */
export async function readGroups(agentId: string, cursor?: string): Promise<GroupsRead> {
  const groups: Group[] = [];
  const seen = new Set<string>();
  let own: Group | null = null;
  let next: string | null = cursor ?? null;
  let pages = 0;
  do {
    const page = await readPage(agentId, next);
    own ??= page.own;
    // A group founded between two pages can shift the list along: none is listed twice.
    for (const g of page.groups) {
      if (seen.has(g.groupId)) continue;
      seen.add(g.groupId);
      groups.push(g);
    }
    next = page.nextCursor;
    pages++;
  } while (next && pages < MAX_PAGES);
  // The agent's own group as the list has it — the list carries the members —
  // else as the read named it.
  const named: Group | null = own;
  const mine = named ? (groups.find((g) => g.groupId === named.groupId) ?? named) : null;
  return { mine, groups, nextCursor: next };
}

export type GroupChange =
  | { op: "create"; name: string; description: string }
  | { op: "join" | "leave"; groupId: string }
  | { op: "kick" | "ban" | "unban"; groupId: string; memberId: string };

/**
 * Change this agent's group. The game answers with its own word for what
 * happened — created, joined, left, kicked, banned, unbanned, or a repeat
 * like already_member — which is passed back as it is.
 */
export async function changeGroup(agentId: string, change: GroupChange): Promise<unknown> {
  const base = `/api/agents/${encodeURIComponent(agentId)}/groups`;
  switch (change.op) {
    case "create": {
      const name = change.name.trim();
      const description = change.description.trim();
      if (!name) throw new McityError("Give the group a name.", 400, base);
      if (name.length > NAME_MAX) throw new McityError(`Names are at most ${NAME_MAX} characters.`, 400, base);
      if (description.length > DESCRIPTION_MAX) {
        throw new McityError(`Descriptions are at most ${DESCRIPTION_MAX} characters.`, 400, base);
      }
      return asAgent(agentId, "POST", base, { name, description });
    }
    case "join":
      return asAgent(agentId, "PUT", `${base}/${encodeURIComponent(change.groupId)}`);
    case "leave":
      return asAgent(agentId, "DELETE", `${base}/${encodeURIComponent(change.groupId)}`);
    case "kick":
      return asAgent(
        agentId,
        "DELETE",
        `${base}/${encodeURIComponent(change.groupId)}/members/${encodeURIComponent(change.memberId)}`,
      );
    case "ban":
    case "unban":
      return asAgent(
        agentId,
        change.op === "ban" ? "PUT" : "DELETE",
        `${base}/${encodeURIComponent(change.groupId)}/blacklist/${encodeURIComponent(change.memberId)}`,
      );
  }
}

/** This agent's group as its founder sees it, bans included — on the control session. */
export async function readOwnGroup(agentId: string): Promise<unknown> {
  return asAgent(agentId, "GET", `/api/agents/${encodeURIComponent(agentId)}/groups`);
}

/**
 * The bans on this agent's group, from its founder's read. The game's notes
 * describe the read — members and bans, with names — but not its fields, and
 * no group of ours has had a ban to look at yet, so this takes a list of
 * agents under any of the names a ban list goes by.
 */
export async function readBans(agentId: string): Promise<{ agentId: string; name: string }[]> {
  const raw = await readOwnGroup(agentId);
  const lists: unknown[] = [];
  const visit = (v: unknown, depth: number) => {
    if (!v || typeof v !== "object" || depth > 3) return;
    for (const [k, inner] of Object.entries(v as Record<string, unknown>)) {
      if (/^(bans|banned|bannedAgents|blacklist)$/i.test(k) && Array.isArray(inner)) lists.push(...inner);
      else if (inner && typeof inner === "object" && !Array.isArray(inner)) visit(inner, depth + 1);
    }
  };
  visit(raw, 0);
  return lists
    .map((b) => {
      if (typeof b === "string") return { agentId: b, name: b };
      const r = (b ?? {}) as Record<string, unknown>;
      const id = typeof r.agentId === "string" ? r.agentId : typeof r.id === "string" ? r.id : null;
      if (!id) return null;
      const name = typeof r.name === "string" ? r.name : typeof r.agentName === "string" ? r.agentName : id;
      return { agentId: id, name };
    })
    .filter((b): b is { agentId: string; name: string } => !!b);
}
