import "server-only";

import { GATHER_RULES } from "./automation";
import { pickHeal } from "@/lib/heal-pick";
import { eatable, gameFoodIds } from "./meals";
import { itemIcons, type ItemIcon } from "./item-icons";
import {
  getAreas,
  getContext,
  getInventory,
  getMerchants,
  getNavigationOptions,
  getNeeds,
  getProgression,
  getStaticWorld,
} from "./client";
import { bookPages } from "./agent-trades";
import { liveAction } from "./livefeed";
import { districtOf, doorInto } from "./places";
import { SALE_FEE_PERCENT, saleCrystal } from "./sale-fee";
import type { ContextResponse } from "./types";
import { titleCase } from "@/lib/text";

/**
 * The action surface for one agent: everything the control station can offer
 * right now, generated from live capability data rather than configured.
 *
 * Two classes of tile, because they behave differently and the UI says so:
 *   once   — fires, confirms, done
 *   loop   — runs until something stops it
 * Crafting, the market and quests are built here too, for their own tabs.
 *
 * Nothing blocked is emitted as an action. If the game reports a row as
 * unavailable it does not become a button, so a tile can never fail on a
 * precondition the game already told us about.
 */

interface BaseTile {
  id: string;
  label: string;
  detail: string | null;
  /** The exact action payload to submit. */
  action: Record<string, unknown>;
  /** How many of the item this spends, for a button that shows a stock. */
  count?: number;
  /** Everything a stock button draws on, one line an item — for the Carried row's menus. */
  stock?: StockLine[];
  /** The last meal, as the game recorded it. On the Eat tile. */
  meal?: { name: string; quantity: number; hungerBefore: number; hungerAfter: number; atMs: number } | null;
  /** The district a travel tile goes to, by name, for its line badge. */
  line?: string;
}

/** One item behind a stock button: what it is, how many, what it does. */
export interface StockLine {
  id: string;
  name: string;
  icon: ItemIcon | null;
  quantity: number;
  /** "Restores 24 health", "Takes 24 off hunger". */
  effect: string;
}

export interface Tile extends BaseTile {
  group: "loop" | "once";
  /**
   * Null when the tile can run right now. A blocked tile is still emitted so a
   * pinned board can say why a button is dark instead of silently losing it.
   */
  blockedReason: string | null;
}

/** A recipe with the agent's own stock counted against it. */
export interface CraftRecipe {
  id: string;
  name: string;
  skill: string;
  xp: number;
  workstationType: string | null;
  outputs: { name: string; quantity: number }[];
  inputs: { name: string; need: number; have: number }[];
  /** How many batches can be made now. */
  batches: number;
  /** Null when it can be crafted this instant; otherwise what is missing. */
  blockedReason: string | null;
  action: Record<string, unknown>;
}

/** One side of the market. */
export interface MarketOffer {
  id: string;
  merchantName: string;
  /** Where the merchant stands — trades route the agent there. */
  where: string;
  here: boolean;
  summary: string;
  detail: string;
  /**
   * Already holding as many as the game allows, so buying would be refused.
   * Tools are all capped at one, which makes a replacement look purchasable
   * while the worn one is still in the bag.
   */
  atLimit: boolean;
  /** The game's per-item cap, where it sets one. */
  limit: number | null;
  /** Crystal for one of these, at the moment this was read. */
  unitCost: number;
  /**
   * How many lots could change hands at once: every whole lot held (a sale),
   * or what the balance covers and the item's own cap allows (a purchase).
   */
  maxBatches: number;
  /** Items in one lot: a sale goes in whole lots of this; a purchase gives this many a batch. */
  lot: number;
  /** The fewest lots the merchant takes in one trade. */
  minLots: number;
  action: Record<string, unknown>;
  /** The item changing hands — sold, or bought — for its picture and name. */
  item: { id: string; name: string; icon: ItemIcon | null };
  /** Items in one trade: all that is sold, or what one batch buys. */
  quantity: number;
  /** Crystal paid out (a sale: all of it, after the depot's fee) or asked (one batch of a purchase). */
  crystal: number;
  /**
   * The merchant's own price for one lot: what it pays for a lot (a sale, before
   * the depot's fee) or asks for one batch (a purchase). A sale of n lots brings
   * `saleCrystal(n × lotCrystal)` (sale-fee.ts).
   */
  lotCrystal: number;
  /** The merchant's price for a single item, before the depot's fee on a sale. */
  perItem: number;
  /** How many of the item the agent holds now. */
  holding: number;
  /** A person behind a counter, or an outlet — a stall, a machine. */
  merchantKind: "person" | "outlet";
}

/** A "keep doing this" job: the profession loop, or a gather skill. */
export interface Occupation {
  /** The automation rule key that drives it. */
  rule: (typeof GATHER_RULES)[number]["rule"];
  label: string;
  skill: string;
  running: boolean;
  detail: string;
  /** Free nodes across every open source of the skill, for a short count. */
  free: number;
  /** Sources of the skill at all; zero means the skill has nowhere to work here. */
  spots: number;
  /** Null when there is nothing free to start on. */
  action: Record<string, unknown> | null;
  blockedReason: string | null;
  /**
   * Every source of the skill, for choosing which one the switch works. Nodes
   * are shared — all the farming crops grow on the same twelve beds — so the
   * source is what decides what a pull yields, not the node.
   */
  choices: {
    sourceId: string;
    label: string;
    free: number;
    /** Out of this agent’s reach altogether — its level, not a busy node. */
    locked: boolean;
    /** Null when it can be worked now. */
    blockedReason: string | null;
    /** A gather aimed at this source, or null when nothing is free. */
    action: Record<string, unknown> | null;
  }[];
}

