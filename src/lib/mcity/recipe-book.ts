import "server-only";

import { getPublicMarket, lastPublicMarket, TRADE_RULES, type PublicMarket, type TradeOffer } from "./agent-trades";
import { getInventory, getMerchants, getProgression, getResources, getStaticWorld } from "./client";
import { itemIcons, type ItemIcon } from "./item-icons";
import { LIMIT_REACHED, wornCounts } from "./item-info";
import { merchantTieRank, nearTo } from "./merchant-choice";
import { netEach } from "./sale-fee";
import { stationArtByType, type StationArt } from "./workstation-art";
import { titleCase } from "@/lib/text";

/**
 * Every recipe in the game, read against one agent.
 *
 * The game's content is tidy enough to link end to end: 728 recipes, each
 * making exactly one item, and no item made by more than one recipe — so
 * "how is this made" always has a single answer. Gathering sources say what
 * they yield; the live resource feed says which area each of their nodes sits
 * in; workstations say where each kind of bench is; quests say what they
 * want, where, and what they pay. Put together, any item on the page can say
 * where it comes from and where it goes.
 *
 * Sent normalised — recipes, sources, and one entry per item they mention or
 * a source gives — so the page can follow a link from an input to the recipe
 * that makes it, or to where it is gathered, without a second read.
 *
 * Gathered materials have a page of their own too: 97 of the 98 things
 * recipes ask for that no recipe makes come from gathering (the other is
 * crystal), and every rare find a source turns up is wanted by a quest.
 *
 * So do quest rewards: quests pay crystal and 34 things nothing else gives —
 * 30 quest papers (the Mines District Safety Docket and the like) and four
 * quest currencies (Civic Bond, Guild Token, Night Scrip, Transit Credit), in
 * the content of 2026-12-14. Each comes from one quest and goes into another.
 * The 32 cosmetics come from nowhere the content says, so they have no page.
 */

export interface BookItem {
  name: string;
  icon: ItemIcon | null;
  category: string;
  have: number;
  /** The one recipe that makes it, if any. */
  madeBy: string | null;
  /** Recipes that consume it. */
  usedIn: string[];
  /**
   * Where it is gathered: the source (in full in `sources`), its skill and
   * level, the areas its nodes are in, and how many a pull gives. `chance` is
   * null for what every pull gives; for a rare find, the percent a pull turns
   * one up.
   */
  gathered: {
    sourceId: string;
    source: string;
    skill: string;
    level: number;
    where: string[];
    quantity: number;
    chance: number | null;
  }[];
  /** Enemies that drop it: the percent a kill, how many, and where they are. */
  /**
   * Each enemy is one spawn in the game's content, and spawns of one kind in one place drop alike: one row for them,
   * with how many (`count`). A row a spawn showed the same enemy over and over, and two alike gave React two
   * children with one key (the Ash Hounds, 2026-12-11).
   */
  drops: { enemy: string; level: number; chance: number; quantity: number; where: string; count: number }[];
  /**
   * Quests that want it: `reward` in words, `pays` the same as items to link, `done` once this agent has delivered it
   * (a quest pays once: "Quests consume requested items and give a one-time reward", the game's docs).
   */
  quests: {
    name: string;
    skill: string;
    level: number;
    need: number;
    where: string;
    reward: string;
    pays: { id: string; quantity: number }[];
    xp: number;
    done: boolean;
  }[];
  /**
   * Quests that give it, crystal aside: what each asks, how many of it it pays and what else, where and at what
   * level, and `done` once this agent has delivered it — a delivered quest gives no more.
   */
  rewardOf: {
    quest: string;
    skill: string;
    level: number;
    where: string;
    asks: { id: string; quantity: number }[];
    quantity: number;
    also: { id: string; quantity: number }[];
    xp: number;
    done: boolean;
  }[];
  /** What it does when used, worn or carried, one line each. */
  effects: string[];
  /** The best crystal a merchant pays for one, after the depot's fee on a sale (sale-fee.ts). */
  sellsFor: number | null;
  /** The merchant paying it. */
  sellsTo: string | null;
  /** The least crystal a merchant sells one for, and who. */
  buyFor: { price: number; merchant: string } | null;
  /** Gear only: the slot, and the skill and level wearing it asks. */
  wear: { slot: string; skill: string; level: number } | null;
  /** The most of it one agent may carry — one, for gear and tools — or null for no limit. */
  limit: number | null;
  /**
   * How many of it the agent wears. The game counts a worn piece against the
   * carry limit: an agent in Alloy Helm, Cuirass, Greaves, Gauntlets,
   * Sabatons and Hammer with none in the bag was told "output quantity limit
   * reached" for all six (2026-12-12).
   */
  worn: number;
  /**
   * Other agents' open offers for it against crystal on the public market,
   * crystal each, the agent's own left out: so many selling it, from the
   * lowest ask (what a buyer pays), and so many buying it, up to the top bid
   * (what a seller gets after the trade's fee). Null when nobody trades it
   * for crystal, or the market was not read. A swap of item for item has no
   * price, so it is not counted.
   */
  market: MarketLine | null;
  /** It can go in an agent trade: crystal, or an item in play that is not bound (the rule agent-trades.ts uses). */
  tradable: boolean;
}

