import "server-only";

import { getAreas, getContext, getNavigationOptions, getStaticWorld, type WorldGeometry } from "./client";
import { noteManualAction } from "./automation";
import { submitAction, type ActionOutcome } from "./control";
import { districtOf, outside, overBorder, wayIn } from "./places";
import { shared } from "./shared";
import type { GameContent, NavigationOptionsResponse, Position } from "./types";

/**
 * Get to a district — and a place in it — from wherever the agent is.
 *
 * The game offers district travel only from out in a district: from inside a
 * building the list is empty, and the empty districts (North, East, South,
 * West) have no walking route at all, so their buttons vanished whenever an
 * agent was indoors. This steps outside first, the way the building's own
 * exit goes, then travels, then walks to the place, or in by a building's
 * door. It runs on in the background; the press answers at once with what it
 * is doing.
 */

/** The trip each agent is on. A press by hand replaces it: changing your mind is a press, not a wait. */
const trips = shared("go-trips", () => new Map<string, object>());
const LEG_MS = 60_000;
/** A walk across a district to a building's door. */
const WALK_MS = 180_000;
const POLL_MS = 1_000;

/** What takes an agent off a trip when it is sent by hand: anything that moves it or sets it to something else. */
const ENDS_TRIP = new Set(["move_to", "stop_job", "perform_job", "gather", "engage", "craft", "trade", "sleep", "attack", "travel_to_district", "enter_building", "exit_building"]);

/** Drop the rest of a trip: the operator has sent the agent elsewhere, or stopped it. */
export function endTrip(agentId: string, kind: string): void {
  if (ENDS_TRIP.has(kind)) trips.delete(agentId);
}

