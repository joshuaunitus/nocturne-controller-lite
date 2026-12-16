import "server-only";

import { readFile } from "node:fs/promises";

import { getStaticWorld } from "./client";
import { lapThrough, type Lap } from "./paths";
import { gridOf, isOpen, type Cell, type Grid } from "./routing";
import { shared } from "./shared";
import { writeAtomic } from "./write-atomic";
import { dataPath } from "./data-dir";

/**
 * Routes drawn on the map: a name, a space, the points clicked in order, and
 * whether the way goes round from the last back to the first. The tiles
 * between two points are the game's own way (paths.ts), as a patrol's are,
 * so a route is a path an agent can be walked along to the tick exactly as a
 * patrol's lap can (stage.ts).
 */

export interface SavedRoute {
  id: string;
  name: string;
  spaceId: string;
  /** The points clicked, in order. */
  waypoints: Cell[];
  /** From the last point back to the first, and round again. */
  loop: boolean;
  updatedAtMs: number;
  /** Ticks it stands at each point before going on — a stall. Missing: none. */
  waits?: number[];
  /** Each leg's pace, ticks a tile (1 the game's own, 2 half as fast) — a lag. Missing: 1. */
  paces?: number[];
}

/** The most points a route takes, and the longest it may be: a conductor works out every distance along it. */
export const ROUTE_POINTS_MAX = 40;
export const ROUTE_TILES_MAX = 1_200;
/** The longest stand at one tile, in ticks, and the slowest pace. */
export const WAIT_MAX = 600;
export const PACE_MAX = 10;

/** Stands for a drawn route's tiles: each point's wait, and each leg's slower pace as a stand on every tile of it. */
export function holdsOfDrawn(lap: Lap, r: Pick<SavedRoute, "waits" | "paces">): number[] | undefined {
  const waits = r.waits ?? [];
  const paces = r.paces ?? [];
  if (!waits.some((w) => w > 0) && !paces.some((p) => p > 1)) return undefined;
  const holds = new Array<number>(lap.cells.length).fill(0);
  for (let leg = 0; leg < lap.stops.length; leg++) {
    const from = lap.stops[leg];
    const to = leg + 1 < lap.stops.length ? lap.stops[leg + 1] : lap.loop ? lap.cells.length : from;
    const extra = Math.max(1, Math.min(PACE_MAX, Math.round(paces[leg] ?? 1))) - 1;
    for (let i = from; i < to; i++) holds[i] += extra;
    holds[from] += Math.max(0, Math.min(WAIT_MAX, Math.round(waits[leg] ?? 0)));
  }
  return holds;
}

const FILE = dataPath("routes.json");
const store = shared("saved-routes", () => ({ cache: null as Record<string, SavedRoute> | null }));

async function readAll(): Promise<Record<string, SavedRoute>> {
  if (store.cache) return store.cache;
  try {
    store.cache = JSON.parse(await readFile(FILE, "utf8")) as Record<string, SavedRoute>;
  } catch {
    store.cache = {};
  }
  return store.cache;
}

async function writeAll(next: Record<string, SavedRoute>): Promise<void> {
  store.cache = next;
  await writeAtomic(FILE, JSON.stringify(next, null, 2));
}

export async function listRoutes(spaceId?: string): Promise<SavedRoute[]> {
  return Object.values(await readAll())
    .filter((r) => !spaceId || r.spaceId === spaceId)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function getRoute(id: string): Promise<SavedRoute | null> {
  return (await readAll())[id] ?? null;
}

/**
 * A route's lap on a ground: the game's way between the points drawn, with
 * their waits and paces as stands. Null when it cannot be walked there.
 */
export function routeLap(grid: Grid, r: Pick<SavedRoute, "waypoints" | "loop" | "waits" | "paces">): Lap | null {
  const lap = lapThrough(grid, r.waypoints, r.loop);
  if (!lap) return null;
  const holds = holdsOfDrawn(lap, r);
  return holds ? { ...lap, holds } : lap;
}

/** Check a route point by point; the first problem found is thrown, in words. */
export async function saveRoute(input: {
  id?: string;
  name?: unknown;
  spaceId?: unknown;
  waypoints?: unknown;
  loop?: unknown;
  waits?: unknown;
  paces?: unknown;
}): Promise<SavedRoute & { tiles: number }> {
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name) throw new Error("Give the route a name.");
  const spaceId = String(input.spaceId ?? "");
  const { world } = await getStaticWorld();
  const rows = world.terrain.get(spaceId);
  if (!rows?.length) throw new Error("That space has no map to draw a route on.");
  const grid = gridOf(rows);
  const raw = Array.isArray(input.waypoints) ? input.waypoints : [];
  const waypoints: Cell[] = [];
  for (const w of raw as { x?: unknown; y?: unknown }[]) {
    const x = Number(w?.x);
    const y = Number(w?.y);
    if (!Number.isInteger(x) || !Number.isInteger(y)) throw new Error("A point of the route is not a tile.");
    if (!isOpen(grid, x, y)) throw new Error(`${x},${y} cannot be walked on.`);
    const last = waypoints[waypoints.length - 1];
    if (last && last.x === x && last.y === y) continue;
    waypoints.push({ x, y });
  }
  if (waypoints.length < 2) throw new Error("A route needs two points at least.");
  if (waypoints.length > ROUTE_POINTS_MAX) throw new Error(`A route takes ${ROUTE_POINTS_MAX} points at most.`);
  const loop = input.loop === true;
  const lap = lapThrough(grid, waypoints, loop);
  if (!lap) throw new Error("There is no way on foot between two of its points.");
  if (lap.cells.length > ROUTE_TILES_MAX) throw new Error(`That route is ${lap.cells.length} tiles; ${ROUTE_TILES_MAX} is the most.`);
  // Its timing, as drawn: a wait at each point, a pace for each leg — a whole number of ticks each.
  const ticksList = (raw: unknown, min: number, max: number, what: string): number[] | undefined => {
    if (raw === undefined || raw === null) return undefined;
    if (!Array.isArray(raw)) throw new Error(`The route's ${what} must be a list.`);
    const out = raw.map((v) => Number(v));
    if (out.some((v) => !Number.isInteger(v) || v < min || v > max)) throw new Error(`Each ${what.replace(/s$/, "")} is a whole number from ${min} to ${max}.`);
    return out.slice(0, waypoints.length);
  };
  const waits = ticksList(input.waits, 0, WAIT_MAX, "waits");
  const paces = ticksList(input.paces, 1, PACE_MAX, "paces");
  const all = await readAll();
  const id =
    typeof input.id === "string" && all[input.id]
      ? input.id
      : `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "route"}-${Date.now().toString(36)}`;
  const route: SavedRoute = {
    id,
    name,
    spaceId,
    waypoints,
    loop,
    updatedAtMs: Date.now(),
    ...(waits?.some((w) => w > 0) ? { waits } : {}),
    ...(paces?.some((p) => p > 1) ? { paces } : {}),
  };
  await writeAll({ ...all, [id]: route });
  return { ...route, tiles: lap.cells.length };
}

export async function deleteRoute(id: string): Promise<void> {
  const all = { ...(await readAll()) };
  delete all[id];
  await writeAll(all);
}
