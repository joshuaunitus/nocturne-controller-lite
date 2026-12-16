/**
 * Cues: what an agent of a placement does from its tile, and what sets it off.
 *
 * A placement puts agents on exact tiles and holds them there. A cue takes one
 * of them from its tile along a path, beginning on a chosen tick and keeping
 * to a tile a tick from then on. The path is one of:
 *
 * - a patrol's lap — the tiles one of the game's patrolling NPCs walks;
 * - a route drawn on the map (saved-routes.ts);
 * - a one-off way from the agent's tile through a few points, walked once.
 *
 * What chooses the tick is the cue's start: a patrol passing the agent's tile,
 * so that it falls in a set number of tiles behind (following); a time of day,
 * by this machine's clock; or a press. Cues set off by one press start on one
 * tick, once every agent of them stands on its mark — which is what makes them
 * a formation and not just several walks.
 *
 * Plain data, shared by the server and the page.
 */

export interface CueCell {
  x: number;
  y: number;
}

export type PathRef =
  /** A patrolling NPC's lap, by the NPC's name on the live feed. */
  | { kind: "patrol"; name: string }
  /** A route drawn on the map, by its id; its name kept for saying what the cue does. */
  | { kind: "route"; id: string; name: string }
  /** A one-off way from the agent's tile through these points, walked once. */
  | { kind: "way"; waypoints: CueCell[] };

export type CueStart =
  /** When the patrol whose lap it walks passes its tile: its first step lands `gap` tiles behind it. */
  | { kind: "pass"; gap: number }
  /** At a time of day by this machine's clock, "HH:MM:SS" — the next time it comes round. */
  | { kind: "time"; at: string }
  /** When pressed: cues pressed together start on one tick, once all are on their marks. */
  | { kind: "hand" };

/**
 * What it does once the walk is over:
 * - "mark": back to its tile in the placement, and held there;
 * - "end": held where the walk ended;
 * - "free": given back — its switches as they were, so its work picks up again.
 */
export type CueThen = "mark" | "end" | "free";

export interface Cue {
  id: string;
  agentId: string;
  path: PathRef;
  /** Which pass of its tile it joins at, where the path goes over that tile more than once; 0 the first. */
  pass: number;
  start: CueStart;
  /** Laps of a loop it walks; null to walk until stopped. A path that does not loop is walked once. */
  laps: number | null;
  /**
   * Where the game could take either of two ways as short: "prefer" keeps
   * time and lets a corner be rounded on the other side of the street;
   * "exact" keeps to the path's own tiles and can lose a tick doing it.
   */
  tiles: "prefer" | "exact";
  then: CueThen;
}

export const GAP_MAX = 30;
export const LAPS_MAX = 20;
export const WAY_POINTS_MAX = 40;

const TIME = /^([01]\d|2[0-3]):([0-5]\d):([0-5]\d)$/;

/** A time of day as "HH:MM:SS", from what was typed: "9:5" is 09:05:00. Null when it is not a time. */
export function cleanTime(raw: string): string | null {
  const parts = raw.trim().split(":");
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d{1,2}$/.test(p))) return null;
  const [h, m, s = "0"] = parts;
  const out = [h, m, s].map((p) => p.padStart(2, "0")).join(":");
  return TIME.test(out) ? out : null;
}

