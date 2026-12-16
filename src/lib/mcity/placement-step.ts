import { facingOf, routeIn, stepInFrom, type Facing } from "./facing";
import { isOpen, readyForNext, route, waypoints, type Cell, type Grid, type RouteOptions } from "./routing";

/**
 * One look at one agent of a placement's run, once it is in the run's
 * space: where to send it, if anywhere, and what its row says. Plain, so a
 * pretend city can play it (placements.ts does the sending).
 *
 * An agent with a way to face walks to the tile behind its own and steps in
 * (facing.ts). On its tile facing some other way — come in another way, or
 * found there — it steps out behind and in again, once nobody stands there.
 * And where one agent steps in through another's tile — two side by side
 * both facing left — the one whose tile is stepped through keeps off it
 * until the other is in.
 */

/**
 * "left": taken out of the run — by another placement, or by hand.
 * "cued": off its tile on a cue, which has it until the cue ends.
 */
export type RunState = "travelling" | "walking" | "placed" | "cued" | "failed" | "left";

export interface RunAgent {
  agentId: string;
  name: string;
  slot: Cell;
  /** The way it is to face on its tile; none when any way will do. */
  facing?: Facing | null;
  /**
   * The way the city's map has it facing, as reckoned here from the steps it
   * is seen to take; null until it is seen to step. (Absent on a run begun
   * before facings, 2026-11-25.)
   */
  faced?: Facing | null;
  /** Where it was at the last look: what its facing is reckoned from. */
  seen?: { spaceId: string; x: number; y: number } | null;
  /** Turns tried on its tile since it last faced its way. */
  turns?: number;
  state: RunState;
  note: string | null;
  /** The waypoints being walked, and which is next. */
  path: Cell[];
  waypoint: number;
  sentAtMs: number;
  startedAtMs: number;
  /** Since when a live event's lock has held it (placements.ts): that time does not count against the travel limit. */
  heldSinceMs?: number;
  /** What the hold said, to take back when it ends. */
  heldNote?: string;
  reroutes: number;
  /** The switches that were on when the run took it — put back on release. */
  switches: string[];
}

/** A walk that has not reached its waypoint in this long is routed again. */
export const WALK_STALL_MS = 12_000;
/** Routed again this many times in a row without arriving: give up. */
export const MAX_REROUTES = 8;
/** Turned this many times on its tile without being seen to face its way: leave it, and say so. */
export const MAX_TURNS = 3;

export interface Standing {
  id: string;
  name: string;
  x: number;
  y: number;
}

/** Where the agent is this look, and whether it is doing anything. */
export interface Here {
  x: number;
  y: number;
  idle: boolean;
  activity: string | null;
}

export interface StepContext {
  grid: Grid;
  /** Everyone standing in the space this tick, ours among them; nobody when the feed is down. */
  standing: Standing[];
  /** Whether `standing` is this tick's: who stands behind a tile is only known then. */
  live: boolean;
  /** Everyone in the run, this agent among them. */
  run: RunAgent[];
  now: number;
}

const same = (a: Cell, b: Cell) => a.x === b.x && a.y === b.y;
const key = (c: Cell) => `${c.x},${c.y}`;

/** What walking over the rest of the run's tiles costs on top: they stand there soon, or step in from there. */
const OVER_A_TILE = 8;
const OVER_A_WAY_IN = 4;

/**
 * The run's other tiles, and the tiles its agents step in from, made dearer
 * to walk over: an agent that stops on one after a route was planned through
 * it would be walked into — and walking onto someone shoves them.
 */
function aroundTheRun(a: RunAgent, run: RunAgent[]): RouteOptions {
  const avoid = new Map<string, number>();
  const own = new Set([key(a.slot), ...(a.facing ? [key(stepInFrom(a.slot, a.facing))] : [])]);
  for (const o of run) {
    if (o.agentId === a.agentId || o.state === "failed" || o.state === "left") continue;
    const tile = key(o.slot);
    if (!own.has(tile)) avoid.set(tile, Math.max(avoid.get(tile) ?? 0, OVER_A_TILE));
    if (o.facing) {
      const way = key(stepInFrom(o.slot, o.facing));
      if (!own.has(way)) avoid.set(way, Math.max(avoid.get(way) ?? 0, OVER_A_WAY_IN));
    }
  }
  return { avoid };
}

/** The next tile of a straight leg from where an agent stands toward its waypoint; null off the leg. */
function nextOnLeg(pos: Cell, wp: Cell): Cell | null {
  if (same(pos, wp)) return null;
  if (pos.x === wp.x) return { x: pos.x, y: pos.y + Math.sign(wp.y - pos.y) };
  if (pos.y === wp.y) return { x: pos.x + Math.sign(wp.x - pos.x), y: pos.y };
  return null;
}

/** Note where an agent is at a look, and the way its step since the last one turned it. */
export function noteStep(a: RunAgent, at: { spaceId: string; x: number; y: number }): void {
  const seen = a.seen;
  if (seen && seen.spaceId === at.spaceId) {
    const f = facingOf(seen, at);
    if (f) a.faced = f;
  } else if (seen) {
    // Through a door: it comes out however the door has it.
    a.faced = null;
  }
  a.seen = { spaceId: at.spaceId, x: at.x, y: at.y };
}

