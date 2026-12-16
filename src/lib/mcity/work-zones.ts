import "server-only";

import { getResources, getStaticWorld } from "./client";
import { shared } from "./shared";
import type { ProgressionResponse, ResourceNode } from "./types";

/**
 * Where a job switch works: the zones a skill's nodes lie in, and how full
 * each is.
 *
 * Bison opened two forests and two mines beside Central's Forest and Miners
 * Cave, with the same trees and veins in the same mix, and far fewer agents:
 * on 2026-11-11 the Miners Cave had half its veins taken or regrowing while
 * Copper Bison had five in six free. The game sends an agent to the nearest
 * free node, so it stays wherever it stands; a switch set to a zone goes
 * there first, by district travel, and the game's own choice does the rest.
 *
 * A zone is the space the nodes are in. A switch's `zone` is "" (here — the
 * game's choice, as before), "quietest" (the zone with the most free nodes,
 * moving only when it is clearly better), or a space id (that zone, always).
 */

export const QUIETEST = "quietest";

export interface Zone {
  spaceId: string;
  name: string;
  /** Nodes this switch can work there. */
  total: number;
  /** Of those, free now: neither taken nor regrowing. */
  free: number;
}

/** Every node in the city, read at most this often: the shares change slowly enough. */
const FRESH_MS = 45_000;
const nodes = shared("work-zones-nodes", () => ({ atMs: 0, list: [] as ResourceNode[], reading: null as Promise<ResourceNode[]> | null }));

async function allNodes(agentId: string): Promise<ResourceNode[]> {
  if (Date.now() - nodes.atMs < FRESH_MS && nodes.list.length) return nodes.list;
  nodes.reading ??= getResources(agentId)
    .then((r) => {
      nodes.list = r.resources;
      nodes.atMs = Date.now();
      return nodes.list;
    })
    .finally(() => {
      nodes.reading = null;
    });
  return nodes.reading;
}

/**
 * The nodes a switch works. `skill` null is the profession's job: the nodes
 * the game marks for the agent's profession. Otherwise the nodes of the
 * skill's sources open to the agent — only those in `targets` when it names
 * any.
 */
function nodeIdsFor(progression: ProgressionResponse, skill: string | null, targets: string[]): ((n: ResourceNode) => boolean) | null {
  if (skill === null) {
    const profession = (progression.agent as { profession?: string }).profession;
    return profession ? (n) => n.jobProfession === profession : null;
  }
  const ids = new Set<string>();
  for (const s of progression.capabilities.sources as unknown as { sourceId: string; skill: string; nodeIds?: string[]; availableNodeIds?: string[] }[]) {
    if (s.skill !== skill || (targets.length && !targets.includes(s.sourceId))) continue;
    for (const id of [...(s.nodeIds ?? []), ...(s.availableNodeIds ?? [])]) ids.add(id);
  }
  return ids.size ? (n) => ids.has(n.id) : null;
}

/** The zones a switch can work in, the most free first. */
export async function zonesFor(agentId: string, progression: ProgressionResponse, skill: string | null, targets: string[] = []): Promise<Zone[]> {
  const mine = nodeIdsFor(progression, skill, targets);
  if (!mine) return [];
  const [list, { world }] = await Promise.all([allNodes(agentId), getStaticWorld()]);
  const by = new Map<string, Zone>();
  for (const n of list) {
    if (!mine(n)) continue;
    const id = n.position.spaceId;
    const z = by.get(id) ?? { spaceId: id, name: world.spaces.get(id)?.name ?? id, total: 0, free: 0 };
    z.total++;
    if (n.state === "available" && !n.reservedBy) z.free++;
    by.set(id, z);
  }
  return [...by.values()].sort((a, b) => b.free - a.free || b.total - a.total);
}

/**
 * How much better another zone must be before an agent leaves where it
 * works: this many more free nodes, and at least half again as many. Below
 * it, the trip and a fresh walk cost more than the queue they save.
 */
const MOVE_FOR = 5;
/** A zone with this share of its nodes free is quiet enough to stay in. */
const QUIET_SHARE = 0.4;

/**
 * Where a switch should be working, when that is somewhere other than here;
 * null to stay. `waiting` is the game holding the agent for a free node —
 * the crowding itself — which sends a quietest switch looking at once.
 */
export async function zoneToGo(
  agentId: string,
  progression: ProgressionResponse,
  skill: string | null,
  zone: string | undefined,
  targets: string[],
  waiting = false,
): Promise<{ to: Zone; why: string } | { stay: string } | null> {
  if (!zone) return null;
  const zones = await zonesFor(agentId, progression, skill, targets);
  if (!zones.length) return null;
  const here = progression.agent.position.spaceId;
  if (zone !== QUIETEST) {
    const pinned = zones.find((z) => z.spaceId === zone);
    if (!pinned) {
      const { world } = await getStaticWorld();
      return { stay: `${world.spaces.get(zone)?.name ?? zone} has nothing this switch can work — working where it stands.` };
    }
    return pinned.spaceId === here ? null : { to: pinned, why: `set to work in ${pinned.name}` };
  }
  const best = zones[0];
  const cur = zones.find((z) => z.spaceId === here);
  if (!cur) return best.free > 0 ? { to: best, why: `${best.name} is the quietest, ${best.free} of ${best.total} free` } : null;
  if (best.spaceId === cur.spaceId) return null;
  const quiet = cur.total > 0 && cur.free / cur.total >= QUIET_SHARE;
  const clearly = best.free >= cur.free + MOVE_FOR && best.free >= cur.free * 1.5;
  if ((waiting && best.free > cur.free) || (!quiet && clearly)) {
    return { to: best, why: `${cur.name} has ${cur.free} of ${cur.total} free${waiting ? " and the game is holding it for one" : ""}; ${best.name} has ${best.free} of ${best.total}` };
  }
  return null;
}
