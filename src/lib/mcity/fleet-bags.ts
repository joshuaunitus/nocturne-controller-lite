import "server-only";

import { getInventory, getStaticWorld } from "./client";
import { controllableAgentIds, inControl } from "./control";
import { craftJobFor } from "./craft-queue";
import { resolveAgentName } from "./agent-names";
import { bookPages, type BookPage } from "./item-info";
import { itemIcons, type ItemIcon } from "./item-icons";
import { lastBag } from "./itemlog";
import { liveAgent } from "./livefeed";
import { shared } from "./shared";
import type { RecipeDef } from "./types";
import { titleCase } from "@/lib/text";

/**
 * What each of our agents carries, for the Inventory tab's look across bags:
 * who else holds the item picked and how many, and every item any of them
 * holds, to find a thing whichever bag it is in.
 *
 * A bag read in the last half minute is taken as it is: the item log keeps the
 * latest read of each (itemlog.ts), and an agent at work is read every few
 * seconds anyway. So a look costs a read only for the agents nobody has looked
 * at lately. Bag reads are public: no key and no lease.
 */

export interface FleetAgent {
  id: string;
  name: string;
  /** Under this server's control now: it can open an offer, or accept one, from here. */
  inControl: boolean;
  /** When its bag was read; null when it never was. */
  atMs: number | null;
  /** Item id → how many, crystal included. Empty when it could not be read. */
  items: Record<string, number>;
  /** Why its bag could not be read now, when it could not; `items` is then the last read, if any. */
  error?: string;
  /** What its crafting uses now (the inputs of the craft under way): never asked of it as a one-piece price. */
  busy: string[];
}

export interface FleetItem {
  name: string;
  icon: ItemIcon | null;
  category: string;
  /** Can go in a trade: not bound to its owner, and not dormant (agent-trades.ts asks the same). */
  tradable: boolean;
  /** A tool: the game will not hand one to an agent already holding that tool (docs, agent trades). */
  tool: boolean;
  /** The most one bag may hold (gear and tools: one); null for no limit. */
  max: number | null;
  /**
   * Fit to ask for as the one-piece price of a goods-for-goods send: a plain material or trade good with no limit to a
   * bag — never food, medicine, gear, a tool or a quest item, which the paying agent may need.
   */
  token: boolean;
  /** Its page in the recipe book: the recipe that makes it, or where it is gathered; null for neither (item-info.ts). */
  book: BookPage | null;
}

/** What a one-piece price is taken from. */
const TOKEN_KINDS = new Set(["raw_resource", "processed_material", "trade_good"]);

export interface FleetBags {
  agents: FleetAgent[];
  /** Every item any of them holds, crystal included. */
  items: Record<string, FleetItem>;
  readAtMs: number;
}

/** A bag read this recently is used as it is. */
const FRESH_MS = 30_000;
/** One look shared by every tab asking within this long. */
const SHARED_MS = 4_000;

const held = shared("fleet-bags", () => ({ last: null as FleetBags | null, inflight: null as Promise<FleetBags> | null }));

/** Our agents' bags. `fresh`: agents to read again whatever the age of their last read (the two sides of a send). */
export async function readFleetBags(fresh: string[] = []): Promise<FleetBags> {
  const last = held.last;
  if (!fresh.length && last && Date.now() - last.readAtMs < SHARED_MS) return last;
  if (!fresh.length && held.inflight) return held.inflight;
  const read = readAll(new Set(fresh)).then((b) => (held.last = b));
  if (!fresh.length) {
    held.inflight = read.finally(() => {
      held.inflight = null;
    });
  }
  return read;
}

/**
 * The inputs of what an agent is crafting now: the game's craft under way, as the live feed has it
 * ("craft:<recipeId>"), and the craft job feeding it orders. An agent making Cipher Wafers paid for a send with an
 * Access Fragment the next batch wanted (2026-12-11).
 */
async function busyWith(id: string, recipes: Map<string, RecipeDef>): Promise<string[]> {
  const making = new Set<string>();
  const activity = liveAgent(id)?.activity ?? "";
  if (activity.startsWith("craft:")) making.add(activity.slice("craft:".length));
  const job = await craftJobFor(id).catch(() => null);
  if (job?.status === "running") making.add(job.recipeId);
  return [...new Set([...making].flatMap((r) => recipes.get(r)?.inputs.map((i) => i.itemId) ?? []))];
}

async function readAll(fresh: Set<string>): Promise<FleetBags> {
  const [ids, { content, index }] = await Promise.all([controllableAgentIds().catch(() => [] as string[]), getStaticWorld()]);
  const agents = await Promise.all(
    ids.map(async (id): Promise<FleetAgent> => {
      const [name, busy] = await Promise.all([
        resolveAgentName(id).then(
          (n) => n.name,
          () => id,
        ),
        busyWith(id, index.recipes),
      ]);
      const kept = lastBag(id);
      if (kept && !fresh.has(id) && Date.now() - kept.atMs < FRESH_MS) {
        return { id, name, inControl: inControl(id), atMs: kept.atMs, items: kept.items, busy };
      }
      try {
        const r = await getInventory(id);
        return { id, name, inControl: inControl(id), atMs: Date.now(), items: r.inventory, busy };
      } catch (err) {
        // Off the map, most likely: what it held when last seen, with when.
        return {
          id,
          name,
          inControl: inControl(id),
          atMs: kept?.atMs ?? null,
          items: kept?.items ?? {},
          error: err instanceof Error ? err.message : "Its bag could not be read.",
          busy,
        };
      }
    }),
  );

  const icons = itemIcons(content.items);
  const pages = bookPages(content);
  const items: Record<string, FleetItem> = {};
  for (const a of agents) {
    for (const [id, n] of Object.entries(a.items)) {
      if (n <= 0 || items[id]) continue;
      const def = index.items.get(id);
      const tradable = id === "crystal" || (!!def && !def.bound && !def.dormant);
      items[id] = {
        name: def?.name ?? titleCase(id),
        icon: icons.get(id) ?? null,
        category: def?.category ?? "unknown",
        tradable,
        tool: !!def?.tool,
        max: typeof def?.maxQuantity === "number" ? def.maxQuantity : null,
        token: tradable && !!def && TOKEN_KINDS.has(def.category) && !def.tool && !def.equipment && def.maxQuantity == null,
        book: pages.get(id) ?? null,
      };
    }
  }
  return {
    agents: agents.sort((a, b) => a.name.localeCompare(b.name)),
    items,
    readAtMs: Date.now(),
  };
}