/** One item's side of the public market, crystal each (see BookItem.market). */
export interface MarketLine {
  sellers: number;
  lowAsk: number | null;
  buyers: number;
  topBid: number | null;
}

export interface BookRecipe {
  id: string;
  name: string;
  skill: string;
  requiredLevel: number;
  family: string;
  /** The kind of bench, the areas that have one, and its picture from the game. */
  station: { name: string; where: string[]; art: StationArt | null } | null;
  seconds: number;
  xp: number;
  output: { id: string; quantity: number };
  inputs: { id: string; quantity: number }[];
  /** Batches the bag covers now, ignoring level — and no more than the carry limit leaves room for. */
  batches: number;
  /** Carrying the most of its output the game allows: nothing more can be made until some goes. */
  atLimit: boolean;
  /**
   * The game's own word, for a recipe the agent has the level for: why it
   * will not make it now, or null when it will. Absent when the game did not
   * say — a recipe above the agent's level.
   */
  gameSays?: string | null;
}

/** A gathering source: what a pull gives and asks, and where its nodes are. */
export interface BookSource {
  name: string;
  skill: string;
  level: number;
  /** The areas its nodes are in. */
  where: string[];
  /** A pull, at no extra speed. */
  seconds: number;
  xp: number;
  /** Pulls a node gives before it is worked out, and how long it takes to come back. */
  uses: number | null;
  regrowSeconds: number;
  /** What every pull gives. */
  outputs: { id: string; quantity: number }[];
  /** What a pull now and then turns up, with the percent a pull. */
  rare: { id: string; quantity: number; chance: number }[];
  /** The kind of tool that speeds it, and the ones of that kind in the bag. */
  tool: { type: string; held: { name: string; work: number; yield: number; level: number }[] } | null;
  /** Nodes that offer it, and how many are free now. */
  nodes: number;
  free: number;
  /** The game's word on gathering it now: null when it would, absent when it did not say. */
  gameSays?: string | null;
}

export interface RecipeBook {
  /** The agent's level in every skill. */
  levels: Record<string, number>;
  recipes: BookRecipe[];
  items: Record<string, BookItem>;
  sources: Record<string, BookSource>;
  /**
   * When the public market behind each item's `market` was read: just now, or a kept read when a fresh one was slow
   * (its age shows). Null when there was none to use, or the book was built without it.
   */
  marketReadAtMs: number | null;
  /** When this book was built: what `marketReadAtMs` is measured against. */
  builtAtMs: number;
}

