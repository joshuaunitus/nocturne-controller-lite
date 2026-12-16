import "server-only";

import { buildModel, type Layout, type MapModel } from "../maps/model";
import { getStaticWorld, type WorldGeometry } from "./client";
import { districtOf } from "./places";
import { shared } from "./shared";

/**
 * One space as a guide map, the way the directory draws its maps: built from
 * the game's static world — the ground, its named areas, its doors, building
 * plots and where its enemies live — once per space and content version, and
 * kept. The live layers (who is where this tick) come separately, on the
 * stage's stream.
 */

const cache = shared("space-models", () => new Map<string, MapModel>());

export async function spaceModel(spaceId: string): Promise<MapModel | null> {
  const { world, content, version } = await getStaticWorld();
  const space = world.spaces.get(spaceId);
  const rows = world.terrain.get(spaceId);
  if (!space || !rows?.length) return null;
  const key = `${spaceId}@${version}`;
  const have = cache.get(key);
  if (have) return have;

  const layout: Layout = {
    id: space.id,
    name: space.name,
    kind: space.kind,
    width: space.width,
    height: space.height,
    entry: space.entry ? { x: space.entry.x, y: space.entry.y } : null,
    rows,
    areas: (world.areasBySpace.get(spaceId) ?? []).map((a) => ({ id: a.id, name: a.name, kind: a.kind, bounds: a.bounds })),
    doors: (world.teleportsBySpace.get(spaceId) ?? []).map((t) => ({
      id: t.id,
      bounds: t.bounds,
      to: t.targetSpaceId,
      toName: world.spaces.get(t.targetSpaceId)?.name ?? t.targetSpaceId,
      toKind: world.spaces.get(t.targetSpaceId)?.kind ?? "space",
      toDistrict: districtName(world, t.targetSpaceId),
    })),
    plots: (content.constructionSites ?? [])
      .filter((c) => world.areasBySpace.get(spaceId)?.some((a) => a.id === c.areaId) && c.plot)
      .map((c) => ({ id: c.id, name: c.name, plot: c.plot })),
    enemies: (content.enemies ?? [])
      .filter((e) => e.position?.spaceId === spaceId)
      .map((e) => ({ id: e.id, name: e.name, x: e.position.x, y: e.position.y })),
  };
  const model = buildModel(layout, districtName(world, spaceId));
  // One version of each space is enough to keep: a new one replaces the old.
  for (const k of cache.keys()) if (k.startsWith(`${spaceId}@`)) cache.delete(k);
  cache.set(key, model);
  return model;
}

/** Every space with ground to draw, each with the district it is in, for a picker. */
export async function mappedSpaces(): Promise<{ id: string; name: string; kind: string; district: string | null }[]> {
  const { world } = await getStaticWorld();
  return [...world.spaces.values()]
    .filter((s) => (world.terrain.get(s.id)?.length ?? 0) > 0)
    .map((s) => ({ id: s.id, name: s.name, kind: s.kind, district: districtName(world, s.id) }))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}

/** The district a space is in, by name; null where no door leads in. */
function districtName(world: WorldGeometry, spaceId: string): string | null {
  const id = districtOf(world, spaceId);
  return id ? (world.spaces.get(id)?.name ?? id) : null;
}
