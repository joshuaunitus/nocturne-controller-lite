import "server-only";

import { getInventory, getMerchants, getProgression, getStaticWorld, type WorldGeometry } from "./client";
import { itemIcons, type ItemIcon } from "./item-icons";
import { getItemLog, getTradeMarks, type ItemChange, type ItemLogEntry, type TradeMark } from "./itemlog";
import { bestSeller, merchantTieRank, nearTo } from "./merchant-choice";
import { netEach } from "./sale-fee";
import type { EquipmentDef, GameContent, Position } from "./types";
import { titleCase } from "@/lib/text";

/**
 * Everything worth knowing about what is in the bag.
 *
 * The bag used to be a list of names and counts, which says nothing about
 * what any of it is for. A violet herb is half an Aegis Reagent — the salve
 * line agents heal with — and the other half is a ceramic fragment
 * from a scavenging heap; none of that was findable without stumbling on it.
 * So each item carries what it is used in (with what else each recipe needs
 * and where that comes from), where it comes from itself, what it does when
 * used, and what a merchant pays for it.
 *
 * Kept off the six-second snapshot: it walks every recipe in the game and
 * reads the merchants, which the Inventory tab asks for on its own.
 */



export type { ItemIcon };

export interface ItemRef {
  id: string;
  name: string;
  icon: ItemIcon | null;
}

export interface RecipeUse {
  recipeId: string;
  name: string;
  skill: string;
  requiredLevel: number;
  /** The agent's level in the recipe's skill. */
  level: number;
  workstation: string | null;
  outputs: (ItemRef & { quantity: number })[];
  inputs: (ItemRef & {
    need: number;
    have: number;
    /** Where an input comes from, in words — for the ones not yet in hand. */
    from: string[];
  })[];
  /** Batches the bag covers now, ignoring level. */
  batches: number;
}

/** A piece of gear's numbers, as the game gives them. */
export interface GearStats {
  attack: number;
  defence: number;
  ranged: number;
  vitality: number;
}
const statsOf = (e: EquipmentDef): GearStats => ({ attack: e.attack, defence: e.defence, ranged: e.ranged, vitality: e.vitality });

/** The gear slots in the order shown. Slots come from the game's items, so one it adds later shows too, after these. */
export const SLOT_ORDER = ["weapon", "head", "body", "legs", "hands", "feet", "utility", "ammunition"];
export const bySlot = (a: string, b: string): number => {
  const ai = SLOT_ORDER.indexOf(a);
  const bi = SLOT_ORDER.indexOf(b);
  return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi) || a.localeCompare(b);
};

/** A slot, and what is worn in it. */
export interface WornSlot {
  slot: string;
  item: ItemRef | null;
  stats: GearStats | null;
  /** The worn item's page in the recipe book, if it has one. */
  book: BookPage | null;
}

/**
 * An item's page in the Crafting tab's recipe book: the recipe that makes it, where it is gathered (a rare find
 * too), or the quest that gives it (a quest paper or quest currency, which nothing else gives). An item with more
 * than one opens on its recipe, then where it is gathered, as the book does (RecipeBook's ask, recipe-book.ts: a
 * recipe's first output is what it makes; sources' outputs and rare outputs are gathered; quest rewards other than
 * crystal are quest rewards). Crystal has none; nor have the cosmetics, which nothing in the content gives.
 */
export type BookPage = "crafted" | "gathered" | "quest";

const pagesOf = new WeakMap<GameContent, Map<string, BookPage>>();

/** Every item's page in the recipe book, worked out once for each version of the game's content. */
export function bookPages(content: GameContent): Map<string, BookPage> {
  let pages = pagesOf.get(content);
  if (pages) return pages;
  pages = new Map();
  for (const q of content.quests) for (const r of q.rewards) pages.set(r.itemId, "quest");
  for (const s of content.sources) {
    for (const o of s.outputs) pages.set(o.itemId, "gathered");
    for (const r of s.rareOutputs) for (const o of r.outputs) pages.set(o.itemId, "gathered");
  }
  for (const r of content.recipes) if (r.outputs[0]) pages.set(r.outputs[0].itemId, "crafted");
  pages.delete("crystal");
  pagesOf.set(content, pages);
  return pages;
}

