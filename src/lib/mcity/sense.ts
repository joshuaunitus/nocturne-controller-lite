import type { SpaceDef } from "./types";

/**
 * Whether what the game says still means what this app takes it to mean.
 *
 * Only what acting on it would go wrong by: places as whole tiles inside a map
 * that has ground, a bag as item and count, the lists the switches choose from.
 * A field that is new, or one no switch reads, is no problem here. Checked
 * against every agent of the live game on 2026-12-03 with nothing found.
 *
 * Plain checks, no state: safety-stop.ts keeps what they find.
 */

export interface Problem {
  /** Names the kind of problem, for "carry on anyway" to remember. */
  code: string;
  /** In words, as the pages say it. */
  text: string;
  /** "map": places and ground — eating and healing need neither. "agent": the agent itself. */
  about: "map" | "agent";
}

export type AgentRead = "context" | "inventory" | "needs" | "progression";

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => !!v && typeof v === "object" && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const agentProblem = (code: string, text: string): Problem => ({ code, text, about: "agent" });
const mapProblem = (code: string, text: string): Problem => ({ code, text, about: "map" });

/** A place nobody's map has: an agent's own room (`agent-room:<id>`), or any made for someone. */
const isPrivate = (spaceId: string) => spaceId.includes(":");

/** A read of one agent. `spaces` is the world as last read; without it, only the place's own form is looked at. */
export function readProblems(read: AgentRead, value: unknown, spaces: ReadonlyMap<string, SpaceDef> | null): Problem[] {
  if (!isObject(value) || !isObject(value.agent)) return [agentProblem("agent.gone", "its answers about an agent have a new form")];
  const out: Problem[] = [];
  const a = value.agent;

  const p = a.position;
  if (!isObject(p) || typeof p.spaceId !== "string" || !isNumber(p.x) || !isNumber(p.y)) {
    out.push(mapProblem("place.form", "where agents stand is said in a new way"));
  } else if (!isPrivate(p.spaceId)) {
    if (!Number.isInteger(p.x) || !Number.isInteger(p.y)) out.push(mapProblem("place.between", "agents stand between tiles"));
    const space = spaces?.get(p.spaceId);
    if (spaces && !space) out.push(mapProblem("place.unknown", `an agent is in a place no map has (${p.spaceId})`));
    else if (space && (p.x < 0 || p.y < 0 || p.x >= space.width || p.y >= space.height)) {
      out.push(mapProblem("place.outside", `an agent stands outside the map of ${space.name}`));
    }
  }
  // Without these an agent at work looks idle, and one locked in an event looks free.
  if (!("activeAction" in a) || !("activeModule" in a)) out.push(agentProblem("agent.doing", "what an agent is doing is no longer said"));

  if (read === "inventory" && !(isObject(value.inventory) && Object.values(value.inventory).every(isNumber))) {
    out.push(agentProblem("agent.bag", "what an agent carries is said in a new way"));
  }
  if (read === "needs" && !(isObject(value.hunger) && isNumber(value.hunger.value))) {
    out.push(agentProblem("agent.hunger", "how hungry an agent is, is said in a new way"));
  }
  if (read === "progression") {
    const c = value.capabilities;
    const lists = ["consumableItemIds", "recipes", "sources"];
    if (!isObject(c) || !isNumber(c.health) || !isNumber(c.maxHealth) || !lists.every((k) => Array.isArray(c[k])) || !isObject(value.skills)) {
      out.push(agentProblem("agent.can", "what an agent can do is said in a new way"));
    }
  }
  return out;
}

/** A map or two drawn wrong is the game's slip; this share of them is a new way of sending the world. */
const WRONG_SHARE = 0.25;

/** The world file, as the game sends it, before anything is built from it. */
export function worldProblems(file: unknown): Problem[] {
  const w = isObject(file) ? file.staticWorld : null;
  if (!isObject(w) || !Array.isArray(w.spaces) || !w.spaces.length) return [mapProblem("world.maps", "the world file has no maps in it")];
  const out: Problem[] = [];

  const cells = isObject(w.cells);
  const wrong = (w.spaces as unknown[]).filter((s) => {
    if (!isObject(s) || typeof s.id !== "string" || !isNumber(s.width) || !isNumber(s.height)) return true;
    if (cells) return false; // The old form, one entry a tile.
    const g = isObject(w.grids) ? w.grids[s.id] : null;
    if (!isObject(g) || !Array.isArray(g.cells) || !Array.isArray(g.cellPalette)) return true;
    const palette = g.cellPalette as Loose[];
    let tiles = 0;
    let open = 0;
    for (const run of g.cells as unknown[]) {
      const [kind, n] = Array.isArray(run) ? (run as unknown[]) : [];
      if (!isNumber(kind) || !isNumber(n)) return true;
      tiles += n;
      if (palette[kind]?.traversability === "walkable") open += n;
    }
    return tiles !== s.width * s.height || !open;
  });
  if (wrong.length > w.spaces.length * WRONG_SHARE) out.push(mapProblem("world.ground", "the ground of its maps is sent in a new way"));

  // A row or two gone wrong is let pass here too.
  const most = (rows: unknown, ok: (r: Loose) => boolean) =>
    Array.isArray(rows) && rows.length > 0 && rows.filter((r) => isObject(r) && ok(r)).length >= rows.length * (1 - WRONG_SHARE);
  if (!most(w.areas, (r) => isObject(r.anchor) && isNumber(r.anchor.x))) out.push(mapProblem("world.places", "where its places are is said in a new way"));

  const c = w.gameContent;
  if (!isObject(c) || !["items", "recipes", "sources"].every((k) => most(c[k], (r) => typeof r.id === "string"))) out.push(agentProblem("world.content", "its list of items, recipes or sources has a new form"));
  return out;
}