/** On its tile facing its way, as far as its row knows. */
export const inPlace = (a: RunAgent): boolean => a.state === "placed" && (!a.facing || a.faced === a.facing);

/** Placed, but not yet seen to face its way, with a turn still worth trying. */
export const turnPending = (a: RunAgent): boolean =>
  a.state === "placed" && !!a.facing && a.faced !== a.facing && (a.turns ?? 0) < MAX_TURNS;

/**
 * Another of the run whose way in comes through this agent's tile — the tile
 * behind its own, stepped in from to face its way — and who is not in yet:
 * this one keeps off its tile till then. Only one in the space counts (on
 * its way, or placed and still to turn); one travelling, out on a cue, done
 * with or past trying does not.
 */
export function makingWayFor(a: RunAgent, run: RunAgent[]): RunAgent | null {
  for (const o of run) {
    if (o.agentId === a.agentId || !o.facing) continue;
    if (!same(stepInFrom(o.slot, o.facing), a.slot)) continue;
    if (o.state === "walking" || turnPending(o)) return o;
  }
  return null;
}

/**
 * Where an agent waits while another steps in through its tile: behind its
 * own tile when it has a way to face (it steps in from there after), else
 * where it stands — or, standing on the tile, the first free one beside it.
 * Null: stay where it stands.
 */
function waitSpot(a: RunAgent, pos: Here, first: RunAgent, grid: Grid, taken: Set<string>): Cell | null {
  const free = (c: Cell) => isOpen(grid, c.x, c.y) && !taken.has(key(c)) && !same(c, a.slot) && !same(c, first.slot);
  if (a.facing) {
    const back = stepInFrom(a.slot, a.facing);
    if (free(back)) return back;
  }
  if (!same(pos, a.slot)) return null;
  for (const [dx, dy] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]) {
    const c = { x: a.slot.x + dx, y: a.slot.y + dy };
    if (free(c)) return c;
  }
  return null;
}

/**
 * One look at an agent in its run's space: the tile to send it to, or null
 * for nothing this time. Its row is brought up to date in place — its state,
 * its walk, and what it waits on, in words. Call `noteStep` first.
 */
export function placeStep(a: RunAgent, pos: Here, ctx: StepContext): Cell | null {
  const { grid, now } = ctx;
  const others = ctx.standing.filter((s) => s.id !== a.agentId);
  const taken = new Set(others.map(key));
  const want = a.facing ?? null;
  const onSlot = same(pos, a.slot);

  // Another steps in through this one's tile to face its way: keep off it till then.
  const first = makingWayFor(a, ctx.run);
  if (first) {
    const why = `Waiting for ${first.name} to step in first, through its tile.`;
    const spot = waitSpot(a, pos, first, grid, taken);
    if (spot) {
      if (same(pos, spot)) {
        a.state = "walking";
        a.path = [];
        a.waypoint = 0;
        a.note = why;
        return null;
      }
      const to = walkTo(a, pos, spot, ctx, taken, false);
      if (a.state !== "failed") a.note = why;
      return to;
    }
    if (onSlot) {
      // Nowhere to wait off it: it stays, and the other comes in another way.
      a.state = "placed";
      a.path = [];
      a.waypoint = 0;
      a.note = `On its tile; no free tile beside it to make way for ${first.name}.`;
      return null;
    }
    // Where it stands will do: a walk under way is stopped there.
    a.state = "walking";
    a.note = why;
    if (!pos.idle && !(a.path.length === 1 && same(a.path[0], pos))) {
      a.path = [{ x: pos.x, y: pos.y }];
      a.waypoint = 0;
      a.sentAtMs = now;
      return { x: pos.x, y: pos.y };
    }
    if (pos.idle) {
      a.path = [];
      a.waypoint = 0;
    }
    return null;
  }

  // On its tile, and not passing over it on the way out to turn: placed, once it faces its way.
  const midway = a.state === "walking" && a.path.length > 1 && a.waypoint < a.path.length - 1;
  if (onSlot && !midway) {
    if (!want || a.faced === want) {
      if (a.state !== "placed" || a.note !== null) {
        a.state = "placed";
        a.note = null;
        a.path = [];
        a.waypoint = 0;
        a.reroutes = 0;
      }
      a.turns = 0;
      return null;
    }
    // Facing another way, or not seen to step: out to the tile behind it and in again.
    const back = stepInFrom(a.slot, want);
    const there = others.find((s) => same(s, back));
    const why = !isOpen(grid, back.x, back.y)
      ? `it can't step in from ${back.x},${back.y}`
      : !ctx.live
        ? "it waits for the live feed, to see the tile behind it is clear"
        : there
          ? `${there.name} stands where it steps in from`
          : (a.turns ?? 0) >= MAX_TURNS
            ? "it was turned and not seen to face that way"
            : null;
    if (why) {
      a.state = "placed";
      a.path = [];
      a.waypoint = 0;
      a.note = `On its tile, not yet facing ${want}: ${why}.`;
      return null;
    }
    a.turns = (a.turns ?? 0) + 1;
    a.state = "walking";
    a.path = [back, { x: a.slot.x, y: a.slot.y }];
    a.waypoint = 0;
    a.note = `Turning to face ${want}.`;
    a.sentAtMs = now;
    return back;
  }

  return walkTo(a, pos, a.slot, ctx, taken, true);
}