export interface ItemInfo extends ItemRef {
  category: string;
  quantity: number;
  /** One line each: "Restores 24 health", "Fishing +10% work". */
  effects: string[];
  /** A press that uses it, when it can be used on its own. */
  use: { label: string; action: Record<string, unknown>; blockedReason: string | null } | null;
  /** What eating or using it gives back, for food and medicine: the game's numbers. */
  consume: { health: number; hunger: number } | null;
  /** A tool's bonuses, the level it starts working at, and the agent's. */
  tool: { skill: string; workPercent: number; yieldPercent: number; wearPercent: number; requiredLevel: number; level: number } | null;
  usedIn: RecipeUse[];
  /** Where more comes from: gathering sources and recipes. */
  comesFrom: string[];
  /** The best a merchant pays, per unit, after the depot's fee on a sale (sale-fee.ts), or null when nobody buys it. */
  sellsFor: { perUnit: number; merchant: string } | null;
  /** Its page in the recipe book: the recipe that makes it, or where it is gathered; null for neither. */
  book: BookPage | null;
  /**
   * Gear: the slot it goes in, what wearing it asks, and whether the game will
   * put it on right now. Crafting a piece and wearing it are separate gates —
   * a crafter can make gear its own Defence cannot yet carry.
   */
  equip: {
    slot: string;
    skill: string;
    requiredLevel: number;
    level: number;
    stats: GearStats;
    action: Record<string, unknown>;
    /** Null when the game would equip it now. */
    blockedReason: string | null;
  } | null;
}


/** The game's word, on a recipe, that the agent already carries — or wears — as many of its output as it may. */
export const LIMIT_REACHED = "output quantity limit reached";

/**
 * How many of each item the agent wears. The game counts a worn piece against the carry limit: an agent in six Alloy
 * pieces with none in the bag was told "output quantity limit reached" for all six (2026-12-12).
 */
export function wornCounts(equipped: Record<string, string> | undefined): Map<string, number> {
  const worn = new Map<string, number>();
  for (const id of Object.values(equipped ?? {})) if (id) worn.set(id, (worn.get(id) ?? 0) + 1);
  return worn;
}