/** A quest with the agent's own stock counted against its requirements. */
export interface QuestOffer {
  id: string;
  name: string;
  /** The area it is delivered at, and its id for walking there. */
  where: string;
  areaId: string;
  /**
   * How to get to the delivery point, resolved as Places are: a walk when the game offers one from here
   * (`moveAreaAvailable`), district travel when it is in another district, null when neither is open.
   * The raw walk to the area was sent whatever, before 2026-12-01, and the game refused or dropped it.
   */
  go: Record<string, unknown> | null;
  skill: string;
  requiredLevel: number;
  xp: number;
  /**
   * `book`: the recipe book has a page for the item — a recipe makes it, it
   * is gathered, or a quest gives it (a quest paper or quest currency, under
   * the book's Rewards) — so its chip opens the book there (2026-12-14).
   * Cosmetics and crystal have none.
   */
  requirements: { itemId: string; name: string; need: number; have: number; icon: ItemIcon | null; book: boolean }[];
  rewards: { itemId: string; name: string; quantity: number; icon: ItemIcon | null; book: boolean }[];
  /**
   * Every required item is in the bag, but the game has not offered it. Where
   * the agent stands is the likeliest reason, so these get a way to go there.
   */
  hasItems: boolean;
  /** Null when it can be delivered now; otherwise what stands in the way. */
  blockedReason: string | null;
  action: Record<string, unknown>;
}

export interface Place {
  id: string;
  name: string;
  kind: string;
  sameSpace: boolean;
  /** A building: the space inside it, where a press takes the agent. Null for a place out in the open. */
  inside: string | null;
  /** The agent is in it, or standing at it. */
  here: boolean;
  /** The game's areas it stands for, so a favourite kept under one of them is found. */
  areaIds: string[];
  /**
   * The district to travel to first, when there is no walking route to it
   * from here — an empty district, or anywhere at all from inside a building.
   */
  via: string | null;
  /** The district it is in (a building's is the one around it), for grouping a list of places. */
  district: string;
  districtName: string;
  /** Tiles away, when it is in the agent's own space. */
  distance: number | null;
}

/** A district to travel to — every one, the agent's own marked `here`. */
export interface DistrictStop {
  id: string;
  name: string;
  here: boolean;
  /** Offered by the game from where the agent stands; otherwise it steps outside first. */
  offered: boolean;
  /** Null for the district it is in — unless it is in a building there, and this steps outside. */
  action: Record<string, unknown> | null;
}

/** Where the agent is: a district, or a building or room in one. */
export interface Whereabouts {
  name: string;
  indoors: boolean;
}

export interface ActionSurface {
  agentId: string;
  fetchedAt: number;
  profession: string;
  /** What the agent is doing this instant — the context you need before pressing anything. */
  activity: {
    kind: string | null;
    activity: string | null;
    phase: string | null;
    endsAtMs: number | null;
  } | null;
  /** The single native loop: this agent's profession job. */
  work: { running: boolean; label: string; waiting: boolean };
  /** Gather skills with a keep-going switch, aggregated across every node. */
  occupations: Occupation[];
  /**
   * The source being worked right now, so the board can show which tile is
   * actually running rather than leaving the highlight on permanently.
   */
  activeSourceId: string | null;
  /**
   * Keeping an agent alive is not something you should have to remember to pin,
   * so these sit on the board permanently — dark with a reason when they cannot
   * run, rather than vanishing.
   */
  survival: Tile[];
  /** Every tile, runnable and blocked alike, both groups. */
  tiles: Tile[];
  /** Craftable now, and those only short of materials. */
  craft: { ready: CraftRecipe[]; short: CraftRecipe[]; lockedCount: number };
  market: { sell: MarketOffer[]; buy: MarketOffer[]; crystal: number };
  /** Every quest this agent could work toward: deliverable first, then the closest. */
  quests: { ready: QuestOffer[]; close: QuestOffer[]; lockedCount: number };
  places: Place[];
  /** Every district, for the Go to section's travel row. */
  districts: DistrictStop[];
  where: Whereabouts;
  /**
   * What Stop sends. For the profession job, the game's own stop (`stop_job`).
   * For anything else — a walk, a craft, a gather, a sleep — a move to the
   * tile already occupied: a real action that replaces what is running
   * without relocating the agent. `stop_job` is documented for continuing
   * work only, so it is not trusted to end the rest.
   */
  stopAction: Record<string, unknown>;
  eventLocked: boolean;
}

/** The game's own default night, 8 hours. */
const SLEEP_MS = 28_800_000;

/**
 * What the agent is doing, from whichever is newer: the context read or the
 * live feed. The observer answers reads from more than one server, and one
 * runs behind — a quarter of a minute when first seen, at times far longer
 * lately — so a read could go on saying Idle well after the agent set to
 * work (seen 2026-11-22). The feed is kept on the server nearest the present
 * (livefeed.ts) and says what every agent is at each tick. It gives no end
 * time, so the read's countdown is kept only when both name the same action.
 *
 * A gather's "traveling" phase gives `endsAtMs: 2500`, a length rather than a
 * moment (seen 2026-11-22). What it is a length of is not verified, so an end
 * that is not a time of day gets no countdown rather than a guessed one.
 */
