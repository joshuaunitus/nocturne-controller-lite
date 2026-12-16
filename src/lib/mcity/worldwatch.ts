import "server-only";

import { readFile } from "node:fs/promises";

import type { GameContent } from "./types";
import type { WorldGeometry } from "./client";
import { shared } from "./shared";
import { writeAtomic } from "./write-atomic";
import { dataPath } from "./data-dir";

/**
 * The city watch: says when the game opens somewhere new.
 *
 * Two ways in. The world's static content comes in versions, and each new
 * one is compared with the last one seen: a new space (a district, a
 * building), a new area, a new way between spaces, a new enemy or one that
 * now spawns somewhere else. And the live feed says where every enemy is, so
 * one turning up outside the spaces enemies are known to live in is said at
 * once — an event, or a zone switched on before its content says so.
 *
 * The first look at the world only sets what is known; nothing is new until
 * something changes after that. Kept on disk, so a restart does not forget
 * what has been seen, or the alerts.
 */

export type AlertKind = "space" | "area" | "route" | "enemy" | "sighting" | "gone";

export interface WorldAlert {
  id: string;
  atMs: number;
  kind: AlertKind;
  title: string;
  detail: string;
  /** The world version it was found in; null for a live sighting. */
  version: string | null;
}

interface Seen {
  version: string;
  spaces: Record<string, { name: string; kind: string }>;
  areas: Record<string, { name: string; spaceId: string }>;
  routes: Record<string, string>;
  enemies: Record<string, { name: string; spaceId: string; level: number }>;
  /** Spaces enemies have been seen alive in, from the feed. */
  enemySpaces: string[];
}

interface WatchFile {
  seen: Seen | null;
  alerts: WorldAlert[];
  readAtMs: number;
  /** When the watch first took stock of the world. */
  sinceMs: number;
}

const FILE = dataPath("world-watch.json");
const KEEP = 200;

const store = shared("world-watch", () => ({
  file: null as WatchFile | null,
  loading: null as Promise<WatchFile> | null,
  saving: Promise.resolve(),
}));

async function load(): Promise<WatchFile> {
  if (store.file) return store.file;
  store.loading ??= readFile(FILE, "utf8")
    .then((raw) => {
      const f = JSON.parse(raw) as WatchFile;
      // Alerts kept from when each place an enemy spawns had one of its own (102 on 2026-12-04).
      const said = new Set<string>();
      f.alerts = f.alerts.filter((a) => {
        const key = `${a.version}|${a.title}|${a.detail}`;
        if (a.kind !== "enemy" || !said.has(key)) return !!said.add(key);
        return false;
      });
      return f;
    })
    .catch(() => ({ seen: null, alerts: [], readAtMs: 0, sinceMs: 0 }) as WatchFile)
    .then((f) => (store.file ??= f));
  return store.loading;
}

function save(): void {
  store.saving = store.saving
    .then(async () => {
      if (!store.file) return;
      await writeAtomic(FILE, JSON.stringify(store.file));
    })
    .catch(() => {});
}

function alert(f: WatchFile, a: Omit<WorldAlert, "id" | "atMs">): void {
  f.alerts.unshift({ ...a, id: `${Date.now().toString(36)}-${f.alerts.length}-${Math.random().toString(36).slice(2, 6)}`, atMs: Date.now() });
  if (f.alerts.length > KEEP) f.alerts.length = KEEP;
}

/** What one version of the world holds, in the terms the watch compares. */
function summarise(version: string, world: WorldGeometry, content: GameContent, enemySpaces: string[]): Seen {
  const spaces: Seen["spaces"] = {};
  for (const s of world.spaces.values()) spaces[s.id] = { name: s.name, kind: s.kind };
  const areas: Seen["areas"] = {};
  for (const list of world.areasBySpace.values()) for (const a of list) areas[a.id] = { name: a.name, spaceId: a.spaceId };
  const routes: Seen["routes"] = {};
  for (const list of world.teleportsBySpace.values()) for (const t of list) routes[t.id] = `${t.spaceId}→${t.targetSpaceId}`;
  const enemies: Seen["enemies"] = {};
  for (const e of content.enemies) {
    enemies[e.id] = { name: e.name, spaceId: e.position?.spaceId ?? e.areaId, level: e.requiredLevel };
  }
  const known = new Set([...enemySpaces, ...Object.values(enemies).map((e) => e.spaceId)]);
  return { version, spaces, areas, routes, enemies, enemySpaces: [...known] };
}

/**
 * Compare a version of the world with the last one seen, and say what is
 * new. Cheap when the version has not changed, so it can be called freely.
 */