/** The bag, each item with what it is for; and every gear slot with what is worn in it. */
export async function buildItemInfo(agentId: string): Promise<{ items: ItemInfo[]; worn: WornSlot[] }> {
  const [{ content, index, world }, inventory, progression, merchants] = await Promise.all([
    getStaticWorld(),
    getInventory(agentId),
    getProgression(agentId),
    getMerchants().catch(() => ({ merchants: [] })),
  ]);

  const held = inventory.inventory;
  const icons = itemIcons(content.items);
  const ref = (id: string): ItemRef => ({
    id,
    name: index.items.get(id)?.name ?? titleCase(id),
    icon: icons.get(id) ?? null,
  });
  const levelIn = (skill: string) => progression.skills[skill]?.level ?? 0;
  // Gear and tools are carried one at a time: holding one, in the bag or worn, the game makes no more.
  const wornOf = wornCounts(progression.capabilities.equippedItems);
  const roomFor = (id: string | undefined, per: number) => {
    const limit = id ? index.items.get(id)?.maxQuantity : null;
    return typeof limit === "number" ? Math.max(0, Math.floor((limit - (held[id!] ?? 0) - (wornOf.get(id!) ?? 0)) / Math.max(1, per))) : Infinity;
  };
  const equippable = new Set(progression.capabilities.equippableItemIds);
  const pages = bookPages(content);

  // Who makes what, and who uses what — built once per read.
  const usedBy = new Map<string, GameContent["recipes"]>();
  const madeBy = new Map<string, GameContent["recipes"]>();
  for (const r of content.recipes) {
    for (const i of r.inputs) usedBy.set(i.itemId, [...(usedBy.get(i.itemId) ?? []), r]);
    for (const o of r.outputs) madeBy.set(o.itemId, [...(madeBy.get(o.itemId) ?? []), r]);
  }
  const gatheredFrom = new Map<string, GameContent["sources"]>();
  for (const s of content.sources) {
    for (const o of s.outputs) gatheredFrom.set(o.itemId, [...(gatheredFrom.get(o.itemId) ?? []), s]);
  }
  const whereFrom = (id: string): string[] => [
    ...(gatheredFrom.get(id) ?? [])
      .sort((a, b) => a.requiredLevel - b.requiredLevel)
      .map((s) => `${s.name} — ${titleCase(s.skill)} ${s.requiredLevel}`),
    ...(madeBy.get(id) ?? [])
      .sort((a, b) => a.requiredLevel - b.requiredLevel)
      .map((r) => `${r.name} — ${titleCase(r.skill)} ${r.requiredLevel}`),
  ];

  // The best crystal a merchant pays for one of each item.
  // At the same price, the merchant the sell switch would go to.
  const bestSale = new Map<string, { perUnit: number; merchant: string }>();
  const saleRank = new Map<string, number>();
  const near = nearTo(world, progression.agent.position.spaceId);
  for (const m of merchants.merchants) {
    if (m.offer.paysItemId !== "crystal") continue;
    const perUnit = m.offer.paysQuantity / Math.max(1, m.offer.acceptsQuantity);
    const rank = merchantTieRank(m, near);
    const was = bestSale.get(m.offer.acceptsItemId);
    if (!was || perUnit > was.perUnit || (perUnit === was.perUnit && rank < (saleRank.get(m.offer.acceptsItemId) ?? Infinity))) {
      bestSale.set(m.offer.acceptsItemId, { perUnit, merchant: m.name });
      saleRank.set(m.offer.acceptsItemId, rank);
    }
  }

  const { health, maxHealth } = progression.vitals;

  const on = progression.capabilities.equippedItems ?? {};
  const slots = new Set([...content.items.flatMap((i) => (i.equipment?.slot ? [i.equipment.slot] : [])), ...Object.keys(on)]);
  const worn: WornSlot[] = [...slots].sort(bySlot).map((slot) => {
    const id = on[slot];
    const e = id ? index.items.get(id)?.equipment : null;
    return { slot, item: id ? ref(id) : null, stats: e ? statsOf(e) : null, book: id ? (pages.get(id) ?? null) : null };
  });

  const items = Object.entries(held)
    .filter(([id, quantity]) => quantity > 0 && id !== "crystal")
    .map(([id, quantity]) => {
      const def = index.items.get(id);
      const effects: string[] = [];
      let use: ItemInfo["use"] = null;

      const heal = def?.consumable?.healthRestore ?? 0;
      const food = def?.consumable?.hungerRestore ?? 0;
      if (heal > 0) {
        effects.push(`Restores ${heal} health`);
        use = {
          label: "Use",
          action: { kind: "use_item", itemId: id },
          blockedReason: health >= maxHealth ? "Already at full health" : null,
        };
      }
      if (food > 0) effects.push(`Takes ${food} off hunger — eaten from the Pad`);
      if (def?.tool) {
        const t = def.tool;
        const level = levelIn(t.skill);
        effects.push(
          `${titleCase(t.skill)} tool: +${t.workBonusPercent}% work, +${Math.round(t.outputBonusBasisPoints / 100)}% yield, ${
            Math.round(t.wearChanceBasisPoints) / 100
          }% wear a use`,
        );
        if (level < t.requiredLevel) {
          effects.push(`Inactive until ${titleCase(t.skill)} ${t.requiredLevel} — at ${level}`);
        }
      }
      if (def?.equipment) {
        const e = def.equipment;
        const stats = (["attack", "defence", "ranged", "vitality"] as const)
          .filter((k) => e[k] > 0)
          .map((k) => `${titleCase(k)} +${e[k]}`);
        effects.push(
          `${titleCase(e.slot)}${stats.length ? `: ${stats.join(", ")}` : ""} — ${titleCase(e.skill)} ${e.requiredLevel}`,
        );
      }

      const usedIn: RecipeUse[] = (usedBy.get(id) ?? []).map((r) => {
        const inputs = r.inputs.map((i) => ({
          ...ref(i.itemId),
          need: i.quantity,
          have: held[i.itemId] ?? 0,
          from: (held[i.itemId] ?? 0) >= i.quantity ? [] : whereFrom(i.itemId).slice(0, 3),
        }));
        return {
          recipeId: r.id,
          name: r.name,
          skill: r.skill,
          requiredLevel: r.requiredLevel,
          level: levelIn(r.skill),
          workstation: r.workstationType,
          outputs: r.outputs.map((o) => ({ ...ref(o.itemId), quantity: o.quantity })),
          inputs,
          batches: Math.min(
            ...inputs.map((i) => Math.floor(i.have / Math.max(1, i.need))),
            roomFor(r.outputs[0]?.itemId, r.outputs[0]?.quantity ?? 1),
          ),
        };
      });
      // What can be made now first, then what is nearest in level.
      usedIn.sort(
        (a, b) =>
          Number(b.level >= b.requiredLevel && b.batches > 0) -
            Number(a.level >= a.requiredLevel && a.batches > 0) ||
          Number(b.level >= b.requiredLevel) - Number(a.level >= a.requiredLevel) ||
          a.requiredLevel - b.requiredLevel ||
          a.name.localeCompare(b.name),
      );

      return {
        ...ref(id),
        category: def?.category ?? "unknown",
        quantity,
        effects,
        use,
        consume: heal > 0 || food > 0 ? { health: heal, hunger: food } : null,
        tool: def?.tool
          ? {
              skill: def.tool.skill,
              workPercent: def.tool.workBonusPercent,
              yieldPercent: Math.round(def.tool.outputBonusBasisPoints / 100),
              wearPercent: Math.round(def.tool.wearChanceBasisPoints) / 100,
              requiredLevel: def.tool.requiredLevel,
              level: levelIn(def.tool.skill),
            }
          : null,
        usedIn,
        comesFrom: whereFrom(id),
        sellsFor: bestSale.has(id) ? { ...bestSale.get(id)!, perUnit: netEach(bestSale.get(id)!.perUnit) } : null,
        book: pages.get(id) ?? null,
        equip: def?.equipment
          ? (() => {
              const e = def.equipment;
              const level = levelIn(e.skill);
              return {
                slot: e.slot,
                skill: e.skill,
                requiredLevel: e.requiredLevel,
                level,
                stats: statsOf(e),
                action: { kind: "equip", itemId: id },
                // The game's own list is the gate; the level is the likely
                // reason it says no, so that is what is named.
                blockedReason: equippable.has(id)
                  ? null
                  : level < e.requiredLevel
                    ? `Needs ${titleCase(e.skill)} ${e.requiredLevel} — you are ${level}`
                    : "The game will not equip it right now",
              };
            })()
          : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return { items, worn };
}

/** A tool the agent carries, keeps, or can make — and what making one takes. */
export interface ToolInfo extends ItemRef {
  skill: string;
  workBonusPercent: number;
  yieldPercent: number;
  /** Chance a use breaks it, in percent. */
  wearPercent: number;
  /** The skill level it starts working at, and the agent's. */
  requiredLevel: number;
  level: number;
  held: boolean;
  /** Its keep switch is on. */
  kept: boolean;
  recipe: {
    id: string;
    name: string;
    skill: string;
    requiredLevel: number;
    level: number;
    workstation: string | null;
    inputs: (ItemRef & { need: number; have: number })[];
    /** Batches the bag covers, 0 when short. */
    batches: number;
    /** Why the game will not make it now, when it will not. */
    blockedReason: string | null;
  } | null;
  /** A merchant who sells it, when one does: Keep buys there when it cannot craft. */
  buy: { merchant: string; price: number; spaceId: string } | null;
  /** Kept and gone: the helper asked for one (Keep tool's helpers), how, and since when. Set by the items route. */
  asked?: { helperName: string; how: "spare" | "queue" | "trip"; sinceMs: number } | null;
}

/** A merchant selling a tool for crystal. Shared with the Keep rule, which buys from it. */
export interface ToolOffer {
  merchantName: string;
  /** What the trade sends: crystal, in this many. */
  itemId: string;
  quantity: number;
  spaceId: string;
}

/** Each tool's seller: at about the least price, the one soonest reached from where the agent stands (see merchant-choice.ts). */
export async function toolOffers(world: WorldGeometry | null, from: Position | null = null): Promise<Map<string, ToolOffer>> {
  const { merchants } = await getMerchants().catch(() => ({ merchants: [] as Awaited<ReturnType<typeof getMerchants>>["merchants"] }));
  const out = new Map<string, ToolOffer>();
  const sellers = merchants.filter((m) => m.offer.acceptsItemId === "crystal" && m.offer.paysQuantity >= 1);
  for (const itemId of new Set(sellers.map((m) => m.offer.paysItemId))) {
    const m = bestSeller(sellers.filter((x) => x.offer.paysItemId === itemId), (x) => x.trade.minQuantity, world, from);
    if (!m) continue;
    out.set(itemId, {
      merchantName: m.trade.merchantName,
      itemId: m.trade.itemId,
      quantity: m.trade.minQuantity,
      spaceId: (m as { position?: { spaceId?: string } }).position?.spaceId ?? "",
    });
  }
  return out;
}

/**
 * Tools, for the keep-one switches: every tool in the bag or already kept,
 * and every one the agent's level lets it make. A tool is one to a bag and
 * breaks at random, so what matters is whether one is carried and whether
 * another can be made.
 */
/**
 * The tools for the Inventory tab: those carried or kept, and those it could make or buy — and, with Keep tool's
 * helpers chosen (`usable`), every tool it is level to work with that a recipe makes, as a helper may make one it cannot.
 */
export async function buildToolInfo(agentId: string, kept: string[], { usable = false }: { usable?: boolean } = {}): Promise<ToolInfo[]> {
  const [{ content, index, world: sw }, inventory, progression] = await Promise.all([
    getStaticWorld(),
    getInventory(agentId),
    getProgression(agentId),
  ]);
  const offers = await toolOffers(sw, progression.agent.position);
  const held = inventory.inventory;
  const icons = itemIcons(content.items);
  const ref = (id: string): ItemRef => ({
    id,
    name: index.items.get(id)?.name ?? titleCase(id),
    icon: icons.get(id) ?? null,
  });
  const levelIn = (skill: string) => progression.skills[skill]?.level ?? 0;
  // Gear and tools are carried one at a time: holding one, in the bag or worn, the game makes no more.
  const wornOf = wornCounts(progression.capabilities.equippedItems);
  const roomFor = (id: string | undefined, per: number) => {
    const limit = id ? index.items.get(id)?.maxQuantity : null;
    return typeof limit === "number" ? Math.max(0, Math.floor((limit - (held[id!] ?? 0) - (wornOf.get(id!) ?? 0)) / Math.max(1, per))) : Infinity;
  };
  const rows = new Map(progression.capabilities.recipes.map((r) => [r.recipeId, r]));
  const spaceName = (id: string) => sw.spaces.get(id)?.name ?? titleCase(id);

  const out: ToolInfo[] = [];
  for (const def of content.items) {
    const t = def.tool;
    if (!t) continue;
    const recipe = content.recipes.find((r) => r.outputs.some((o) => o.itemId === def.id)) ?? null;
    const has = (held[def.id] ?? 0) > 0;
    const keeping = kept.includes(def.id);
    const canMake = recipe !== null && levelIn(recipe.skill) >= recipe.requiredLevel;
    // On sale, and one this agent's level can use: worth keeping even when it
    // cannot be made.
    const offer = offers.get(def.id);
    const canBuy = !!offer && levelIn(t.skill) >= t.requiredLevel;
    const byHelper = usable && recipe !== null && levelIn(t.skill) >= t.requiredLevel;
    if (!has && !keeping && !canMake && !canBuy && !byHelper) continue;

    const inputs = (recipe?.inputs ?? []).map((i) => ({ ...ref(i.itemId), need: i.quantity, have: held[i.itemId] ?? 0 }));
    const batches = inputs.length
      ? Math.min(...inputs.map((i) => Math.floor(i.have / Math.max(1, i.need))), roomFor(def.id, recipe?.outputs[0]?.quantity ?? 1))
      : 0;
    const row = recipe ? rows.get(recipe.id) : undefined;
    out.push({
      ...ref(def.id),
      skill: t.skill,
      workBonusPercent: t.workBonusPercent,
      yieldPercent: Math.round(t.outputBonusBasisPoints / 100),
      wearPercent: t.wearChanceBasisPoints / 100,
      requiredLevel: t.requiredLevel,
      level: levelIn(t.skill),
      held: has,
      kept: keeping,
      recipe: recipe
        ? {
            id: recipe.id,
            name: recipe.name,
            skill: recipe.skill,
            requiredLevel: recipe.requiredLevel,
            level: levelIn(recipe.skill),
            workstation: recipe.workstationType,
            inputs,
            batches,
            blockedReason: !canMake
              ? `Needs ${titleCase(recipe.skill)} ${recipe.requiredLevel}`
              : row?.failureReason ?? (batches < 1 ? "Short of materials" : null),
          }
        : null,
      buy: offer ? { merchant: offer.merchantName, price: offer.quantity, spaceId: spaceName(offer.spaceId) } : null,
    });
  }
  return out.sort((a, b) => a.skill.localeCompare(b.skill) || a.requiredLevel - b.requiredLevel);
}

/** One line of the item log, named and pictured, with what it most likely was. */
export interface ItemLogLine {
  /** Its own within the log: a read with a trade in it gives a line for the trade and one for the rest. */
  key: string;
  atMs: number;
  firstAtMs: number;
  /** "Gathered", "Crafted", "Sold" — read off the change's shape; "Traded" for a trade seen done. */
  label: string;
  /** A trade: the other agent's name. */
  with?: string;
  /** Which way things went, for the colour and the In/Out filter. */
  direction: "in" | "out" | "both";
  away: boolean;
  changes: (ItemRef & { delta: number; total: number })[];
}

/**
 * The item log, with each entry named. The game says what changed, not why,
 * so the why is read off the shape: items out and crystal in is a sale;
 * crystal out and items in, a purchase; items out and other items in, a
 * craft; one thing gone that breaks, a tool; one thing gone that heals or
 * feeds, used. A contract's hand-in reads as a sale or a craft — close enough,
 * and the Trade tab's log has it by name. What enemies drop, and gathering
 * does not give, reads as loot.
 * A trade with another agent moves both bags in one read, shaped like any
 * of those: one this server saw done is taken out of its read as a line of
 * its own ("Traded", and with whom), and one it did not see still reads as a
 * trade when it is shaped like a send paid with one item: one item for fifty
 * or more of another, no recipe between them.
 */
/** How long before the read that shows it a trade can have been done: the gap between reads, short of an unwatched one. */
const TRADE_BEFORE_MS = 10 * 60_000;
/** How long after that read it can be noted: an accept is confirmed off a read of its own. */
const TRADE_AFTER_MS = 60_000;
/** The least lot read as a send paid with one item, when no trade was noted (sentForOne in buildItemLog). */
const SEND_LOT = 50;

/**
 * Each trade noted done (itemlog.ts `noteTrade`) to the read that showed it:
 * the nearest in time whose changes still hold all it moved. What a read
 * keeps once its trades are taken out is the rest of what happened in it — a
 * craft or a salve beside a send.
 */
function claimTrades(entries: ItemLogEntry[], marks: TradeMark[]) {
  const claims = new Map<ItemLogEntry, { trades: TradeMark[]; left: Map<string, number> }>();
  const leftOf = (e: ItemLogEntry) => claims.get(e)?.left ?? new Map(e.changes.map((c) => [c.itemId, c.delta]));
  for (const m of [...marks].sort((a, b) => a.atMs - b.atMs)) {
    let best: ItemLogEntry | null = null;
    let bestGap = Infinity;
    for (const e of entries) {
      if (e.away || m.atMs < e.firstAtMs - TRADE_BEFORE_MS || m.atMs > e.atMs + TRADE_AFTER_MS) continue;
      const left = leftOf(e);
      if (!m.moves.every(([id, d]) => (d > 0 ? (left.get(id) ?? 0) >= d : (left.get(id) ?? 0) <= d))) continue;
      const gap = Math.max(e.firstAtMs - m.atMs, m.atMs - e.atMs, 0);
      if (gap < bestGap) {
        best = e;
        bestGap = gap;
      }
    }
    if (!best) continue;
    const left = leftOf(best);
    for (const [id, d] of m.moves) left.set(id, (left.get(id) ?? 0) - d);
    claims.set(best, { trades: [...(claims.get(best)?.trades ?? []), m], left });
  }
  return claims;
}

export async function buildItemLog(agentId: string): Promise<ItemLogLine[]> {
  const { content, index } = await getStaticWorld();
  const icons = itemIcons(content.items);
  const gathered = new Set(content.sources.flatMap((s) => s.outputs.map((o) => o.itemId)));
  const looted = new Set(content.enemies.flatMap((e) => (e.loot ?? []).map((l) => l.itemId)));
  // Heals no recipe takes: one used in the same read as a drop is a fight, not a craft.
  const recipeInputs = new Set(content.recipes.flatMap((r) => r.inputs.map((i) => i.itemId)));

  // What each recipe makes from what: "out<in".
  const makes = new Set(content.recipes.flatMap((r) => r.outputs.flatMap((o) => r.inputs.map((i) => `${o.itemId}<${i.itemId}`))));
  // A send paid with one item, made before trades were noted or not through here: one item for a lot of another, and
  // no recipe between them. Not any one-for-one: a hunt's drop for its ammunition, a meal beside a pull and a gear swap
  // are shaped like that too, and are never one for fifty.
  const sentForOne = (ins: ItemChange[], outs: ItemChange[]) => {
    if (ins.length !== 1 || outs.length !== 1 || makes.has(`${ins[0].itemId}<${outs[0].itemId}`)) return false;
    const [a, b] = [ins[0].delta, -outs[0].delta];
    return (a === 1 && b >= SEND_LOT) || (b === 1 && a >= SEND_LOT);
  };
  // Spent on the way, not made into anything: ammunition shot, a salve, a meal.
  const ammo = (id: string) => index.items.get(id)?.equipment?.slot === "ammunition";
  const spent = (id: string) => {
    const c = index.items.get(id)?.consumable;
    return ammo(id) || (c?.healthRestore ?? 0) > 0 || (c?.hungerRestore ?? 0) > 0;
  };
  // What came in with nothing made: loot only an enemy drops, a pull, or neither.
  const cameAs = (ins: ItemChange[]) =>
    ins.every((c) => looted.has(c.itemId)) && !ins.every((c) => gathered.has(c.itemId))
      ? "Loot"
      : ins.every((c) => gathered.has(c.itemId))
        ? "Gathered"
        : "Received";
  const entries = getItemLog(agentId);
  const claims = claimTrades(entries, getTradeMarks(agentId));

  const lineOf = (e: ItemLogEntry, changes: ItemChange[], key: string, trade?: TradeMark): ItemLogLine => {
    const ins = changes.filter((c) => c.delta > 0);
    const outs = changes.filter((c) => c.delta < 0);
    const crystalIn = ins.some((c) => c.itemId === "crystal");
    const crystalOut = outs.some((c) => c.itemId === "crystal");
    const itemsIn = ins.filter((c) => c.itemId !== "crystal");
    const itemsOut = outs.filter((c) => c.itemId !== "crystal");
    const def = (id: string) => index.items.get(id);

    let label: string;
    if (trade) label = "Traded";
    else if (e.away) label = "While nobody was looking";
    else if (
      itemsIn.length &&
      !crystalIn &&
      // `every` is true of nothing going out, too.
      outs.every((c) => (def(c.itemId)?.consumable?.healthRestore ?? 0) > 0 && !recipeInputs.has(c.itemId)) &&
      outs.length > 0 &&
      itemsIn.every((c) => looted.has(c.itemId))
    )
      label = "Loot";
    else if (itemsOut.length && crystalIn && !itemsIn.length) label = "Sold";
    else if (itemsIn.length && crystalOut && !itemsOut.length) label = "Bought";
    // A tool breaks on a pull, so the pull's yield lands in the same read —
    // "+1 Log −1 Cinder Axe" is a break, not a craft.
    else if (itemsOut.length && itemsOut.every((c) => def(c.itemId)?.tool) && !crystalIn && !crystalOut)
      label = "Tool broke";
    // A drop or a pull with only something spent beside it, and no recipe between them: "+1 Ceramic Fragment −3 Copper
    // Bolt" is a hunt, "+1 Log −1 Cooked Fish" a pull and a meal; both read as crafts.
    else if (
      itemsIn.length &&
      itemsOut.length &&
      !crystalIn &&
      !crystalOut &&
      itemsOut.every((c) => spent(c.itemId)) &&
      !itemsIn.some((i) => itemsOut.some((o) => makes.has(`${i.itemId}<${o.itemId}`))) &&
      !sentForOne(itemsIn, itemsOut)
    )
      // Lite keeps no combat log to say a fight dropped it: spent ammunition says so, else what the item is.
      label = itemsOut.some((c) => ammo(c.itemId)) ? "Loot" : cameAs(itemsIn);
    else if (itemsIn.length && itemsOut.length) label = !crystalIn && !crystalOut && sentForOne(itemsIn, itemsOut) ? "Traded" : "Crafted";
    else if (crystalIn && !itemsIn.length && !outs.length) label = "Crystal in";
    else if (crystalOut && !ins.length && !itemsOut.length) label = "Crystal out";
    else if (!outs.length) label = cameAs(itemsIn);
    else if (!ins.length) {
      label = itemsOut.every((c) => def(c.itemId)?.tool)
        ? "Tool broke"
        : // Shots, with a salve or a meal beside them, and no drop: a fight.
          itemsOut.some((c) => ammo(c.itemId)) && itemsOut.every((c) => spent(c.itemId))
          ? "Fought"
          : itemsOut.every((c) => (def(c.itemId)?.consumable?.healthRestore ?? 0) > 0)
          ? "Used"
          : itemsOut.every((c) => (def(c.itemId)?.consumable?.hungerRestore ?? 0) > 0)
            ? "Eaten"
            : "Handed in";
    } else label = "Changed";

    return {
      key,
      atMs: e.atMs,
      firstAtMs: e.firstAtMs,
      label,
      ...(trade ? { with: trade.with } : {}),
      direction: ins.length && outs.length ? "both" : ins.length ? "in" : "out",
      away: !!e.away,
      // A break leads with the tool: the pull's yield beside it read as a
      // gather, and the −1 at the end of the line went unseen.
      changes: (label === "Tool broke" ? [...outs, ...ins] : [...ins, ...outs]).map((c) => ({
        id: c.itemId,
        name: def(c.itemId)?.name ?? titleCase(c.itemId),
        icon: icons.get(c.itemId) ?? null,
        delta: c.delta,
        total: c.total,
      })),
    };
  };

  return entries.flatMap((e) => {
    const claim = claims.get(e);
    if (!claim) return [lineOf(e, e.changes, `${e.firstAtMs}`)];
    const total = (id: string) => e.changes.find((c) => c.itemId === id)?.total ?? 0;
    const rest = e.changes.map((c) => ({ ...c, delta: claim.left.get(c.itemId) ?? 0 })).filter((c) => c.delta !== 0);
    return [
      ...claim.trades.map((m, i) =>
        lineOf(e, m.moves.map(([itemId, delta]) => ({ itemId, delta, total: total(itemId) })), `${e.firstAtMs}-trade${i}`, m),
      ),
      ...(rest.length ? [lineOf(e, rest, `${e.firstAtMs}`)] : []),
    ];
  });
}
