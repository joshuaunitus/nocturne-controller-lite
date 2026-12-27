/**
 * Where a gathering switch's pull goes: the next one, and one already sent when the game's own choice goes wrong.
 * Pure: the engine (automation.ts) reads the game, keeps track of its own orders and sends; this only weighs the walks.
 *
 * Gatherers were watched on the public feed, every tick: six of them for 10.6 minutes on 2026-12-19, and one for
 * as long again on 2026-12-20 and 2026-12-23.
 *
 * - The game walks an agent to a node without holding it for them (the docs: it "travels without reserving a
 *   resource"). When somebody has the node as the agent gets there, the game gives the same order another one, under
 *   the same actionId, and seldom the nearest: of sixteen orders moved so on the first day, fourteen went 5 to 246
 *   steps farther than the nearest free node. The docs say "An explicit `nodeId` request keeps that node as its
 *   target", but a named one was moved just the same, all four times somebody had it on arrival. So the nearest free
 *   one is named, and named again each time.
 * - It happens between two pulls at one node as well: a node stands free for two ticks there, somebody steps in, and
 *   the first the next order shows is a node far off. Twice in ten minutes on 2026-12-23, for 141 and 109 steps, with
 *   free ones 7 and 3 steps away.
 * - Asked for a source alone, the game may walk the agent out to another mine for it: cobalt, that same day, with a
 *   free vein of it four steps away.
 * - At a node it has just emptied, the game holds the agent 16 ticks for it to grow back, whatever the source's own
 *   regrowth figure says (56 waits, from 22 to 34 ticks on paper). A node's pulls are shared by all who work it and by
 *   every source it holds, so it runs dry in the middle of a switch's turn: once every eight to ten pulls. A free node
 *   fewer steps away than that is the quicker way on.
 */

/** A node and the steps to it from where the agent stands, round the walls. */
export interface NodeWalk {
  id: string;
  steps: number;
}

/** A node with which of the sources a switch may work it holds. */
export interface OfferWalk extends NodeWalk {
  sourceIds: string[];
}

/** The game's tick; an agent walks a tile a tick. */
const TICK_MS = 500;

/** How long the game holds an agent at a node it has just emptied (see above). */
export const SPENT_WAIT_MS = 16 * TICK_MS;

/**
 * The farthest free node worth walking to rather than waiting at an empty one: twelve steps are twelve ticks against
 * the wait's sixteen, with room for somebody getting there first. Six until 2026-12-19, guessed from a regrowth of
 * "ten seconds or so"; the wait was measured that day.
 */
export const FREE_NODE_WITHIN = 12;

/** A node the game chose for an order is left for a free one at least this many steps nearer. */
export const STEER_GAIN = 4;

/**
 * At most this many pulls sent elsewhere in a window, so a crowd that keeps taking the node first cannot keep the
 * agent turning. Three until 2026-12-23: run over two recorded crowds, six brought in 5% more, and more than six
 * nothing further.
 */
export const STEERS_MOST = 6;
export const STEER_WINDOW_MS = 60_000;

/** The nearest of some nodes, by walk; none when no walk reaches any. */
export function nearest<T extends NodeWalk>(nodes: T[]): T | null {
  let best: T | null = null;
  for (const n of nodes) if (Number.isFinite(n.steps) && (!best || n.steps < best.steps)) best = n;
  return best;
}

/** Of a node's sources, the one longest unworked, so each of those picked comes in; of two never worked, the first. */
export function sourceFor(sourceIds: string[], workedAt: ReadonlyMap<string, number>): string {
  return sourceIds.reduce((a, b) => ((workedAt.get(b) ?? 0) < (workedAt.get(a) ?? 0) ? b : a));
}

export interface NextPull {
  sourceId: string;
  nodeId: string;
  /** How many pulls into its turn at the source this one is. */
  pulls: number;
}

