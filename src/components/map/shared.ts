import type { Cue, CueStart, CueThen, PathRef } from "@/lib/mcity/cues";
import type { LiveFieldAgent, LiveFieldEnemy, LiveFieldNpc } from "@/lib/mcity/live-types";
import type { MapModel } from "@/lib/maps/model";
import { indicesOf, type Lap } from "@/lib/mcity/paths";
import type { Placement, PlacementRun, Slot } from "@/lib/mcity/placements";
import type { Cell } from "@/lib/mcity/routing";
import type { PathView, RunView, StageView } from "@/lib/mcity/stage";

/**
 * What the Map tab's parts share: the shapes the server sends, and the sums
 * done on them in the page — where a patrol is now, how long until it is
 * somewhere else, what time of day a tick falls on.
 */

/** One tick of a space, off the stage's stream. */
export interface StageTick {
  type: "stage";
  /** Null when following an agent that is not on the live map. */
  spaceId: string | null;
  tick: number;
  generatedAt: number;
  /** Ours here, and the agent the tab is for, in full. */
  agents: LiveFieldAgent[];
  /** Everyone else here, as bare positions: x then y, run together. */
  crowd: number[];
  /** How many agents are here, ours and the rest. */
  count: number;
  enemies: LiveFieldEnemy[];
  npcs: LiveFieldNpc[];
  /** Resource nodes, four numbers each: x, y, which of `nodeKinds`, and 0 free, 1 being worked, 2 worked out. */
  nodes: number[];
  nodeKinds: string[];
  /** Where each of ours is walking to, when that is in this space. */
  walks: Record<string, { x: number; y: number }>;
  self: {
    id: string;
    at: {
      spaceId: string;
      x: number;
      y: number;
      idle: boolean;
      destination: { spaceId: string; x: number; y: number } | null;
      /** What it is doing — move_to, chop_wood — or null when idle. */
      activity: string | null;
    } | null;
    held: { by: string; kind: string; placementId: string; solo: boolean; state: string | null; slot: Cell | null; note: string | null } | null;
  } | null;
  stage: StageView;
}

/** A tick, and when it reached the page by the page's own running clock. */
export interface Tick {
  data: StageTick;
  at: number;
}

export interface AgentRow {
  id: string;
  name: string;
  profession: string | null;
  where: { spaceId: string; spaceName: string; district: string | null; x: number; y: number } | null;
}

export interface PlacementsApi {
  placements: Placement[];
  runs: PlacementRun[];
  agents: AgentRow[];
  spaces: { id: string; name: string; kind: string; district: string | null }[];
  live: boolean;
}

/** A placement as it is being worked on: saved, or about to be. */
export interface Draft {
  id?: string;
  name: string;
  spaceId: string;
  slots: Slot[];
  cues: Cue[];
}

/** A path ready to draw and to reckon on. */
export interface StagePath {
  key: string;
  kind: "patrol" | "route";
  /** A patrol's name, or a route's id. */
  id: string;
  name: string;
  lap: Lap;
  color: string;
  waypoints: Cell[] | null;
  /** A drawn route's waits at its points and paces of its legs; null where it has none. */
  waits?: number[] | null;
  paces?: number[] | null;
}

/** Path colours, one per path in turn. Each path is also named, so colour never works alone. */
export const PATH_COLORS = ["#E0679B", "#3AA8E0", "#4CB86E", "#B48AF5", "#E9A23B", "#6FC2B0"];

/** The map's own accent, as the directory draws it: picks, previews and the walk under way. */
export const AMBER = "#F2B134";

/** A small box for a number or a time — the shared `field` style is full width. */
export const smallInput =
  "h-8 rounded border border-rule bg-paper px-2 font-mono text-[14px] placeholder:text-ink-soft/60 focus:border-forest focus:outline-none disabled:opacity-60";

export function pathsFrom(views: PathView[]): StagePath[] {
  return views.map((p, i) => {
    const cells: Cell[] = [];
    for (let k = 0; k + 1 < p.cells.length; k += 2) cells.push({ x: p.cells[k], y: p.cells[k + 1] });
    return {
      key: p.key,
      kind: p.kind,
      id: p.id,
      name: p.name,
      lap: { cells, loop: p.loop, stops: p.stops, ...(p.holds ? { holds: p.holds } : {}) },
      color: PATH_COLORS[i % PATH_COLORS.length],
      waypoints: p.waypoints,
      waits: p.waits ?? null,
      paces: p.paces ?? null,
    };
  });
}