/** When a time of day next comes round after `now`, by the clock `now` is read from. */
export function nextAt(at: string, now: number): number | null {
  const m = TIME.exec(at);
  if (!m) return null;
  const d = new Date(now);
  d.setHours(Number(m[1]), Number(m[2]), Number(m[3]), 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

const whole = (v: unknown, min: number, max: number): number | null =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : null;

/** A cue's path as the page sent it, checked; null when it is not one. Older cues named a patrol as `mover`. */
function cleanPath(raw: Record<string, unknown>): PathRef | null {
  const p = (raw.path ?? (typeof raw.mover === "string" ? { kind: "patrol", name: raw.mover } : null)) as Record<string, unknown> | null;
  if (!p || typeof p !== "object") return null;
  if (p.kind === "patrol") {
    const name = String(p.name ?? "").trim().slice(0, 80);
    return name ? { kind: "patrol", name } : null;
  }
  if (p.kind === "route") {
    const id = String(p.id ?? "");
    if (!/^[a-z0-9-]{3,90}$/.test(id)) return null;
    return { kind: "route", id, name: String(p.name ?? "").trim().slice(0, 60) || "a route" };
  }
  if (p.kind === "way") {
    const pts = (Array.isArray(p.waypoints) ? p.waypoints : []) as { x?: unknown; y?: unknown }[];
    const waypoints = pts
      .map((w) => ({ x: Number(w?.x), y: Number(w?.y) }))
      .filter((w) => Number.isInteger(w.x) && Number.isInteger(w.y) && w.x >= 0 && w.y >= 0);
    if (waypoints.length < 2 || waypoints.length !== pts.length || waypoints.length > WAY_POINTS_MAX) return null;
    return { kind: "way", waypoints };
  }
  return null;
}

/**
 * Cues as sent by the page, checked: each for an agent that has a tile in the
 * placement, one cue an agent. The first thing wrong is thrown, in words.
 */
export function cleanCues(input: unknown, agentIds: string[]): Cue[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error("Cues must be a list.");
  const out: Cue[] = [];
  for (const raw of input as Record<string, unknown>[]) {
    if (!raw || typeof raw !== "object") throw new Error("A cue is missing.");
    const agentId = String(raw.agentId ?? "");
    if (!agentIds.includes(agentId)) throw new Error("A cue is for an agent with no tile in this placement.");
    if (out.some((c) => c.agentId === agentId)) throw new Error("An agent can have one cue in a placement.");
    const path = cleanPath(raw);
    if (!path) throw new Error("A cue needs a path to walk.");
    const s = (raw.start ?? {}) as Record<string, unknown>;
    let start: CueStart;
    if (s.kind === "pass") {
      if (path.kind !== "patrol") throw new Error("Only a patrol's path can be joined as it passes.");
      start = { kind: "pass", gap: whole(s.gap, 0, GAP_MAX) ?? 1 };
    } else if (s.kind === "time") {
      const at = cleanTime(String(s.at ?? ""));
      if (!at) throw new Error("A cue's time is a time of day, as 21:30:00.");
      start = { kind: "time", at };
    } else if (s.kind === "hand") start = { kind: "hand" };
    else throw new Error("A cue needs something to set it off.");
    out.push({
      id: typeof raw.id === "string" && /^[a-z0-9-]{4,40}$/.test(raw.id) ? raw.id : `cue-${Date.now().toString(36)}-${out.length}`,
      agentId,
      path,
      pass: whole(raw.pass, 0, 8) ?? 0,
      start,
      laps: path.kind === "way" ? 1 : raw.laps === null ? null : (whole(raw.laps, 1, LAPS_MAX) ?? 1),
      tiles: raw.tiles === "exact" ? "exact" : "prefer",
      then: raw.then === "end" || raw.then === "free" ? raw.then : "mark",
    });
  }
  return out;
}

/** What a path is called: the patrol's name, the route's, or where a way goes. */
export function pathName(p: PathRef): string {
  if (p.kind === "patrol") return p.name;
  if (p.kind === "route") return p.name;
  const end = p.waypoints[p.waypoints.length - 1];
  return `the way to ${end.x},${end.y}`;
}

/** A path's key, the same for two cues on one path: "patrol:guinea-pig", "route:<id>". */
export function pathKey(p: PathRef): string {
  if (p.kind === "patrol") return `patrol:${p.name}`;
  if (p.kind === "route") return `route:${p.id}`;
  return `way:${p.waypoints.map((w) => `${w.x},${w.y}`).join(";")}`;
}

/** A cue in a line: "Follows guinea-pig, a tile behind, for a lap". */
export function cueLine(c: Cue): string {
  const name = pathName(c.path);
  const far = c.path.kind === "way" ? "" : c.laps === null ? ", until stopped" : c.laps === 1 ? ", for a lap" : `, for ${c.laps} laps`;
  if (c.start.kind === "pass") {
    const gap = c.start.gap === 0 ? "on its tile" : c.start.gap === 1 ? "a tile behind" : `${c.start.gap} tiles behind`;
    return `Follows ${name}, ${gap}${far}`;
  }
  const when = c.start.kind === "time" ? `at ${c.start.at}` : "on a press";
  return c.path.kind === "way" ? `Walks to ${name.replace(/^the way to /, "")} ${when}` : `Walks ${name}${c.path.kind === "patrol" ? "'s path" : ""} ${when}${far}`;
}
