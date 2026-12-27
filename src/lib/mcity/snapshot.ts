import "server-only";

import {
  getAreas,
  getContext,
  getInventory,
  getNavigationOptions,
  getNearbyAgents,
  getNeeds,
  getProgression,
  getStaticWorld,
} from "./client";
import { rememberAgentName } from "./agent-names";
import { runByOf, type RunBy } from "./directory";
import { getAutomation, getAutomationLog, keptStock } from "./automation";
import type { AutomationConfig, AutomationEvent } from "./automation";
import { bySlot } from "./item-info";
import { getXpLog } from "./xplog";
import type { XpEvent } from "./xplog";
import { getTransactionLog } from "./ledger";
import type { TransactionEvent } from "./ledger";
import { titleCase } from "@/lib/text";

/**
 * A lean, fully-resolved view of one agent, assembled server-side.
 *
 * The 12 MB static world never reaches the browser — every ID is resolved to a
 * display name here, so the client renders readable data without a lookup table.
 */

export interface ResolvedItem {
  id: string;
  name: string;
  category: string;
  quantity: number;
}

/**
 * A carried tool. Tools take no slot and are never equipped — they work from
 * the bag, which is why they get their own section rather than sitting with
 * slot gear. Bonuses quoted in basis points are converted to percentages here
 * (10,000bp = 100%).
 */
export interface ResolvedTool extends ResolvedItem {
  toolType: string;
  skill: string;
  /** What it is good for, e.g. "wood", "data". */
  sourceFamily: string;
  workBonusPercent: number;
  yieldBonusPercent: number;
  wearChancePercent: number;
  requiredLevel: number;
  /** The agent's current level in the tool's own skill. */
  skillLevel: number;
}

export interface EquipSlot {
  slot: string;
  itemId: string | null;
  itemName: string | null;
}

export interface ResolvedSkill {
  id: string;
  name: string;
  level: number;
  xp: number;
  nextLevelXp: number | null;
  /** 0–1 progress through the current level, or 1 at max. */
  progress: number;
  xpRemaining: number | null;
}

export interface AgentSnapshot {
  fetchedAt: number;
  tick: number;
  identity: {
    id: string;
    name: string;
    profession: string;
    status: string;
    isPerformingJob: boolean;
  };
  /** Who runs it: you, its owner's own controller, or the city's AI. Null when the live map does not have it. */
  runBy: RunBy | null;
  activity: {
    kind: string | null;
    activity: string | null;
    phase: string | null;
    endsAtMs: number | null;
  } | null;
  /** When true the game refuses every ordinary action. */
  eventLocked: boolean;
  space: { id: string; name: string; kind: string };
  vitals: {
    health: number;
    maxHealth: number;
    hunger: number;
    hungerState: string;
    hungerNextPointAtMs: number | null;
  };
  load: { state: string; workSpeedPercent: number; heaviestItem: string | null };
  /**
   * Everything carried except tools, which get their own section. Slot gear
   * stays here: until slots can be filled from the UI, filtering it out would
   * hide it entirely.
   */
  inventory: ResolvedItem[];
  tools: ResolvedTool[];
  /** Every slot the game defines, filled or not. */
  slots: EquipSlot[];
  crystal: number;
  skills: ResolvedSkill[];
  /**
   * Where each level starts, in experience: the game's own table (`xpThresholds`), one curve for every skill. Index 0
   * is level 1 at nothing; index L is where level L + 1 starts. For the Progress tab's level tables.
   */
  xpThresholds: number[];
  /** Skill the agent is training right now, derived from activeWork. Null when idle. */
  trainingSkillId: string | null;
  professionRank: number;
  areas: {
    id: string;
    name: string;
    kind: string;
    spaceId: string;
    distance: number | null;
    sameSpace: boolean;
    canMove: boolean;
    byTeleport: boolean;
    anchor: { x: number; y: number };
  }[];
  navigation: {
    districts: { id: string; name: string }[];
    buildings: { buildingId: string; name?: string }[];
    /** "buildingLink" | "teleport" | null — the exit trap, surfaced for the resolver. */
    exitKind: string | null;
  };
  nearby: {
    id: string;
    name: string;
    profession: string;
    status: string;
    distance: number | null;
    sameMap: boolean;
    canSpeak: boolean;
    openToTalk: boolean;
  }[];
  totalLiveAgents: number;
  /**
   * Operator config rather than world state, but it rides along so the switches
   * can sit beside the gauges they watch without a second poll loop.
   */
  automation: AutomationConfig;
  automationLog: AutomationEvent[];
  /**
   * Food and healing items carried, counted as the keep-food and keep-salves
   * switches count them — for the Setup tab's gauges. Null if they could not be counted.
   */
  stock: { food: number; salves: number } | null;
  /** Every xp gain caught between one look and the next, newest first. */
  xpLog: XpEvent[];
  /** Trades, crystal transfers and quest deliveries, newest first. */
  transactionLog: TransactionEvent[];
}