/**
 * The walk toward a goal: on to the next waypoint when one is reached, left
 * be while it goes, routed afresh when it stalls or the goal is new. To its
 * tile, the way in comes from behind it when it has a way to face; anywhere
 * else, the way goes round its tile.
 */
function walkTo(a: RunAgent, pos: Here, goal: Cell, ctx: StepContext, taken: Set<string>, toSlot: boolean): Cell | null {
  const { grid, now } = ctx;
  const sameGoal = a.state === "walking" && a.path.length > 0 && same(a.path[a.path.length - 1], goal);
  // Someone now stands on the very next tile of the leg: routed round them before it steps onto them.
  let blockedAhead = false;
  if (sameGoal) {
    const wp = a.path[a.waypoint];
    const next = a.path[a.waypoint + 1];
    const step = wp ? nextOnLeg(pos, wp) : null;
    blockedAhead = !!step && taken.has(key(step));
    if (!blockedAhead) {
      // At a corner — or a tile short of a stop on a straight run — on to the
      // next leg. Any sooner at a corner and the game cuts it its own way.
      if (wp && next && readyForNext(pos, wp, next)) {
        const after = nextOnLeg(pos, next);
        if (!after || !taken.has(key(after))) {
          a.waypoint += 1;
          a.sentAtMs = now;
          return next;
        }
        blockedAhead = true;
      }
    }
    if (!blockedAhead) {
      // Still walking toward it, and not for too long.
      if (!pos.idle && now - a.sentAtMs < WALK_STALL_MS) return null;
      // Just sent: the game has not picked it up yet.
      if (pos.idle && now - a.sentAtMs < 1_500) return null;
    }
  } else if (a.state !== "walking" && !pos.idle) {
    // Arriving through a door, or something else under way: let it finish — and say what.
    a.note = pos.activity ? `Waiting for it to finish ${pos.activity.replace(/_/g, " ")}.` : "Waiting for what it is doing to finish.";
    return null;
  }

  // Hemmed in: someone else on its tile or a tile beside it. A walk that goes nowhere then is the crowd,
  // not the way — at the Ada Arena's door on 2026-12-01 thirteen agents stood on and round the tile it puts
  // you down on, the game moved none of them, and a group run gave all three of ours up in two minutes.
  // There it waits it out: such a walk is sent again, and does not count against it.
  const crowded = ctx.standing.some((s) => s.id !== a.agentId && Math.abs(s.x - pos.x) + Math.abs(s.y - pos.y) <= 1);

  // Route it — again, if it was pushed or the walk went nowhere.
  if (a.reroutes >= MAX_REROUTES) {
    a.state = "failed";
    a.note = toSlot ? "Kept failing to reach its tile." : "Kept failing to get out of the way.";
    return null;
  }
  if (toSlot) {
    const onIt = ctx.standing.find((s) => s.id !== a.agentId && same(s, a.slot));
    if (onIt) {
      a.note = `Waiting — ${onIt.name} is standing on its tile.`;
      return null;
    }
  }
  const opts = aroundTheRun(a, ctx.run);
  let path: Cell[] | null;
  // Round everyone standing, when there is a way round; else through them. The city lets agents share a tile
  // (13 stood on one at the Ada Arena's door), so a stranger is never a wall — but with a thousand in Central,
  // walling them all in left no way at all: "No way through just now" until the run gave up (2026-12-01).
  if (toSlot)
    path =
      routeIn(grid, pos, goal, a.facing ?? null, taken, opts)?.path ??
      routeIn(grid, pos, goal, a.facing ?? null, new Set(), opts)?.path ??
      routeIn(grid, pos, goal, a.facing ?? null)?.path ??
      null;
  else {
    const around = new Set(taken);
    around.add(key(a.slot));
    path = route(grid, pos, goal, around, opts) ?? route(grid, pos, goal, taken, opts) ?? route(grid, pos, goal, new Set([key(a.slot)]), opts);
  }
  if (!path) {
    a.reroutes += 1;
    a.note = "No way through just now — trying again.";
    return null;
  }
  // A walk that went nowhere counts against it; one turned aside from someone in the way, or stuck in a crowd, does not.
  if (sameGoal && !blockedAhead && !crowded) a.reroutes += 1;
  a.path = waypoints(pos, path);
  a.waypoint = 0;
  a.state = "walking";
  if (toSlot) a.note = sameGoal && !blockedAhead && crowded ? `Hemmed in by others at ${pos.x},${pos.y} — trying again as room opens.` : null;
  if (!a.path.length) return null;
  a.sentAtMs = now;
  return a.path[0];
}