/** The cue's reference to a path. */
export function refOf(p: StagePath): PathRef {
  return p.kind === "patrol" ? { kind: "patrol", name: p.id } : { kind: "route", id: p.id, name: p.name };
}

/** The paths a tile lies on, each with every place on it the tile falls. */
export function pathsAt(paths: StagePath[], c: Cell): { path: StagePath; places: number[] }[] {
  const out: { path: StagePath; places: number[] }[] = [];
  for (const path of paths) {
    const places = indicesOf(path.lap, c);
    if (places.length) out.push({ path, places });
  }
  return out;
}

/** The game's tick at this moment, as near as the stage reckons it, carried on from the last word of it. */
export function presentTick(t: Tick): number {
  const c = t.data.stage.clock;
  return c.nowTick + (performance.now() - t.at) / (c.periodMs || 500);
}

/**
 * How long until a patrol is on one of its tiles, in ms from now. Null while
 * its place is not known, or on an open path it has already passed.
 */
export function waitFor(t: Tick, path: StagePath, place: number): number | null {
  if (path.kind !== "patrol") return null;
  const m = t.data.stage.movers.find((x) => x.name === path.id);
  if (!m || m.index === null) return null;
  const c = t.data.stage.clock;
  const n = path.lap.cells.length;
  // Where it is now: on from where the feed last had it, by the ticks gone since.
  const now = m.index + (presentTick(t) - c.tick);
  let ticks = place - now;
  if (path.lap.loop) ticks = ((ticks % n) + n) % n;
  else if (ticks < 0) return null;
  return ticks * c.periodMs;
}

/** The soonest of a tile's places on a path. */
export function soonest(t: Tick, path: StagePath, places: number[]): number | null {
  let best: number | null = null;
  for (const p of places) {
    const w = waitFor(t, path, p);
    if (w !== null && (best === null || w < best)) best = w;
  }
  return best;
}

/** A wait in words: "41 s", "2 m 05 s". */
export function wait(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} m ${String(s % 60).padStart(2, "0")} s`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")} m`;
}

export const tiles = (n: number): string => (n === 1 ? "1 tile" : `${n.toLocaleString("en-US")} tiles`);

const pad = (n: number) => String(n).padStart(2, "0");

/** This machine's time of day, to the second: "21:30:05". */
export const clockTime = (ms: number): string => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

/** A time of day so many seconds from now, to the whole second. */
export const timeIn = (seconds: number): string => clockTime(Date.now() + seconds * 1000);

/** The next whole minute that is at least a quarter of one away. */
export function nextMinute(): string {
  const d = new Date(Date.now() + 15_000);
  d.setMinutes(d.getMinutes() + 1, 0, 0);
  return clockTime(d.getTime());
}

/** The tile a model index stands for. */
export const cellOf = (i: number, width: number): Cell => ({ x: i % width, y: Math.floor(i / width) });
export const same = (a: Cell | null | undefined, b: Cell | null | undefined): boolean => !!a && !!b && a.x === b.x && a.y === b.y;

/** The smallest named place a tile is in, by name; null when it is in none. */
export function placeName(model: MapModel, c: Cell): string | null {
  let best: MapModel["places"][number] | null = null;
  for (const p of model.places) {
    if (p.zone) continue;
    if (c.x >= p.x && c.x < p.x + p.w && c.y >= p.y && c.y < p.y + p.h && (!best || p.w * p.h < best.w * best.h)) best = p;
  }
  return best?.name ?? null;
}

/** A cue's form, as the editor holds it before it is sent. */
export interface CueDraft {
  start: CueStart;
  laps: number | null;
  tiles: "prefer" | "exact";
  then: CueThen;
  /** Which pass of the joining tile, where the path goes over it more than once. */
  pass: number;
}

export const DEFAULT_CUE: CueDraft = { start: { kind: "hand" }, laps: 1, tiles: "prefer", then: "end", pass: 0 };

export type { Cue, CueStart, CueThen, PathRef, PathView, RunView, StageView };