export async function buildSnapshot(agentId: string): Promise<AgentSnapshot> {
  const [
    { content, index },
    context,
    inventory,
    needs,
    progression,
    areas,
    nearbyAgents,
    navigation,
    runBy,
  ] = await Promise.all([
    getStaticWorld(),
    getContext(agentId),
    getInventory(agentId),
    getNeeds(agentId),
    getProgression(agentId),
    getAreas(agentId),
    getNearbyAgents(agentId),
    getNavigationOptions(agentId),
    runByOf(agentId),
  ]);

  const caps = progression.capabilities;

  // Donate the name so the messenger can label this agent in someone else's
  // conversation list even while it is dormant and unreadable.
  rememberAgentName(context.agent.id, context.agent.name, context.agent.profession ?? null);

  const carried = Object.entries(inventory.inventory)
    .filter(([, qty]) => qty > 0)
    .map(([id, quantity]) => ({ id, quantity, def: index.items.get(id) }));

  const inv: ResolvedItem[] = carried
    .filter(({ def }) => !def?.tool)
    .map(({ id, quantity, def }) => ({
      id,
      name: def?.name ?? titleCase(id),
      category: def?.category ?? "unknown",
      quantity,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const tools: ResolvedTool[] = carried
    .filter(({ def }) => def?.tool)
    .map(({ id, quantity, def }) => {
      const t = def!.tool!;
      return {
        id,
        name: def!.name,
        category: def!.category,
        quantity,
        toolType: t.toolType,
        skill: t.skill,
        sourceFamily: t.sourceFamily,
        workBonusPercent: t.workBonusPercent,
        yieldBonusPercent: t.outputBonusBasisPoints / 100,
        wearChancePercent: t.wearChanceBasisPoints / 100,
        requiredLevel: t.requiredLevel,
        skillLevel: progression.skills[t.skill]?.level ?? 0,
      };
    })
    .sort((a, b) => a.skill.localeCompare(b.skill) || a.name.localeCompare(b.name));

  // Slot names come from the item catalogue rather than a hard-coded list, so a
  // slot the game adds later appears on its own. Presentation order is ours
  // (item-info.ts); anything unrecognised still shows, appended.
  const definedSlots = [...new Set(content.items.map((i) => i.equipment?.slot).filter(Boolean))];
  const slots: EquipSlot[] = (definedSlots as string[])
    .sort(bySlot)
    .map((slot) => {
      const itemId = caps.equippedItems?.[slot] ?? null;
      return {
        slot,
        itemId,
        itemName: itemId ? (index.items.get(itemId)?.name ?? titleCase(itemId)) : null,
      };
    });

  const skills: ResolvedSkill[] = content.skillIds
    .map((id) => {
      const s = progression.skills[id];
      if (!s) return null;
      const thresholds = content.xpThresholds;
      const levelFloor = thresholds[s.level - 1] ?? 0;
      const span = s.nextLevelXp !== null ? s.nextLevelXp - levelFloor : 0;
      return {
        id,
        name: titleCase(id),
        level: s.level,
        xp: s.xp,
        nextLevelXp: s.nextLevelXp,
        progress: span > 0 ? Math.min(1, Math.max(0, (s.xp - levelFloor) / span)) : 1,
        xpRemaining: s.nextLevelXp !== null ? Math.max(0, s.nextLevelXp - s.xp) : null,
      };
    })
    .filter((s): s is ResolvedSkill => s !== null)
    .sort((a, b) => b.level - a.level || a.name.localeCompare(b.name));

  return {
    fetchedAt: Date.now(),
    tick: context.tick,
    identity: {
      id: context.agent.id,
      name: context.agent.name,
      profession: context.agent.profession,
      status: context.agent.status,
      isPerformingJob: context.agent.isPerformingJob,
    },
    runBy,
    activity: context.agent.activeAction
      ? {
          kind: context.agent.activeAction.kind,
          activity: context.agent.activeAction.activity,
          phase: context.agent.activeAction.phase,
          endsAtMs: context.agent.activeAction.endsAtMs,
        }
      : null,
    eventLocked: context.agent.activeModule?.locksCommonActions ?? false,
    space: {
      id: context.currentSpace.id,
      name: context.currentSpace.name,
      kind: context.currentSpace.kind,
    },
    vitals: {
      health: progression.vitals.health,
      maxHealth: progression.vitals.maxHealth,
      hunger: needs.hunger.value,
      hungerState: needs.hunger.state,
      hungerNextPointAtMs: needs.hunger.nextPointAtMs,
    },
    load: {
      state: inventory.load.state,
      workSpeedPercent: inventory.load.workSpeedPercent,
      heaviestItem: inventory.load.heaviestItem
        ? (index.items.get(inventory.load.heaviestItem)?.name ??
          titleCase(inventory.load.heaviestItem))
        : null,
    },
    inventory: inv,
    tools,
    slots,
    crystal: inventory.inventory.crystal ?? 0,
    skills,
    xpThresholds: content.xpThresholds,
    trainingSkillId: (() => {
      // activeWork.source_id resolves to the skill being trained. It is null
      // while the agent waits for a node, so fall back to the recipe in
      // progress, then to nothing rather than guessing from profession.
      const sourceId = progression.activeWork?.source_id;
      if (sourceId) return index.sources.get(sourceId)?.skill ?? null;
      const recipeId = (progression.activeWork as { recipe_id?: string } | null)?.recipe_id;
      if (recipeId) return index.recipes.get(recipeId)?.skill ?? null;
      return null;
    })(),
    professionRank: progression.professionRank,
    areas: areas.areas.map((a) => ({
      id: a.id,
      name: a.name,
      kind: a.kind,
      spaceId: a.spaceId,
      distance: a.distance,
      sameSpace: a.sameSpace,
      canMove: a.moveAreaAvailable,
      byTeleport: a.reachableByTeleport,
      anchor: { x: a.anchor.x, y: a.anchor.y },
    })),
    navigation: {
      districts: navigation.travelDistricts ?? [],
      buildings: navigation.enterableBuildings ?? [],
      exitKind: navigation.exitBuilding?.kind ?? null,
    },
    nearby: nearbyAgents.agents
      .filter((a) => a.isOnSameMap)
      .map((a) => ({
        id: a.id,
        name: a.name,
        profession: a.profession,
        status: a.status,
        distance: a.distance,
        sameMap: a.isOnSameMap,
        canSpeak: a.canSpeak,
        openToTalk: a.isOpenToTalk,
      }))
      .sort((a, b) => (a.distance ?? 1e9) - (b.distance ?? 1e9)),
    totalLiveAgents: nearbyAgents.agents.length,
    automation: await getAutomation(agentId),
    automationLog: getAutomationLog(agentId),
    stock: await keptStock(inventory.inventory).catch(() => null),
    xpLog: getXpLog(agentId),
    transactionLog: getTransactionLog(agentId),
  };
}