const where = async (agentId: string) => (await getContext(agentId)).agent.position.spaceId;
async function arrive(agentId: string, spaceId: string, on: () => boolean, ms = LEG_MS): Promise<boolean> {
  const until = Date.now() + ms;
  while (on() && Date.now() < until) {
    if ((await where(agentId).catch(() => null)) === spaceId) return true;
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  return false;
}

export async function goAnywhere(
  agentId: string,
  { districtId, areaId, insideId }: { districtId: string; areaId?: string; /** The inside of a building there, gone all the way into. */ insideId?: string },
  /** False when a placement sends it, so the trip is not taken as the operator's hand. */
  { byHand = true }: { byHand?: boolean } = {},
): Promise<ActionOutcome> {
  const send = async (agentId: string, action: Record<string, unknown>, confirm = false) => {
    // Each leg keeps the automation's hands off, as a single press would.
    if (byHand) noteManualAction(agentId, String(action.kind));
    return submitAction(agentId, action, { confirm, byHand });
  };
  if (trips.has(agentId) && !byHand) return { status: "failed", detail: "Already on the way somewhere." };
  trips.delete(agentId);
  const [{ world }, nav] = await Promise.all([getStaticWorld(), getNavigationOptions(agentId)]);
  const name = (id: string) => world.spaces.get(id)?.name.replace(/\s+Interior$/, "") ?? id;
  const here = nav.agent.position.spaceId;
  const walkTo = areaId ? { kind: "move_to", destination: { areaId } } : null;

  const doors = insideId ? wayIn(world, insideId) : [];
  if (insideId) {
    if (here === insideId) return { status: "confirmed", detail: `Already in ${name(insideId)}.` };
    if (!doors.length) return { status: "failed", detail: `No door leads into ${name(insideId)}.` };
  }
  // The doors still to go through, when it is in the district or already behind one of them.
  const left = here === districtId ? doors : doors.includes(here) ? doors.slice(doors.indexOf(here) + 1) : null;

  // Already there: just the walk, or the door.
  if (here === districtId && !insideId) {
    if (walkTo) return send(agentId, walkTo);
    return { status: "confirmed", detail: `Already in ${name(districtId)}.` };
  }
  if (left?.length === 1) {
    try {
      // One door away: the press waits to hear whether the city took it, so a refusal is told as one.
      return { status: "pending", detail: await throughDoor(agentId, left[0], name(left[0]), (action) => send(agentId, action, byHand)) };
    } catch (err) {
      return { status: "failed", detail: err instanceof Error ? err.message : "Could not go in." };
    }
  }

  const offered = (nav.travelDistricts ?? []).some((d) => d.id === districtId);
  const exit = nav.exitBuilding;
  if (!offered && !exit && !left) {
    return { status: "failed", detail: `The game offers no way to ${name(districtId)} from here.` };
  }

  // Inside a building: out the way its exit goes — a door, or the teleport
  // into the district around it — before anything else.
  const out = offered || left ? null : await wayOut(agentId, nav);
  if (!offered && !left && !out) {
    return { status: "failed", detail: `Could not find the way out to reach ${name(districtId)}.` };
  }

  const trip = {};
  trips.set(agentId, trip);
  const on = () => trips.get(agentId) === trip;
  void (async () => {
    try {
      // Out, as many doors as it is behind.
      for (let step = out, n = 0; step && n < 3; n++) {
        await send(agentId, step.action);
        if (!(await arrive(agentId, step.to, on))) return;
        if (world.spaces.get(step.to)?.kind === "district") break;
        step = await wayOut(agentId, await getNavigationOptions(agentId));
      }
      if (!left && (await where(agentId)) !== districtId) {
        if (!on()) return;
        await send(agentId, { kind: "travel_to_district", districtId });
        if (!(await arrive(agentId, districtId, on))) return;
      }
      if (!on()) return;
      if (walkTo) await send(agentId, walkTo);
      const way = left ?? doors;
      for (const [n, spaceId] of way.entries()) {
        // The game may take a moment to offer the doors of a district just reached.
        for (let tries = 0; ; tries++) {
          try {
            await throughDoor(agentId, spaceId, name(spaceId), (action) => send(agentId, action));
            break;
          } catch (err) {
            if (tries >= 3 || !(err instanceof NoWayIn)) throw err;
            await new Promise((r) => setTimeout(r, 2_000));
            if (!on()) return;
          }
        }
        if (n < way.length - 1 && !(await arrive(agentId, spaceId, on, WALK_MS))) return;
      }
    } catch {
      // A refused leg ends the trip where it stands; the field shows where.
    } finally {
      if (on()) trips.delete(agentId);
    }
  })();

  const to = insideId ? name(insideId) : name(districtId);
  return {
    status: "pending",
    detail: out
      ? `Stepping out to ${name(out.to)} first${out.to === districtId && !insideId && !walkTo ? "" : `, then on to ${to}`}.`
      : `Travelling to ${name(districtId)}${insideId ? `, then into ${to}` : walkTo ? ", then walking on" : ""}.`,
  };
}

/**
 * The way out of the building an agent is in: its door, or the teleport into
 * the space around it. Null when the game offers neither.
 */
async function wayOut(agentId: string, nav: NavigationOptionsResponse): Promise<{ action: Record<string, unknown>; to: string } | null> {
  const exit = nav.exitBuilding;
  if (!exit) return null;
  // Where the exit leads. A door's exit names it `exteriorSpaceId` (seen 2026-12-01, the Ada Arena's:
  // {kind: "buildingLink", buildingId, exteriorSpaceId}); `targetSpaceId` is what this read before, and is
  // still taken. Reading only that, no agent could leave a building by door for district travel: three
  // stood in the Arena with "Could not find the way out to reach Central".
  const leadsTo = (typeof exit?.exteriorSpaceId === "string" && exit.exteriorSpaceId) || (typeof exit?.targetSpaceId === "string" && exit.targetSpaceId) || null;
  if (!leadsTo) return null;
  if (exit.kind === "buildingLink") return { action: { kind: "exit_building" }, to: leadsTo };
  const areas = await getAreas(agentId).catch(() => null);
  const out = areas?.areas.find((a) => a.spaceId === leadsTo && a.moveAreaAvailable);
  return out ? { action: { kind: "move_to", destination: { areaId: out.id } }, to: leadsTo } : null;
}

/** The game offers no door and no walk into a building from where the agent stands. */
class NoWayIn extends Error {}

/**
 * Into a building, or a room of one, from the space its door is in. By the
 * game's own way in, `enter_building` (navigation-options'
 * enterableBuildings, as the skill says), which puts it down just inside the
 * door. "Walk to the space" (`move_to {areaId}`) walked it on to the room's
 * anchor, and a walk onto the doorway tile does not take an agent in at all
 * (both 2026-12-01). Says what it is doing; throws when there is no way in.
 */
export async function throughDoor(
  agentId: string,
  spaceId: string,
  name: string,
  send: (action: Record<string, unknown>) => Promise<ActionOutcome>,
): Promise<string> {
  const nav = await getNavigationOptions(agentId).catch(() => null);
  const building = nav?.enterableBuildings?.find((e) => e.interiorSpaceId === spaceId);
  if (building) {
    const outcome = await send({ kind: "enter_building", buildingId: building.buildingId });
    if (outcome.status === "failed") throw new Error(outcome.detail);
    return `Going into ${name} by its door.`;
  }
  // No door the game offers from here: a walk to an area of the room, only one the game says can be walked to
  // from where the agent stands (`moveAreaAvailable`, the movement gate). Before 2026-12-01 it took the room's
  // first area unasked, and a run sent that walk every 15 s for six minutes before failing.
  const areas = await getAreas(agentId).catch(() => null);
  const area = areas?.areas.find((x) => x.spaceId === spaceId && x.moveAreaAvailable);
  if (!area) throw new NoWayIn(`No way into ${name} from here: the game offers no door to it and no walk.`);
  const outcome = await send({ kind: "move_to", destination: { areaId: area.id } });
  if (outcome.status === "failed") throw new Error(outcome.detail);
  return `Walking into ${name}.`;
}

/* ---------- District travel, or the walk ---------- */

/**
 * Where a recipe is made: the bench of its kind — one in the given district
 * when there is one there — as the place its area is anchored. Null when the
 * game names no bench for it.
 */
export function benchOf(content: GameContent, world: WorldGeometry, recipeId: string, nearDistrict?: string): Position | null {
  const type = content.recipes.find((r) => r.id === recipeId)?.workstationType;
  if (!type) return null;
  const areas = new Map([...world.areasBySpace.values()].flat().map((a) => [a.id, a]));
  const benches = content.workstations
    .filter((w) => w.workstationType === type)
    .map((w) => areas.get(w.areaId)?.anchor)
    .filter((p): p is Position => !!p);
  return benches.find((p) => districtOf(world, p.spaceId) === nearDistrict) ?? benches[0] ?? null;
}

const steps = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
/** What a hop itself costs, in steps: it lands in a second or two. */
const HOP_STEPS = 4;

/**
 * Whether the walk to a place in the next district, over the border between
 * them, is no longer than district travel to it. False when they share no
 * border: a door may have a train behind it, and the walk there is not
 * reckoned here. An agent was a few steps from Central's obstacles, at Bison
 * Valley's east edge, when travel took it to Central's far corner
 * (2026-12-16).
 */
export function walkOverIsShorter(world: WorldGeometry, from: Position, to: Position): boolean {
  const a = outside(world, from);
  const b = outside(world, to);
  const entry = b && world.spaces.get(b.spaceId)?.entry;
  if (!a || !b || !entry) return false;
  return overBorder(world, a, b) <= HOP_STEPS + steps(entry, b);
}

/**
 * Whether district travel is the quicker way between two places in
 * different districts. Travel lands at the district's entry; the game walks,
 * through a door or over the border between the two when there is one, and
 * the long way round when there is not. An agent out west in Central walked to the Construction
 * Yard's gate in the middle of it for every Cinder Salvage Kit, when travel
 * lands it beside the bench. But an agent working by that gate would land
 * at Central's entry, at the far corner, coming back. False within one
 * district, or when either place is unknown: the game's walk, as before.
 */
export function travelBeatsWalking(world: WorldGeometry, from: Position, to: Position): boolean {
  const a = outside(world, from);
  const b = outside(world, to);
  if (!a || !b || a.spaceId === b.spaceId) return false;
  const entry = world.spaces.get(b.spaceId)?.entry;
  if (!entry) return false;
  let onFoot = overBorder(world, a, b);
  for (const door of world.teleportsBySpace.get(a.spaceId) ?? []) {
    if (door.targetSpaceId !== b.spaceId) continue;
    const landing = (world.teleportsBySpace.get(b.spaceId) ?? []).find((t) => t.id === door.targetTpId)?.arrival;
    if (!landing) continue;
    const step = {
      x: Math.min(Math.max(a.x, door.bounds.minX), door.bounds.maxX),
      y: Math.min(Math.max(a.y, door.bounds.minY), door.bounds.maxY),
    };
    onFoot = Math.min(onFoot, steps(a, step) + steps(landing, b));
  }
  return HOP_STEPS + steps(entry, b) < onFoot;
}