function doingNow(agentId: string, context: ContextResponse): ActionSurface["activity"] {
  const read = context.agent.activeAction;
  const ends = read && typeof read.endsAtMs === "number" && read.endsAtMs > 1e12 ? read.endsAtMs : null;
  const live = liveAction(agentId);
  if (!live || !(live.generatedAt > (context.timestamp ?? 0))) {
    return read ? { kind: read.kind, activity: read.activity, phase: read.phase, endsAtMs: ends } : null;
  }
  const a = live.action;
  if (!a) return null;
  const same = !!read && !!a.actionId && read.actionId === a.actionId;
  return { kind: a.kind, activity: a.activity, phase: a.phase, endsAtMs: same ? ends : null };
}

export async function buildActionSurface(agentId: string): Promise<ActionSurface> {
  const [{ index, world, content }, context, progression, full, inventory, needs, areas, navigation, merchants] =
    await Promise.all([
      getStaticWorld(),
      getContext(agentId),
      getProgression(agentId),
      // For its sources alone; see openSources.
      getProgression(agentId, { includeBlocked: true }).catch(() => null),
      getInventory(agentId),
      getNeeds(agentId),
      getAreas(agentId),
      getNavigationOptions(agentId),
      getMerchants(),
    ]);

  const caps = progression.capabilities;
  const held = inventory.inventory;
  // The game's short list drops a source the moment every one of its nodes is
  // taken, so a switch's choice of Thermal Vent vanished from the panel while
  // it was busy, and a pinned tile with it. The full list keeps them, with
  // the reason any is closed — a level, so far the only reason it gives. The
  // ones the agent has the level for are shown, free or not: what the
  // switches themselves work from.
  const allSources = full?.capabilities.sources ?? caps.sources;
  const openSources = allSources.filter((s) => s.failureReason === null);
  const itemName = (id: string) => index.items.get(id)?.name ?? titleCase(id);
  const icons = itemIcons(content.items);
  const iconOf = (id: string): ItemIcon | null => icons.get(id) ?? null;

  /* ---------- Class 2: the native loop ---------- */

  const activeWork = progression.activeWork;

  // The profession job and a hand-driven gather are indistinguishable at this
  // level — both are an `activeWork` naming a source — so the source's skill is
  // what tells them apart. Without this, fishing lit the Work tile up as though
  // the lumberjack were chopping.
  const skillOf = new Map(allSources.map((s) => [s.sourceId, s.skill]));
  const engagedSkill = activeWork?.source_id ? (skillOf.get(activeWork.source_id) ?? null) : null;
  const gatherSkills = new Set<string>(GATHER_RULES.map((g) => g.skill));

  const work = {
    // activeWork is not only the profession job: a craft order sets it too —
    // { kind: "craft", recipe_id, batches_remaining } — which lit Work up and
    // called a crafting agent "working". Crafts are left out, as are the
    // gather skills, which have rows of their own.
    running:
      activeWork?.kind === "wait" ||
      ((context.agent.isPerformingJob || (activeWork !== null && activeWork.kind !== "craft")) &&
        !(engagedSkill !== null && gatherSkills.has(engagedSkill))),
    label: `Work — ${titleCase(context.agent.profession)}`,
    // The coordinator parks the agent here when every node is taken.
    waiting: activeWork?.kind === "wait",
  };

  /* ---------- Class 2: the switchable gather occupations ---------- */

  // One entry per skill, never per node: a switch covers every source of that
  // skill, and the count is what the operator actually needs to see.
  const occupations: Occupation[] = GATHER_RULES.map(({ rule, skill, label }) => {
    const sources = openSources.filter((s) => s.skill === skill);
    // Open is enough: with every node taken the game queues the agent at the
    // site and starts it when one frees.
    const open = sources.filter((s) => s.failureReason === null);
    const free = open.reduce((n, s) => n + s.availableNodeIds.length, 0);
    const pick = open.reduce<(typeof open)[number] | null>(
      (a, b) => (a === null || b.availableNodeIds.length > a.availableNodeIds.length ? b : a),
      null,
    );
    return {
      rule,
      label,
      skill,
      running: engagedSkill === skill,
      free,
      spots: sources.length,
      detail: `${free} node${free === 1 ? "" : "s"} free across ${sources.length} spot${
        sources.length === 1 ? "" : "s"
      }`,
      action: pick ? { kind: "gather", sourceId: pick.sourceId } : null,
      blockedReason: sources.length === 0
        ? `no ${skill} sources are open to this agent`
        : pick === null
          ? `no ${skill} source is open to this agent yet`
          : null,
      choices: sources
        .map((src) => ({
          sourceId: src.sourceId,
          label: titleCase(src.sourceId),
          free: src.availableNodeIds.length,
          locked: src.failureReason !== null,
          blockedReason: src.failureReason,
          action: src.failureReason === null ? { kind: "gather", sourceId: src.sourceId } : null,
        }))
        .sort(
          (a, b) =>
            Number(a.blockedReason !== null) - Number(b.blockedReason !== null) ||
            a.label.localeCompare(b.label),
        ),
    };
  });

  /* ---------- Class 2: driven gather loops ---------- */

  const loops: Tile[] = openSources
    .map((s) => {
      const free = s.availableNodeIds.length;
      // Every node taken is no bar: the game queues the agent at the site.
      const blockedReason = s.failureReason;
      return {
        id: `gather:${s.sourceId}`,
        label: titleCase(s.sourceId),
        detail: `${titleCase(s.skill)} · ${free ? `${free} node${free === 1 ? "" : "s"} free` : "all busy — waits its turn"}`,
        // The source alone: the game picks the nearest free node offering it.
        // Named, too, because nodes are shared — given only a bed, the game
        // grows its default, so "Violet Herb Plot" used to harvest mushrooms.
        action: { kind: "gather", sourceId: s.sourceId },
        group: "loop" as const,
        blockedReason,
      };
    })
    .sort(
      (a, b) =>
        Number(a.blockedReason !== null) - Number(b.blockedReason !== null) ||
        a.label.localeCompare(b.label),
    );

  /* ---------- Class 1: one-shot tiles ---------- */

  const once: BaseTile[] = [];

  const edible = caps.consumableItemIds.filter((id) => (held[id] ?? 0) > 0);

  for (const itemId of caps.healthItemIds.filter((id) => (held[id] ?? 0) > 0)) {
    once.push({
      id: `heal:${itemId}`,
      label: `Use ${itemName(itemId)}`,
      detail: `Health ${caps.health}/${caps.maxHealth}`,
      action: { kind: "use_item", itemId },
    });
  }

  for (const itemId of caps.equippableItemIds) {
    once.push({
      id: `equip:${itemId}`,
      label: `Equip ${itemName(itemId)}`,
      detail: null,
      action: { kind: "equip", itemId },
    });
  }

  const blockedOnce: Tile[] = [];
  for (const r of caps.recipes) {
    const tile = {
      id: `craft:${r.recipeId}`,
      label: `Craft ${index.recipes.get(r.recipeId)?.name ?? titleCase(r.recipeId)}`,
      detail: `${r.craftableBatches} batch${r.craftableBatches === 1 ? "" : "es"} · ${titleCase(r.skill)}`,
      action: { kind: "craft", recipeId: r.recipeId, batches: 1 },
    };
    const reason = r.failureReason ?? (r.craftableBatches < 1 ? "not enough materials" : null);
    if (reason) blockedOnce.push({ ...tile, group: "once", blockedReason: reason });
    else once.push(tile);
  }

  // Sleeping needs an inn. Areas publish no interaction list, so `kind` is the
  // only honest gate available.
  // Distance is null for anything in another space, so sorting on it alone left
  // the choice to array order — "nearest inn" could be any of twelve. Same
  // space first, then real distance, then name, so the pick is at least stable
  // and the tile can name it honestly.
  const inn = areas.areas
    .filter((a) => a.kind === "inn" && a.moveAreaAvailable)
    .sort(
      (a, b) =>
        Number(b.sameSpace) - Number(a.sameSpace) ||
        (a.distance ?? Number.MAX_SAFE_INTEGER) - (b.distance ?? Number.MAX_SAFE_INTEGER) ||
        a.name.localeCompare(b.name),
    )[0];

  // Eat is the only survival action with a demonstrated effect — a fish takes
  // fifty points off hunger. A completed sleep changed nothing measurable, and
  // the reads expose no rest or energy stat it could be restoring, so it is an
  // ordinary pinnable tile rather than a fixture costing eight hours.
  // Read the bag rather than `healthItemIds`: the game's list is what it will
  // accept this instant and comes back empty at full health, which made a bag
  // of fifty salves read as nothing to heal with. Smallest that covers the
  // damage, so a big one is not spent on a scratch — the same choice the
  // healing rule makes unattended.
  const missingHealth = caps.maxHealth - caps.health;
  const healStock = Object.keys(held)
    .filter((id) => (held[id] ?? 0) > 0 && (index.items.get(id)?.consumable?.healthRestore ?? 0) > 0)
    .map((id) => ({
      id,
      restores: index.items.get(id)?.consumable?.healthRestore ?? 0,
      carried: held[id] ?? 0,
    }))
    .sort((a, b) => a.restores - b.restores || b.carried - a.carried);
  const healPick = pickHeal(healStock, missingHealth);

  // Food the same way — from the bag, every kind the game will eat, the most
  // carried first. The game chooses which one a meal takes, so this is what it
  // chooses from; a mushroom, though food by its lists, it will not eat.
  // The game's own food list once a bag read has carried it (skill 2026-12-10, meals.ts), else anything that feeds.
  const foodList = gameFoodIds();
  const foodStock: StockLine[] = Object.keys(held)
    .filter(
      (id) =>
        (held[id] ?? 0) > 0 &&
        (foodList ? foodList.has(id) : (index.items.get(id)?.consumable?.hungerRestore ?? 0) > 0) &&
        eatable(id),
    )
    .map((id) => ({
      id,
      name: itemName(id),
      icon: iconOf(id),
      quantity: held[id] ?? 0,
      effect: `Takes ${index.items.get(id)?.consumable?.hungerRestore ?? 0} off hunger`,
    }))
    .sort((a, b) => b.quantity - a.quantity);
  const ate = needs.lastAte;

  const survival: Tile[] = [
    {
      id: "eat",
      label: "Eat",
      detail: `Hunger ${needs.hunger.value}`,
      action: { kind: "eat" },
      count: foodStock.reduce((n, f) => n + f.quantity, 0),
      stock: foodStock,
      meal: ate
        ? { name: itemName(ate.itemId), quantity: ate.quantity, hungerBefore: ate.hungerBefore, hungerAfter: ate.hungerAfter, atMs: ate.atMs }
        : null,
      group: "once",
      // The game refuses a meal at nothing (its docs). Since 2026-12-09 a meal
      // takes off its own listed amount — fish 24 — where until then every
      // one took hunger to nothing.
      blockedReason: !foodStock.length
        ? "nothing edible carried"
        : needs.hunger.value <= 0
          ? "not hungry — hunger is 0"
          : edible.length
            ? null
            : "the game offers no meal right now",
    },
    {
      id: "heal",
      label: healPick ? `Use ${itemName(healPick.id)}` : "Heal",
      detail: healPick
        ? `${itemName(healPick.id)} +${healPick.restores} · health ${caps.health}/${caps.maxHealth}`
        : `Health ${caps.health}/${caps.maxHealth}`,
      action: { kind: "use_item", itemId: healPick?.id ?? "" },
      count: healStock.reduce((n, h) => n + h.carried, 0),
      stock: healStock.map((h) => ({
        id: h.id,
        name: itemName(h.id),
        icon: iconOf(h.id),
        quantity: h.carried,
        effect: `Restores ${h.restores} health`,
      })),
      group: "once",
      blockedReason: !healPick
        ? "nothing carried that heals"
        : missingHealth <= 0
          ? "already at full health"
          : null,
    },
  ];

  const sleepTile = {
    id: "sleep",
    label: "Sleep",
    detail: inn ? `8 hours at ${inn.name}` : "8 hours",
    // The target is nested under `location`, and the duration is always sent
    // explicitly rather than left to the coordinator's default.
    action: { kind: "sleep", location: { areaId: inn?.id }, durationMs: SLEEP_MS },
  };
  if (inn) once.push(sleepTile);
  else blockedOnce.push({ ...sleepTile, group: "once", blockedReason: "no inn within reach" });

  /* ---------- Movement ---------- */

  // Interiors are mostly numbered fixtures — 56 Terminals, 26 Beds — which are
  // furniture, not destinations. Rather than naming them, drop any group of
  // areas that share a name once a trailing number is stripped: somewhere worth
  // travelling to is not one of two dozen identical ones. Every genuine
  // destination appears once or twice, so the threshold is not a close call.
  const REPEATED_FIXTURE = 4;
  const baseName = (name: string) => name.replace(/\s*\d+\s*$/, "").trim();
  // Out in a district, the game routes a walk anywhere it can; what it cannot
  // walk to in another district is reached by travelling there first. So a
  // place counts if it can be walked to, or if it lies in a district.
  const isDistrict = (spaceId: string) => world.spaces.get(spaceId)?.kind === "district";
  const reachable = (a: (typeof areas.areas)[number]) =>
    a.moveAreaAvailable || (isDistrict(a.spaceId) && a.spaceId !== context.agent.position.spaceId);
  const sameNameCount = new Map<string, number>();
  for (const a of areas.areas) {
    if (!reachable(a)) continue;
    const key = baseName(a.name);
    sameNameCount.set(key, (sameNameCount.get(key) ?? 0) + 1);
  }

  // Buildings, once each. The game lists one twice, as the outside of it and as the room within, and a press
  // on the first left the agent standing at the door; here a press goes in, from anywhere in the city. The
  // area around its door is its entrance's id without the "-entrance" (seen on all of them, 2026-12-03).
  const at = context.agent.position.spaceId;
  const buildings: Place[] = [];
  const isBuilding = new Set<string>();
  for (const space of world.spaces.values()) {
    if (space.kind === "district") continue;
    const door = doorInto(world, space.id);
    const district = districtOf(world, space.id);
    if (!door || !district) continue;
    const front = (world.areasBySpace.get(door.spaceId) ?? []).find((a) => a.id === door.id.replace(/-entrance$/, ""));
    const name = front?.name ?? space.name.replace(/\s+Interior$/, "");
    // Not the numbered fixtures inside, which are furniture, nor the doorsteps of rooms further in.
    const doorsteps = new Set((world.teleportsBySpace.get(space.id) ?? []).map((t) => t.id.replace(/-entrance$/, "")));
    const within = (world.areasBySpace.get(space.id) ?? []).filter((a) => !/\d\s*$/.test(a.name) && !doorsteps.has(a.id)).map((a) => a.id);
    if (front) isBuilding.add(front.id);
    const doorstep = front ? areas.areas.find((a) => a.id === front.id) : undefined;
    buildings.push({
      id: space.id,
      name,
      kind: "building",
      sameSpace: at === door.spaceId,
      inside: space.id,
      here: at === space.id,
      areaIds: [...(front ? [front.id] : []), ...within],
      via: district,
      district,
      districtName: world.spaces.get(district)?.name ?? titleCase(district),
      distance: doorstep?.sameSpace ? doorstep.distance : null,
    });
  }

  const places: Place[] = areas.areas
    .filter(
      (a) =>
        reachable(a) &&
        isDistrict(a.spaceId) &&
        !isBuilding.has(a.id) &&
        (sameNameCount.get(baseName(a.name)) ?? 0) < REPEATED_FIXTURE,
    )
    .map((a): Place => {
      // Two places can share a name. Say which is which, and only then.
      const ambiguous = (sameNameCount.get(baseName(a.name)) ?? 0) > 1;
      const spaceName = world.spaces.get(a.spaceId)?.name;
      const where = spaceName === a.name ? "inside" : spaceName;
      const district = districtOf(world, a.spaceId) ?? a.spaceId;
      return {
        id: a.id,
        name: ambiguous && where ? `${a.name} (${where})` : a.name,
        kind: a.kind,
        sameSpace: a.sameSpace,
        inside: null,
        here: a.sameSpace && a.distance !== null && a.distance <= 2,
        areaIds: [a.id],
        via: a.moveAreaAvailable ? null : a.spaceId,
        district,
        districtName: world.spaces.get(district)?.name ?? titleCase(district),
        distance: a.distance,
      };
    })
    .concat(buildings)
    .sort(
      (a, b) =>
        Number(b.sameSpace) - Number(a.sameSpace) || a.name.localeCompare(b.name),
    );

  // Every district, wherever the agent is. The game offers travel only from
  // out in a district, so indoors the list came back empty and the buttons
  // vanished; those go by "go", which steps outside first.
  const offered = new Set((navigation.travelDistricts ?? []).map((d) => d.id));
  const hereDistrict = districtOf(world, context.agent.position.spaceId) ?? context.agent.position.spaceId;
  const districts: DistrictStop[] = [];
  for (const space of world.spaces.values()) {
    if (space.kind !== "district") continue;
    const here = space.id === hereDistrict;
    districts.push({
      id: space.id,
      name: space.name,
      here,
      offered: offered.has(space.id),
      action: here ? (at === space.id ? null : { kind: "go", districtId: space.id }) : offered.has(space.id) ? { kind: "travel_to_district", districtId: space.id } : { kind: "go", districtId: space.id },
    });
  }
  for (const d of navigation.travelDistricts ?? [])
    if (!world.spaces.has(d.id)) districts.push({ id: d.id, name: d.name || titleCase(d.id), here: false, offered: true, action: { kind: "travel_to_district", districtId: d.id } });
  for (const space of world.spaces.values()) {
    if (space.kind !== "district" || space.id === context.agent.position.spaceId) continue;
    once.push({
      id: `district:${space.id}`,
      label: `Travel to ${space.name}`,
      line: space.name,
      detail: offered.has(space.id) ? "District" : "District · step out first",
      action: offered.has(space.id)
        ? { kind: "travel_to_district", districtId: space.id }
        : { kind: "go", districtId: space.id },
    });
  }
  // A district the game already offers that our copy of the world does not
  // have yet — opened since the static world was last read — listed too,
  // by the game's own name for it, so a new one can be gone to at once.
  for (const d of navigation.travelDistricts ?? []) {
    if (world.spaces.has(d.id) || d.id === context.agent.position.spaceId) continue;
    once.push({
      id: `district:${d.id}`,
      label: `Travel to ${d.name || titleCase(d.id)}`,
      line: d.name || titleCase(d.id),
      detail: "District · new",
      action: { kind: "travel_to_district", districtId: d.id },
    });
  }

  /* ---------- Quests, for the Progress tab (Quests.tsx) ---------- */

  // The game lists a quest only once it can be delivered, so a "one Static
  // Charge away" row cannot come from there. As with crafting, the full
  // catalogue is checked against skill level and the bag, and the game's own
  // verdict wins wherever it has one. Delivered quests do not come back.
  // Named with its space, since a delivery point is rarely where the agent is:
  // "Forest Worksite (Central)" says where to walk; "Forest Worksite" misleads.
  const areaName = new Map<string, string>();
  for (const [spaceId, list] of world.areasBySpace) {
    const space = world.spaces.get(spaceId)?.name ?? titleCase(spaceId);
    for (const area of list) {
      areaName.set(area.id, area.name === space ? area.name : `${area.name} (${space})`);
    }
  }
  // The way to a delivery point, by the rule Places go by (reachable, above): a walk the game offers from here,
  // or district travel to an area out in another district. Anything else — a room inside a building the game
  // offers no walk to — has no button: district travel would only end in the same walk the game refuses.
  const questGo = (areaId: string): Record<string, unknown> | null => {
    const entry = areas.areas.find((x) => x.id === areaId);
    if (!entry) return null;
    if (entry.moveAreaAvailable) return { kind: "move_to", destination: { areaId } };
    if (isDistrict(entry.spaceId) && entry.spaceId !== context.agent.position.spaceId) return { kind: "go", districtId: entry.spaceId, areaId };
    return null;
  };
  const capQuest = new Map(caps.quests.map((c) => [c.questId, c]));
  const completed = new Set(progression.completedQuestIds);
  const pages = bookPages(content);
  const inBook = (itemId: string) => itemId !== "crystal" && !!pages[itemId];
  const questsReady: QuestOffer[] = [];
  const questsClose: QuestOffer[] = [];
  let questsLocked = 0;

  for (const def of index.quests.values()) {
    if (completed.has(def.id)) continue;
    if (def.requiredLevel > (progression.skills[def.skill]?.level ?? 0)) {
      questsLocked++;
      continue;
    }

    const requirements = def.requirements.map((r) => ({
      itemId: r.itemId,
      name: itemName(r.itemId),
      need: r.quantity,
      have: held[r.itemId] ?? 0,
      icon: iconOf(r.itemId),
      book: inBook(r.itemId),
    }));
    const offer: QuestOffer = {
      id: def.id,
      name: def.name,
      where: areaName.get(def.areaId) ?? titleCase(def.areaId),
      areaId: def.areaId,
      go: questGo(def.areaId),
      skill: titleCase(def.skill),
      requiredLevel: def.requiredLevel,
      xp: def.xp,
      requirements,
      rewards: def.rewards.map((r) => ({ itemId: r.itemId, name: itemName(r.itemId), quantity: r.quantity, icon: iconOf(r.itemId), book: inBook(r.itemId) })),
      hasItems: false,
      blockedReason: null,
      action: { kind: "deliver_quest", questId: def.id },
    };

    const cap = capQuest.get(def.id);
    if (cap && cap.failureReason === null && cap.completed !== true) {
      questsReady.push(offer);
      continue;
    }
    const missing = requirements.filter((r) => r.have < r.need);
    offer.hasItems = missing.length === 0;
    // With every item in hand, "not deliverable" says nothing useful. The game
    // gives no reason for leaving it off, so name the delivery point instead.
    offer.blockedReason =
      cap?.failureReason ??
      (missing.length
        ? `Need ${missing.map((r) => `${r.need - r.have} more ${r.name}`).join(", ")}`
        : `Items in hand — not offered from here. Delivered at ${offer.where}.`);
    questsClose.push(offer);
  }

  // Closest first: the biggest share of the requirements already in the bag,
  // then the fewest items still to find.
  const covered = (c: QuestOffer) => {
    const need = c.requirements.reduce((n, r) => n + r.need, 0);
    return need ? c.requirements.reduce((n, r) => n + Math.min(r.have, r.need), 0) / need : 0;
  };
  const stillNeeded = (c: QuestOffer) =>
    c.requirements.reduce((n, r) => n + Math.max(0, r.need - r.have), 0);
  questsReady.sort((x, y) => x.name.localeCompare(y.name));
  questsClose.sort(
    (x, y) =>
      Number(y.hasItems) - Number(x.hasItems) ||
      covered(y) - covered(x) ||
      stillNeeded(x) - stillNeeded(y) ||
      x.name.localeCompare(y.name),
  );

  /* ---------- The market: both halves, for the Trade tab ---------- */

  // Trades auto-route, so a merchant in another space is still a real button —
  // it just walks there first. Say where, and say when it is already here.
  const crystal = held.crystal ?? 0;
  const spaceName = (id: string) => world.spaces.get(id)?.name ?? titleCase(id);

  const sell: MarketOffer[] = [];
  const buy: MarketOffer[] = [];

  for (const m of merchants.merchants) {
    const here = m.position.spaceId === context.currentSpace.id;
    // The game marks a person behind a counter as an npc, and a stall or a
    // machine as an object.
    const merchantKind = m.entityType === "npc" ? ("person" as const) : ("outlet" as const);
    const where = here ? "Here" : spaceName(m.position.spaceId);

    if (m.offer.paysItemId === "crystal") {
      // Selling: everything we hold, in whole batches.
      const qty = held[m.offer.acceptsItemId] ?? 0;
      if (qty < m.trade.minQuantity) continue;
      const batches = Math.floor(qty / m.trade.batchMultiple);
      if (batches < 1) continue;
      const sellQty = batches * m.trade.batchMultiple;
      const lotCrystal = (m.trade.batchMultiple / m.offer.acceptsQuantity) * m.offer.paysQuantity;
      // What the bag gets: the depot keeps its share of the whole sale (sale-fee.ts).
      const pays = saleCrystal(batches * lotCrystal);
      if (pays < 1) continue;
      sell.push({
        id: `sell:${m.name}:${m.trade.itemId}`,
        merchantName: m.name,
        where,
        here,
        summary: `Sell ${sellQty} × ${itemName(m.trade.itemId)}`,
        detail: `${pays} crystal after the ${SALE_FEE_PERCENT}% fee · holding ${qty}`,
        atLimit: false,
        limit: null,
        unitCost: 0,
        // All of it, or any whole number of lots typed on the Trade tab.
        maxBatches: batches,
        lot: m.trade.batchMultiple,
        minLots: Math.max(1, Math.ceil(m.trade.minQuantity / m.trade.batchMultiple)),
        item: { id: m.trade.itemId, name: itemName(m.trade.itemId), icon: iconOf(m.trade.itemId) },
        quantity: sellQty,
        crystal: pays,
        lotCrystal,
        perItem: m.offer.paysQuantity / Math.max(1, m.offer.acceptsQuantity),
        holding: qty,
        merchantKind,
        action: {
          kind: "trade",
          merchantName: m.trade.merchantName,
          itemId: m.trade.itemId,
          quantity: sellQty,
        },
      });
    } else if (m.offer.acceptsItemId === "crystal") {
      // Buying: one batch at a time, and only what the balance covers.
      const cost = m.trade.batchMultiple;
      if (cost > crystal) continue;
      const got = m.offer.paysQuantity;
      // Every tool is capped at one, so a second is not a spare — it is a
      // refused trade. Say so on the row rather than letting it look buyable.
      const limit = index.items.get(m.offer.paysItemId)?.maxQuantity ?? null;
      const owned = held[m.offer.paysItemId] ?? 0;
      buy.push({
        id: `buy:${m.name}:${m.offer.paysItemId}`,
        merchantName: m.name,
        where,
        here,
        summary: `Buy ${got > 1 ? `${got} × ` : ""}${itemName(m.offer.paysItemId)}`,
        // Just the price. It used to add the balance after buying, which is
        // the header's crystal figure less a few — the same number, slightly
        // wrong, on every row.
        detail: `${cost} crystal`,
        atLimit: limit !== null && owned >= limit,
        limit,
        unitCost: cost,
        item: { id: m.offer.paysItemId, name: itemName(m.offer.paysItemId), icon: iconOf(m.offer.paysItemId) },
        quantity: got,
        crystal: cost,
        lotCrystal: cost,
        perItem: cost / Math.max(1, got),
        holding: owned,
        merchantKind,
        // Buying several at once is one trade of several batches. The cap is
        // whatever the balance covers, and what the item's own limit allows.
        maxBatches: Math.max(
          1,
          Math.min(
            Math.floor(crystal / cost),
            limit === null ? Number.MAX_SAFE_INTEGER : Math.max(0, limit - owned),
          ),
        ),
        lot: got,
        minLots: 1,
        action: {
          kind: "trade",
          merchantName: m.trade.merchantName,
          itemId: m.trade.itemId,
          quantity: cost,
        },
      });
    }
  }

  const marketOrder = (a: MarketOffer, b: MarketOffer) =>
    Number(b.here) - Number(a.here) || a.summary.localeCompare(b.summary);
  sell.sort(marketOrder);
  buy.sort(marketOrder);

  /* ---------- Crafting ---------- */

  // Capability rows list only what is craftable this instant, so anything short
  // of materials never appears there. The full catalogue is the only place a
  // "three planks away" row can come from, cross-referenced against skill level
  // to drop the seven hundred recipes that are simply not unlocked yet.
  const capRecipe = new Map(caps.recipes.map((r) => [r.recipeId, r]));
  const craftReady: CraftRecipe[] = [];
  const craftShort: CraftRecipe[] = [];
  let lockedCount = 0;

  for (const def of index.recipes.values()) {
    const level = progression.skills[def.skill]?.level ?? 0;
    if (def.requiredLevel > level) {
      lockedCount++;
      continue;
    }

    const inputs = def.inputs.map((i) => ({
      name: itemName(i.itemId),
      need: i.quantity,
      have: held[i.itemId] ?? 0,
    }));
    const cap = capRecipe.get(def.id);
    const ownBatches = inputs.length
      ? Math.min(...inputs.map((i) => Math.floor(i.have / i.need)))
      : 0;

    const row: CraftRecipe = {
      id: def.id,
      name: def.name,
      skill: titleCase(def.skill),
      xp: def.xp,
      workstationType: def.workstationType,
      outputs: def.outputs.map((o) => ({ name: itemName(o.itemId), quantity: o.quantity })),
      inputs,
      batches: cap?.craftableBatches ?? ownBatches,
      blockedReason: null,
      action: { kind: "craft", recipeId: def.id, batches: 1 },
    };

    // The game's own verdict wins where it has one; our arithmetic only fills in
    // for the recipes it never reported on.
    if (cap && cap.failureReason === null && cap.craftableBatches >= 1) {
      craftReady.push(row);
      continue;
    }

    const missing = inputs.filter((i) => i.have < i.need);
    row.blockedReason =
      cap?.failureReason ??
      (missing.length
        ? `Short ${missing.map((i) => `${i.need - i.have} × ${i.name}`).join(", ")}`
        : def.workstationType
          ? `Needs a ${titleCase(def.workstationType)}`
          : "Not available here");
    craftShort.push(row);
  }

  craftReady.sort((a, b) => b.batches - a.batches || a.name.localeCompare(b.name));
  // Closest first: the fewest items standing between here and a craft.
  const shortfall = (r: CraftRecipe) =>
    r.inputs.reduce((n, i) => n + Math.max(0, i.need - i.have), 0);
  craftShort.sort((a, b) => shortfall(a) - shortfall(b) || a.name.localeCompare(b.name));

  return {
    agentId,
    fetchedAt: Date.now(),
    profession: context.agent.profession,
    activity: doingNow(agentId, context),
    work,
    occupations,
    activeSourceId: activeWork?.source_id ?? null,
    survival,
    tiles: [
      ...loops,
      ...once.map((t) => ({ ...t, group: "once" as const, blockedReason: null })),
      ...blockedOnce,
    ],
    craft: { ready: craftReady, short: craftShort, lockedCount },
    market: { sell, buy, crystal },
    quests: { ready: questsReady, close: questsClose, lockedCount: questsLocked },
    places,
    districts,
    where: { name: world.spaces.get(at)?.name.replace(/\s+Interior$/, "") ?? context.currentSpace?.name ?? "a room", indoors: !isDistrict(at) },
    stopAction:
      context.agent.isPerformingJob &&
      (context.agent.activeAction === null || context.agent.activeAction.kind === "engage")
        ? { kind: "stop_job" }
        : {
            kind: "move_to",
            destination: {
              spaceId: context.agent.position.spaceId,
              x: context.agent.position.x,
              y: context.agent.position.y,
            },
          },
    eventLocked: context.agent.activeModule?.locksCommonActions ?? false,
  };
}