export async function noteWorld(entry: { version: string; world: WorldGeometry; content: GameContent; problems?: unknown[] }): Promise<void> {
  // A world that makes no sense (safety-stop.ts) says nothing about what came or went.
  if (entry.problems?.length) return;
  const f = await load();
  if (f.seen?.version === entry.version) return;
  const was = f.seen;
  const now = summarise(entry.version, entry.world, entry.content, was?.enemySpaces ?? []);
  f.seen = now;
  if (!was) {
    f.sinceMs = Date.now();
    save();
    return;
  }

  const spaceName = (id: string) => now.spaces[id]?.name ?? was.spaces[id]?.name ?? id;
  for (const [id, s] of Object.entries(now.spaces)) {
    if (was.spaces[id]) continue;
    alert(f, {
      kind: "space",
      title: `New ${s.kind === "district" ? "district" : s.kind}: ${s.name}`,
      detail: s.kind === "district" ? `Try district travel to “${id}”.` : `Space id “${id}”.`,
      version: entry.version,
    });
  }
  for (const [id, s] of Object.entries(was.spaces)) {
    if (!now.spaces[id]) alert(f, { kind: "gone", title: `Gone: ${s.name}`, detail: `Space “${id}” is no longer in the world.`, version: entry.version });
  }
  for (const [id, a] of Object.entries(now.areas)) {
    if (was.areas[id]) continue;
    alert(f, { kind: "area", title: `New area: ${a.name}`, detail: `In ${spaceName(a.spaceId)} — area id “${id}”.`, version: entry.version });
  }
  for (const [id, r] of Object.entries(now.routes)) {
    if (was.routes[id]) continue;
    const [from, to] = r.split("→");
    alert(f, { kind: "route", title: `New way in: ${spaceName(from)} → ${spaceName(to)}`, detail: `Teleport “${id}”.`, version: entry.version });
  }
  // Each enemy in the catalogue is one spawn: those of a name, in one space, are said together.
  const said = new Map<string, { title: string; detail: string; spawns: number }>();
  for (const [id, e] of Object.entries(now.enemies)) {
    const before = was.enemies[id];
    if (before?.spaceId === e.spaceId) continue;
    const title = before ? `${e.name} moved: now in ${spaceName(e.spaceId)}` : `New enemy: ${e.name} (level ${e.level})`;
    const detail = before ? `Was in ${spaceName(before.spaceId)}.` : `Spawns in ${spaceName(e.spaceId)}`;
    const key = `${title}|${detail}`;
    const a = said.get(key) ?? { title, detail, spawns: 0 };
    a.spawns++;
    said.set(key, a);
  }
  for (const a of said.values()) {
    alert(f, {
      kind: "enemy",
      title: a.title,
      detail: a.detail.endsWith(".") ? a.detail : `${a.detail}${a.spawns > 1 ? `, in ${a.spawns} places` : ""}.`,
      version: entry.version,
    });
  }
  save();
}

/**
 * From the live feed: an enemy alive in a space enemies have never been
 * seen in. Said once per space.
 */
export async function noteEnemySighting(spaceId: string, enemyId: string, name: string | null): Promise<void> {
  const f = await load();
  if (!f.seen) return; // Nothing known yet to compare against.
  if (f.seen.enemySpaces.includes(spaceId)) return;
  f.seen.enemySpaces.push(spaceId);
  const where = f.seen.spaces[spaceId]?.name ?? spaceId;
  alert(f, {
    kind: "sighting",
    title: `Enemies in ${where}`,
    detail: `${name ?? enemyId} is alive in ${where} (“${spaceId}”) — enemies have only been seen in ${
      f.seen.enemySpaces
        .filter((s) => s !== spaceId)
        .map((s) => f.seen?.spaces[s]?.name ?? s)
        .join(", ") || "other places"
    } before.`,
    version: null,
  });
  save();
}

/** Whether a space is one enemies are known to live in — for the feed's quick check. */
export function knownEnemySpace(spaceId: string): boolean | null {
  if (!store.file) {
    void load();
    return null;
  }
  const seen = store.file.seen;
  return seen ? seen.enemySpaces.includes(spaceId) : null;
}

export async function worldAlerts(): Promise<{
  alerts: WorldAlert[];
  unread: number;
  version: string | null;
  sinceMs: number | null;
  spaces: number;
}> {
  const f = await load();
  return {
    alerts: f.alerts.slice(0, 50),
    unread: f.alerts.filter((a) => a.atMs > f.readAtMs).length,
    version: f.seen?.version ?? null,
    sinceMs: f.sinceMs || null,
    spaces: f.seen ? Object.keys(f.seen.spaces).length : 0,
  };
}

export async function markAlertsRead(): Promise<void> {
  const f = await load();
  f.readAtMs = Date.now();
  save();
}