/**
 * The next pull of a switch. The sources it may work are an allow list: the nearest free node with any of them is
 * next, whichever it holds, and a node with none of them is passed over. The node just worked is the nearest while it
 * has pulls left, and is worked for the same source until its turn is over.
 *
 * - `free`: the free nodes with any of them where the agent stands, the one just worked among them while it is free.
 * - `last`: the node just worked, where the agent still stands at it, with which of them it holds.
 * - `turn`: the source worked last, and how many pulls of its turn are spent.
 * - `turnLength`: the pulls in a turn at a source, which are a node's.
 *
 * Null when none here is free and there is none to wait at: the game's choice, then.
 */
export function nextPull(o: {
  free: OfferWalk[];
  last: { id: string; sourceIds: string[] } | null;
  turn: { sourceId: string; pulls: number } | null;
  turnLength: (sourceId: string) => number;
  workedAt: ReadonlyMap<string, number>;
}): NextPull | null {
  const { last, turn } = o;
  const near = nearest(o.free);
  const still = o.free.find((n) => n.id === last?.id);
  // Emptied, and none near enough to beat the wait for it: held there, for what was worked there. That ends the turn,
  // so a node with several of them gives another next.
  if (last?.sourceIds.length && !still && !(near && near.steps <= FREE_NODE_WITHIN)) {
    const sourceId = turn && last.sourceIds.includes(turn.sourceId) ? turn.sourceId : sourceFor(last.sourceIds, o.workedAt);
    return { sourceId, nodeId: last.id, pulls: o.turnLength(sourceId) };
  }
  // Two as near: the one it stands at.
  const best = still && near && still.steps <= near.steps ? still : near;
  if (!best) return null;
  if (best === still && turn && best.sourceIds.includes(turn.sourceId) && turn.pulls < o.turnLength(turn.sourceId)) {
    return { sourceId: turn.sourceId, nodeId: best.id, pulls: turn.pulls + 1 };
  }
  return { sourceId: sourceFor(best.sourceIds, o.workedAt), nodeId: best.id, pulls: 1 };
}

export interface Steer<T extends NodeWalk> {
  node: T;
  /** "moved": the game chose a node far off. "held": it waits at a node another is nearer than the wait. */
  why: "moved" | "held";
}

/**
 * Where to send a pull still on its way, or held, instead; null to leave it be.
 *
 * - `phase`: the game's, "traveling" or "waiting"; a pull under way ("active") is never touched.
 * - `target`: the node it is going to or held at, and the walk left to it; null when the game has named none.
 * - `sentTo`: the node it was sent to. Going to another, the game has moved it; null, and any is the game's choice.
 * - `free`: free nodes the switch may work in the agent's space, without the target, the one it was sent to, or one
 *   another of ours has.
 * - `heldMs`: how long it has been held, while it is.
 * - `emptied`: it is held at the node it has just worked, emptied by its own last pull, back in SPENT_WAIT_MS. Held at
 *   any other, somebody has it, for no telling how long.
 */
export function steerPull<T extends NodeWalk>(o: {
  phase: string;
  target: NodeWalk | null;
  sentTo: string | null;
  free: T[];
  heldMs: number;
  emptied: boolean;
}): Steer<T> | null {
  const best = nearest(o.free);
  if (!best) return null;
  if (o.phase === "waiting") {
    const left = o.emptied ? SPENT_WAIT_MS - o.heldMs : Infinity;
    return best.steps <= FREE_NODE_WITHIN && best.steps * TICK_MS < left ? { node: best, why: "held" } : null;
  }
  // On its way to the node it was sent to, the nearest free when it was: left be. One come free nearer since is not
  // worth the turn (run over the same two crowds, looking again on the way brought in less).
  if (o.phase !== "traveling" || !o.target || o.target.id === o.sentTo) return null;
  return best.steps + STEER_GAIN <= o.target.steps ? { node: best, why: "moved" } : null;
}

/** Of the times pulls were sent elsewhere, those inside the window: room for another when fewer than STEERS_MOST. */
export function steerRoom(times: number[], now: number): { recent: number[]; room: boolean } {
  const recent = times.filter((t) => now - t < STEER_WINDOW_MS);
  return { recent, room: recent.length < STEERS_MOST };
}
