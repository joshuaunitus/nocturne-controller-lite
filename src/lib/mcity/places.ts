import type { WorldGeometry } from "./client";
import type { Position } from "./types";

/**
 * Where a place sits in the city: out in a district, or behind a door —
 * a building, a room in a building. Pure reads of the static world, so the
 * roster can say which district an agent is in as cheaply as travel can plan.
 */

/** The teleport that leads into a space: its front door, out in a district when it has one, before any from a room inside. */
export const doorInto = (world: WorldGeometry, spaceId: string) => {
  const doors = [...world.teleportsBySpace.values()].flat().filter((t) => t.targetSpaceId === spaceId);
  return doors.find((t) => world.spaces.get(t.spaceId)?.kind === "district") ?? doors[0];
};

/** A place as seen from out in its district: itself, or the door of the building it is in. Null when no door leads in. */
export function outside(world: WorldGeometry, pos: Position): Position | null {
  let at = pos;
  for (let depth = 0; depth < 4; depth++) {
    if (world.spaces.get(at.spaceId)?.kind === "district") return at;
    const door = doorInto(world, at.spaceId);
    if (!door) return null;
    at = { spaceId: door.spaceId, x: door.bounds.minX, y: door.bounds.minY };
  }
  return null;
}

/** The spaces to go through from the district to the inside of a building, itself last: a room in one has the building before it. Empty when no door leads in. */
export function wayIn(world: WorldGeometry, spaceId: string): string[] {
  const way: string[] = [];
  for (let at = spaceId; way.length < 4; ) {
    if (world.spaces.get(at)?.kind === "district") return way;
    way.unshift(at);
    const door = doorInto(world, at);
    if (!door) return [];
    at = door.spaceId;
  }
  return [];
}

/**
 * Steps between places in two districts over the border they share, at its
 * best open tile. Infinity when they share none, or none of it is open.
 *
 * Central, Portside, the Eastern Wilderness and Bison Valley lie side by side
 * on one map (`layout`), and the game walks an agent straight across. No
 * teleport says so: the world file has only where each one lies.
 */
export function overBorder(world: WorldGeometry, from: Position, to: Position): number {
  const a = world.spaces.get(from.spaceId);
  const b = world.spaces.get(to.spaceId);
  if (!a?.layout || !b?.layout || a.id === b.id) return Infinity;
  // Lower case is ground that can be walked on (see WorldGeometry).
  const open = (spaceId: string, x: number, y: number) => /[a-z]/.test(world.terrain.get(spaceId)?.[y]?.[x] ?? "");
  const dx = b.layout.x - a.layout.x;
  const dy = b.layout.y - a.layout.y;
  let best = Infinity;
  const cross = (x: number, y: number, bx: number, by: number) => {
    if (!open(a.id, x, y) || !open(b.id, bx, by)) return;
    best = Math.min(best, Math.abs(from.x - x) + Math.abs(from.y - y) + 1 + Math.abs(to.x - bx) + Math.abs(to.y - by));
  };
  if (dx === a.width || dx === -b.width) {
    for (let y = 0; y < a.height; y++) cross(dx > 0 ? a.width - 1 : 0, y, dx > 0 ? 0 : b.width - 1, y - dy);
  } else if (dy === a.height || dy === -b.height) {
    for (let x = 0; x < a.width; x++) cross(x, dy > 0 ? a.height - 1 : 0, x - dx, dy > 0 ? 0 : b.height - 1);
  }
  return best;
}

/** The district a space is in: itself, or the one around the building. Null when no door leads in. */
export function districtOf(world: WorldGeometry, spaceId: string): string | null {
  return outside(world, { spaceId, x: 0, y: 0 })?.spaceId ?? null;
}