/**
 * The book waits no longer than this for a fresh read of the public market (it pages the whole market). A slower one
 * carries on into the shared cache, and the book makes do with the last good read, if one no older than
 * MARKET_KEPT_MS is held.
 */
const MARKET_WAIT_MS = 2_500;
const MARKET_KEPT_MS = 10 * 60_000;

/** The public market for the book: a fresh read if it comes in time, else the one kept; null for neither. */
async function marketForBook(): Promise<PublicMarket | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((done) => {
    timer = setTimeout(() => done(null), MARKET_WAIT_MS);
  });
  try {
    const fresh = await Promise.race([getPublicMarket().catch(() => null), late]);
    // A failed read hands back the last good one, as old as it is (getPublicMarket): held to the same limit.
    return fresh && Date.now() - fresh.readAtMs <= MARKET_KEPT_MS ? fresh : lastPublicMarket(MARKET_KEPT_MS);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Each item's side of the public market (BookItem.market): from the other
 * agents' open offers against crystal, how many sell it and the lowest each
 * (what a buyer pays: no fee on the side paying), how many buy it and the
 * highest each (what a seller gets: the crystal after the trade's fee, the
 * game's own `takerReceives`, never more than 3% off rounded down). The
 * agent's own offers are left out: the book asks what it could buy or sell
 * for. A bid that would leave the seller no crystal is no bid. Sellers and
 * buyers are agents, each counted once however many offers it has open.
 */
function marketByItem(offers: readonly TradeOffer[], agentId: string): Map<string, MarketLine> {
  const out = new Map<string, MarketLine>();
  const who = new Map<string, { sellers: Set<string>; buyers: Set<string> }>();
  const line = (id: string) => {
    let l = out.get(id);
    if (!l) {
      out.set(id, (l = { sellers: 0, lowAsk: null, buyers: 0, topBid: null }));
      who.set(id, { sellers: new Set(), buyers: new Set() });
    }
    return { l, w: who.get(id)! };
  };
  for (const o of offers) {
    if (o.makerAgentId === agentId || o.giveQuantity < 1 || o.wantQuantity < 1) continue;
    if (o.wantItemId === "crystal" && o.giveItemId !== "crystal") {
      const { l, w } = line(o.giveItemId);
      const each = o.wantQuantity / o.giveQuantity;
      w.sellers.add(o.makerAgentId);
      l.sellers = w.sellers.size;
      if (l.lowAsk === null || each < l.lowAsk) l.lowAsk = each;
    } else if (o.giveItemId === "crystal" && o.wantItemId !== "crystal") {
      const net = Math.min(o.takerReceives, Math.floor((o.giveQuantity * (100 - TRADE_RULES.crystalFeePercent)) / 100));
      if (net < 1) continue;
      const { l, w } = line(o.wantItemId);
      const each = net / o.wantQuantity;
      w.buyers.add(o.makerAgentId);
      l.buyers = w.buyers.size;
      if (l.topBid === null || each > l.topBid) l.topBid = each;
    }
  }
  return out;
}

/**
 * The recipe book for an agent. `market: true` (the Crafting tab's) also reads
 * the agents' public market for each item's `market` line; without it
 * nothing more is read.
 */
export async function buildRecipeBook(agentId: string, opts: { market?: boolean } = {}): Promise<RecipeBook> {
  const [{ content, index, world }, inventory, progression, merchants, resources, publicMarket] = await Promise.all([
    getStaticWorld(),
    getInventory(agentId),
    getProgression(agentId, { includeBlocked: true }),
    getMerchants().catch(() => ({ merchants: [] })),
    getResources(agentId).catch(() => ({ resources: [] })),
    // The public market, kept a few seconds and shared with the Trade tab (agent-trades.ts); the book stands without it.
    opts.market ? marketForBook() : Promise.resolve(null),
  ]);
  const held = inventory.inventory;
  // What is worn, by item: counted against the carry limit as the bag is.
  const worn = wornCounts(progression.capabilities.equippedItems);
  const icons = itemIcons(content.items);
  const marketLines = marketByItem(publicMarket?.offers ?? [], agentId);

  const areaName = new Map<string, string>();
  for (const list of world.areasBySpace.values()) for (const a of list) areaName.set(a.id, a.name);
  const where = (areaId: string) => areaName.get(areaId) ?? titleCase(areaId);

  // Where each source's nodes are: the progression lists a source's nodes,
  // the resource feed says which area each node is in.
  const nodeArea = new Map(resources.resources.map((n) => [n.id, n.areaId]));
  const sourceAreas = new Map<string, string[]>();
  for (const src of progression.capabilities.sources) {
    const areas = new Set<string>();
    for (const id of src.nodeIds) {
      const a = nodeArea.get(id);
      if (a) areas.add(where(a));
    }
    sourceAreas.set(src.sourceId, [...areas]);
  }

  const stationTypeName = new Map(content.workstationTypes.map((t) => [t.id, t.name]));
  const stationArt = await stationArtByType(content.workstations).catch(() => new Map<string, StationArt>());
  const stationAreas = new Map<string, string[]>();
  for (const w of content.workstations) {
    stationAreas.set(w.workstationType, [...(stationAreas.get(w.workstationType) ?? []), where(w.areaId)]);
  }

  // The best a merchant pays for one, and the least one sells for; at the
  // same price, the one the switches would go to (see merchant-choice.ts).
  const sale = new Map<string, { per: number; merchant: string; rank: number }>();
  const shop = new Map<string, { price: number; merchant: string; rank: number }>();
  const near = nearTo(world, progression.agent.position.spaceId);
  for (const m of merchants.merchants) {
    const { acceptsItemId, acceptsQuantity, paysItemId, paysQuantity } = m.offer;
    const rank = merchantTieRank(m, near);
    if (paysItemId === "crystal") {
      const per = paysQuantity / Math.max(1, acceptsQuantity);
      const was = sale.get(acceptsItemId);
      if (!was || per > was.per || (per === was.per && rank < was.rank)) sale.set(acceptsItemId, { per, merchant: m.name, rank });
    } else if (acceptsItemId === "crystal") {
      const price = acceptsQuantity / Math.max(1, paysQuantity);
      const was = shop.get(paysItemId);
      if (!was || price < was.price || (price === was.price && rank < was.rank)) shop.set(paysItemId, { price, merchant: m.name, rank });
    }
  }

  const items: Record<string, BookItem> = {};
  const item = (id: string): BookItem => {
    let it = items[id];
    if (!it) {
      const def = index.items.get(id);
      const effects: string[] = [];
      if (def?.consumable?.healthRestore) effects.push(`Restores ${def.consumable.healthRestore} health`);
      if (def?.consumable?.hungerRestore) effects.push(`Takes ${def.consumable.hungerRestore} off hunger`);
      if (def?.tool) {
        const t = def.tool;
        effects.push(
          `${titleCase(t.skill)} tool from level ${t.requiredLevel}: +${t.workBonusPercent}% work, +${Math.round(t.outputBonusBasisPoints / 100)}% yield`,
        );
      }
      if (def?.equipment) {
        const e = def.equipment;
        const stats = (["attack", "defence", "ranged", "vitality"] as const)
          .filter((k) => e[k] > 0)
          .map((k) => `${titleCase(k)} +${e[k]}`);
        effects.push(
          `${titleCase(e.slot)} gear${stats.length ? `: ${stats.join(", ")}` : ""} — ${titleCase(e.skill)} ${e.requiredLevel}`,
        );
      }
      it = items[id] = {
        name: def?.name ?? titleCase(id),
        icon: icons.get(id) ?? null,
        category: def?.category ?? "unknown",
        have: held[id] ?? 0,
        madeBy: null,
        usedIn: [],
        gathered: [],
        drops: [],
        quests: [],
        rewardOf: [],
        effects,
        // What one brings after the depot's fee on a sale (sale-fee.ts).
        sellsFor: sale.has(id) ? netEach(sale.get(id)!.per) : null,
        sellsTo: sale.get(id)?.merchant ?? null,
        buyFor: shop.has(id) ? { price: shop.get(id)!.price, merchant: shop.get(id)!.merchant } : null,
        wear: def?.equipment
          ? { slot: def.equipment.slot, skill: def.equipment.skill, level: def.equipment.requiredLevel }
          : null,
        limit: typeof def?.maxQuantity === "number" ? def.maxQuantity : null,
        worn: worn.get(id) ?? 0,
        market: marketLines.get(id) ?? null,
        tradable: id === "crystal" || (!!def && !def.bound && !def.dormant),
      };
    }
    return it;
  };

  // What the game itself says of each recipe the agent's level reaches.
  const said = new Map(progression.capabilities.recipes.map((r) => [r.recipeId, r.failureReason ?? null]));

  const recipes: BookRecipe[] = content.recipes.map((r) => {
    const out = r.outputs[0];
    const made = item(out.itemId);
    made.madeBy = r.id;
    for (const i of r.inputs) item(i.itemId).usedIn.push(r.id);
    const covered = Math.min(...r.inputs.map((i) => Math.floor((held[i.itemId] ?? 0) / Math.max(1, i.quantity))));
    // Gear and tools are carried one at a time: holding one — in the bag or
    // worn — the game makes no more, however much the bag would cover. Its
    // own word that the limit is reached wins over the count.
    const full = said.get(r.id) === LIMIT_REACHED;
    const room =
      made.limit === null && !full
        ? Infinity
        : full
          ? 0
          : Math.max(0, Math.floor(((made.limit ?? 0) - made.have - made.worn) / Math.max(1, out.quantity)));
    return {
      id: r.id,
      name: r.name,
      skill: r.skill,
      requiredLevel: r.requiredLevel,
      family: r.family,
      station: r.workstationType
        ? {
            name: stationTypeName.get(r.workstationType) ?? titleCase(r.workstationType),
            where: stationAreas.get(r.workstationType) ?? [],
            art: stationArt.get(r.workstationType) ?? null,
          }
        : null,
      seconds: Math.round((r.workTicks ?? 0) / 2),
      xp: r.xp,
      output: { id: out.itemId, quantity: out.quantity },
      inputs: r.inputs.map((i) => ({ id: i.itemId, quantity: i.quantity })),
      batches: Math.min(covered, room),
      atLimit: room === 0,
      ...(said.has(r.id) ? { gameSays: said.get(r.id) ?? null } : {}),
    };
  });

  // Every source, and everything it gives — rare finds included, which no
  // recipe asks for but quests do.
  const sourceRows = new Map(progression.capabilities.sources.map((s) => [s.sourceId, s]));
  const toolsHeld = content.items.filter((d) => d.tool && (held[d.id] ?? 0) > 0);
  const sources: Record<string, BookSource> = {};
  for (const s of content.sources) {
    const row = sourceRows.get(s.id);
    const areas = sourceAreas.get(s.id) ?? [];
    sources[s.id] = {
      name: s.name,
      skill: s.skill,
      level: s.requiredLevel,
      where: areas,
      // Unrounded: many pulls take a second and a half.
      seconds: (s.workTicks ?? 0) / 2,
      xp: s.xp,
      uses: s.uses,
      regrowSeconds: Math.round((s.regenerationTicks ?? 0) / 2),
      outputs: s.outputs.map((o) => ({ id: o.itemId, quantity: o.quantity })),
      rare: s.rareOutputs
        .flatMap((r) => r.outputs.map((o) => ({ id: o.itemId, quantity: o.quantity, chance: r.chanceBasisPoints / 100 })))
        .sort((a, b) => b.chance - a.chance),
      tool: s.toolType
        ? {
            type: titleCase(s.toolType),
            held: toolsHeld
              .filter((d) => d.tool?.toolType === s.toolType)
              .map((d) => ({
                name: d.name,
                work: d.tool?.workBonusPercent ?? 0,
                yield: Math.round((d.tool?.outputBonusBasisPoints ?? 0) / 100),
                level: d.tool?.requiredLevel ?? 0,
              }))
              .sort((a, b) => b.work - a.work),
          }
        : null,
      nodes: row?.nodeIds.length ?? 0,
      free: row?.availableNodeIds.length ?? 0,
      ...(row ? { gameSays: row.failureReason ?? null } : {}),
    };
    const add = (itemId: string, quantity: number, chance: number | null) =>
      item(itemId).gathered.push({ sourceId: s.id, source: s.name, skill: s.skill, level: s.requiredLevel, where: areas, quantity, chance });
    for (const o of s.outputs) add(o.itemId, o.quantity, null);
    for (const r of s.rareOutputs) for (const o of r.outputs) add(o.itemId, o.quantity, r.chanceBasisPoints / 100);
  }
  // Drops, only for items already on the page: every one of them is gathered too.
  for (const e of content.enemies) {
    for (const l of e.loot) {
      if (!items[l.itemId]) continue;
      const row = { enemy: e.name, level: e.requiredLevel, chance: l.chancePercent, quantity: l.quantity, where: where(e.areaId) };
      const same = items[l.itemId].drops.find(
        (d) => d.enemy === row.enemy && d.level === row.level && d.chance === row.chance && d.quantity === row.quantity && d.where === row.where,
      );
      if (same) same.count += 1;
      else items[l.itemId].drops.push({ ...row, count: 1 });
    }
  }
  // A quest pays once (the game's docs), so a delivered one is marked: it gives no more, and wants nothing more.
  const delivered = new Set(progression.completedQuestIds ?? []);
  // What each quest gives, crystal aside (nearly every quest pays some): the quest papers and quest currencies, which
  // nothing else gives. Before the wants below, so each of them has its page by then, the quest that takes it on it.
  for (const c of content.quests) {
    for (const r of c.rewards) {
      if (r.itemId === "crystal") continue;
      item(r.itemId).rewardOf.push({
        quest: c.name,
        skill: c.skill,
        level: c.requiredLevel,
        where: where(c.areaId),
        asks: c.requirements.map((x) => ({ id: x.itemId, quantity: x.quantity })),
        quantity: r.quantity,
        also: c.rewards.filter((x) => x !== r).map((x) => ({ id: x.itemId, quantity: x.quantity })),
        xp: c.xp,
        done: delivered.has(c.id),
      });
    }
  }
  for (const c of content.quests) {
    for (const req of c.requirements) {
      if (!items[req.itemId]) continue;
      items[req.itemId].quests.push({
        name: c.name,
        skill: c.skill,
        level: c.requiredLevel,
        need: req.quantity,
        where: where(c.areaId),
        reward: c.rewards.map((w) => `${w.quantity} ${index.items.get(w.itemId)?.name ?? titleCase(w.itemId)}`).join(", "),
        pays: c.rewards.map((w) => ({ id: w.itemId, quantity: w.quantity })),
        xp: c.xp,
        done: delivered.has(c.id),
      });
    }
  }
  for (const it of Object.values(items)) {
    // What every pull gives before the rare finds, each lowest level first.
    it.gathered.sort((a, b) => Number(a.chance !== null) - Number(b.chance !== null) || a.level - b.level);
    it.drops.sort((a, b) => b.chance - a.chance || a.level - b.level);
    it.quests.sort((a, b) => a.level - b.level);
    it.rewardOf.sort((a, b) => a.level - b.level);
  }

  const levels: Record<string, number> = {};
  for (const [id, s] of Object.entries(progression.skills)) levels[id] = s.level;

  return { levels, recipes, items, sources, marketReadAtMs: publicMarket?.readAtMs ?? null, builtAtMs: Date.now() };
}
