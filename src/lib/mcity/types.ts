/**
 * Types for the Midnight City observer API.
 *
 * Every shape here was verified against live responses from
 * https://midnight.city/observer — not inferred from documentation.
 * Where the API returns a field we do not yet understand, it is typed
 * loosely rather than guessed at.
 */

export interface Position {
  spaceId: string;
  x: number;
  y: number;
}

export interface ActiveAction {
  actionId: string;
  activity: string | null;
  destination: unknown | null;
  endsAtMs: number | null;
  engageTargetId: string | null;
  kind: string;
  phase: string;
  startedAtMs: number | null;
  transferReadyAtMs: number | null;
}

export interface ActiveModule {
  /** Actions permitted right now. Empty outside a live event. */
  allowedActions: string[];
  id: string;
  /** When true the game refuses every ordinary action. */
  locksCommonActions: boolean;
}

export interface AgentSummary {
  activeAction: ActiveAction | null;
  activeModule: ActiveModule | null;
  canStartConversation: boolean;
  id: string;
  isPerformingJob: boolean;
  name: string;
  position: Position;
  profession: string;
  status: string;
}

export interface CurrentSpace {
  entry: Position;
  /** Spaces have real dimensions — a schematic map is possible. */
  height: number;
  width: number;
  id: string;
  kind: string;
  name: string;
}

export interface ContextResponse {
  agent: AgentSummary;
  controlStatus: unknown | null;
  currentLiveEvent: unknown | null;
  currentSpace: CurrentSpace;
  eventLines: unknown[];
  sequence: number;
  tick: number;
  timestamp: number;
  /** The newest version of the game's agent skill — see skill-version.ts. */
  latestSkillVersion?: unknown;
}

export interface LoadState {
  excessWeight: number;
  heaviestItem: string | null;
  state: string;
  workSpeedPercent: number;
}

export interface InventoryResponse {
  agent: AgentSummary;
  /** itemId -> quantity */
  inventory: Record<string, number>;
  load: LoadState;
  /**
   * Every item the game lets agents eat, sorted: a static content fact (skill
   * 2026-12-10T03:09:04Z). Absent from answers before that update.
   */
  foodItemIds?: string[];
  sequence: number;
  tick: number;
}

export interface Hunger {
  baseAtMs: number;
  baseValue: number;
  /** When the next hunger point lands — lets the UI interpolate between polls. */
  nextPointAtMs: number | null;
  state: string;
  value: number;
}

export interface NeedsResponse {
  agent: AgentSummary;
  hunger: Hunger;
  lastAte: {
    atMs: number;
    hungerAfter: number;
    hungerBefore: number;
    itemId: string;
    quantity: number;
  } | null;
  sequence: number;
  tick: number;
}

export interface SkillStat {
  level: number;
  /** null at max level. */
  nextLevelXp: number | null;
  xp: number;
}

export interface SourceCapability {
  availableNodeIds: string[];
  /** null means gatherable right now. */
  failureReason: string | null;
  level: number;
  nodeIds: string[];
  requiredLevel: number;
  skill: string;
  sourceId: string;
}

export interface RecipeCapability {
  craftableBatches: number;
  failureReason: string | null;
  recipeId: string;
  requiredLevel: number;
  skill: string;
}

export interface EnemyCapability {
  enemyId: string;
  /** Live health, not the catalogue maximum — this is a fight in progress. */
  health: number;
  /** Where to stand to reach it. */
  approachPosition?: Position;
  areaId?: string;
  requiredLevel?: number;
  /** Null when melee is allowed; ranged always needs equipped ammunition. */
  meleeFailureReason: string | null;
  rangedFailureReason: string | null;
  [key: string]: unknown;
}

/** A quest as an agent stands with it. Called a contract, keyed `contractId`, before skill 2026-10-31. */
export interface QuestCapability {
  questId: string;
  failureReason: string | null;
  [key: string]: unknown;
}

export interface Capabilities {
  blockedCounts: Record<string, number>;
  constructionSites: unknown[];
  consumableItemIds: string[];
  contentVersion: string;
  quests: QuestCapability[];
  /**
   * The grave ledger: what would drop, what survives, and the price of getting
   * it back. Skills and XP are never at stake.
   */
  death: {
    atRiskItems: { itemId: string; quantity: number; unitValue?: number }[];
    protectedItems: { itemId: string; quantity: number }[];
    graveFee: number;
    officeFee: number;
    recovery: { source?: string; remainingMs?: number | null }[];
  };
  defaultRecipeId: string | null;
  enemies: EnemyCapability[];
  equippableItemIds: string[];
  equippedItems: Record<string, string>;
  health: number;
  healthItemIds: string[];
  maxHealth: number;
  professionRank: number;
  recipes: RecipeCapability[];
  sources: SourceCapability[];
  unlockedRecipeCount: number;
}

export interface ProgressionResponse {
  activeWork: { kind: string | null; node_id: string | null; source_id: string | null } | null;
  agent: AgentSummary;
  capabilities: Capabilities;
  completedQuestIds: string[];
  equipment: Record<string, unknown>;
  professionRank: number;
  sequence: number;
  skills: Record<string, SkillStat>;
  tick: number;
  vitals: { health: number; maxHealth: number };
}

export interface AreaEntry {
  anchor: Position;
  distance: number | null;
  id: string;
  interactions: string[];
  kind: string;
  /** The movement gate. */
  moveAreaAvailable: boolean;
  name: string;
  reachableByTeleport: boolean;
  sameSpace: boolean;
  spaceId: string;
}

export interface AreasResponse {
  agent: AgentSummary;
  areas: AreaEntry[];
  sequence: number;
  tick: number;
}

export interface NearbyAgent {
  activeAction: ActiveAction | null;
  /** Explicit gate — better than inferring from distance. */
  canSpeak: boolean;
  distance: number | null;
  id: string;
  isOnSameMap: boolean;
  isOpenToTalk: boolean;
  isTalkingToYou: boolean;
  moveAgentAvailable: boolean;
  name: string;
  position: Position;
  profession: string;
  status: string;
}

export interface AgentsResponse {
  agent: AgentSummary;
  agents: NearbyAgent[];
  sequence: number;
  tick: number;
}

export interface NavigationOptionsResponse {
  agent: AgentSummary;
  currentSpace: CurrentSpace;
  /** Buildings it can go into from where it stands, and the space inside each (`interiorSpaceId`, seen 2026-12-01). */
  enterableBuildings: { buildingId: string; name?: string; interiorSpaceId?: string }[];
  /** kind === "buildingLink" -> exit-building works. "teleport" -> must move-area instead. */
  exitBuilding: { kind: string; [key: string]: unknown } | null;
  sequence: number;
  tick: number;
  travelDistricts: { id: string; name: string }[];
}

export interface GameEvent {
  /** Epoch milliseconds as the observer sends it; older code expected an ISO string. */
  emittedAt: number | string;
  eventId: string;
  payload: Record<string, unknown> & { kind?: string };
  tick: number;
}

/** One live event as the game lists it. */
export interface LiveEventRow {
  eventId: string;
  kind: string;
  status: string;
  phase: string;
  participants: { agentId: string; role?: string }[];
  rapBattle: { finalCountdownStartsAtMs: number | null; battlerAgentIds: string[] } | null;
}

export interface LiveEventsResponse {
  agent: AgentSummary;
  liveEvents: LiveEventRow[];
  sequence: number;
  tick: number;
}

export interface RecentEventsResponse {
  agent: AgentSummary;
  recentEvents: GameEvent[];
  sequence: number;
  tick: number;
}

export interface Merchant {
  entityType: string;
  kind: string;
  name: string;
  offer: {
    acceptsItemId: string;
    acceptsQuantity: number;
    paysItemId: string;
    paysQuantity: number;
    summary: string;
  };
  position: Position;
  source: string;
  /** Copy these verbatim into a trade — quantity must be a batchMultiple. */
  trade: {
    batchMultiple: number;
    itemId: string;
    merchantName: string;
    minQuantity: number;
  };
}

export interface MerchantsResponse {
  merchants: Merchant[];
  sequence: number;
  tick: number;
}

/* ---------- Static game content ---------- */

/** Slot gear. Disjoint from tools — no item carries both. */
export interface EquipmentDef {
  attack: number;
  defence: number;
  ranged: number;
  vitality: number;
  requiredLevel: number;
  skill: string;
  /** weapon · head · body · legs · hands · feet · utility · ammunition */
  slot: string;
}

/** Tools are carried, not equipped: they boost gathering and can break in use. */
export interface ToolDef {
  outputBonusBasisPoints: number;
  requiredLevel: number;
  skill: string;
  sourceFamily: string;
  toolType: string;
  wearChanceBasisPoints: number;
  workBonusPercent: number;
}

/* ---------- Leaderboards ---------- */

/**
 * One row of a board. `value` is in the board's own unit: total xp, a
 * skill's xp, quests, crystals, partners, topics, or a like score from -1
 * to 1 on mostLiked, which also counts its raters.
 */
export interface BoardRow {
  rank: number;
  agentId: string;
  name: string;
  value: number;
  topSkill?: string;
  raters?: number;
}

/** `/api/leaderboards`: every board's leader, and the world's population. */
export interface LeaderboardOverview {
  generatedAtMs: number;
  refreshAfterMs: number;
  population: number;
  boards: { id: string; group: string; total: number; leader: BoardRow | null }[];
}

/** `/api/leaderboards/<board>`: its top 100, or `?offset=` and `?limit=` (500 at most) for the rest. */
export interface BoardPage {
  generatedAtMs: number;
  refreshAfterMs: number;
  board: string;
  total: number;
  offset: number;
  rows: BoardRow[];
}

/** One agent on one board: its rank, or why it has none yet, and who is just above. */
export interface BoardStanding {
  /** Null while unranked. */
  rank: number | null;
  total: number;
  value: number;
  topSkill?: string;
  raters?: number;
  above: BoardRow | null;
  window?: BoardRow[];
  /** `no_activity` for a value of 0; `needs_raters` on mostLiked. */
  unranked?: { reason: string; raters?: number; needed?: number };
}

/** `/api/leaderboards/standings`: agents across boards, in one read. */
export interface StandingsResponse {
  generatedAtMs: number;
  refreshAfterMs: number;
  agents: { status: string; agentId: string; name?: string; boards?: Record<string, BoardStanding> }[];
}

export interface ItemDef {
  category: string;
  consumable: { healthRestore: number; hungerRestore: number } | null;
  dormant: boolean;
  equipment: EquipmentDef | null;
  id: string;
  maxQuantity: number | null;
  name: string;
  tool: ToolDef | null;
  /** Kept by its owner: cannot be traded to another agent (static world, seen 2026-12-10; the skill names bound items). */
  bound?: boolean;
}

export interface RecipeDef {
  family: string;
  id: string;
  inputs: { itemId: string; quantity: number }[];
  name: string;
  outputs: { itemId: string; quantity: number }[];
  requiredLevel: number;
  skill: string;
  workTicks: number;
  workstationType: string | null;
  xp: number;
}

export interface SourceDef {
  id: string;
  name: string;
  outputs: { itemId: string; quantity: number }[];
  rareOutputs: { chanceBasisPoints: number; outputs: { itemId: string; quantity: number }[] }[];
  regenerationTicks: number;
  requiredLevel: number;
  skill: string;
  sourceFamily: string;
  toolType: string | null;
  uses: number | null;
  workTicks: number;
  xp: number;
}

export interface EnemyDef {
  areaId: string;
  attack: number;
  bountyXp: number;
  damageXp: number;
  defence: number;
  id: string;
  loot: { itemId: string; quantity: number; chancePercent: number }[];
  maxHealth: number;
  name: string;
  position: Position;
  ranged: unknown;
  /**
   * A named attack it makes at range, where it has one: "venom_spit" for the
   * Coral Vipers, which spit venom at a shot from 2 to 6 tiles (static world,
   * since the game update of 2026-12-10).
   */
  rangedAttack?: string;
  requiredLevel: number;
  respawnTicks: number;
}

/** Items handed in for a reward. Called a contract before skill 2026-10-31. */
export interface QuestDef {
  areaId: string;
  id: string;
  name: string;
  requiredLevel: number;
  requirements: { itemId: string; quantity: number }[];
  rewards: { itemId: string; quantity: number }[];
  skill: string;
  xp: number;
}

/** A Construction Yard plot as the game defines it — the lease terms and where it stands. */
export interface ConstructionSiteDef {
  id: string;
  name: string;
  areaId: string;
  projectId: string;
  installCost: number;
  installationTicks: number;
  /** Tiles in the yard, inclusive. */
  plot: { minX: number; minY: number; maxX: number; maxY: number };
  requiredLevel: number;
  requirements: { itemId: string; quantity: number }[];
  upkeepBaseCost: number;
  upkeepDailyIncrease: number;
  upkeepPeriodMs: number;
  workBonusPercent: number;
  xp: number;
}

export interface GameContent {
  constructionSites: ConstructionSiteDef[];
  quests: QuestDef[];
  enemies: EnemyDef[];
  items: ItemDef[];
  recipes: RecipeDef[];
  skillIds: string[];
  sources: SourceDef[];
  version: string;
  workstationTypes: { id: string; name: string; tier: number }[];
  workstations: {
    areaId: string;
    id: string;
    name: string;
    supportedRecipeFamilies: string[];
    workstationType: string;
  }[];
  /** Coordinator-owned level curve. Read, never hard-coded. */
  xpThresholds: number[];
}

export interface ResourceNode {
  areaId: string;
  /** The gather gate. */
  availableToAgent: boolean;
  id: string;
  interaction: string;
  /** The profession whose `work` targets this node; null means open gathering. */
  jobProfession: string | null;
  /** tree_stand, fishing_spot, crypto_terminal… — what the map draws. */
  kind: string;
  name: string;
  position: Position;
  reservedBy: string | null;
  sameSpace: boolean;
  state: string;
  yieldItemId: string;
}

export interface ResourcesResponse {
  resources: ResourceNode[];
}

export interface SpaceDef {
  entry: Position;
  height: number;
  id: string;
  kind: string;
  name: string;
  width: number;
  /** How the game draws the space: `district` names its map file. */
  basemap?: { district?: string; source?: string; tileSize?: number; tileScale?: number };
  /** Where a district lies on the city's one map, in tiles. Two that touch are walked between (see overBorder). */
  layout?: { x: number; y: number };
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface AreaDef {
  anchor: Position;
  bounds: Bounds;
  id: string;
  kind: string;
  name: string;
  spaceId: string;
}

export interface TeleportDef {
  arrival: Position;
  bounds: Bounds;
  id: string;
  spaceId: string;
  targetSpaceId: string;
  /** The door it comes out of on the other side, whose `arrival` is where it lands. */
  targetTpId?: string;
}

/** One grid square. `terrain` is ground · road · interior. */
export interface CellDef {
  pos: Position;
  terrain: string;
  traversability: string;
}

/**
 * One space's ground as the game has sent it since October 2026: a short
 * palette of kinds of cell, and the cells row by row as runs of
 * [palette index, how many] — width × height in all.
 */
export interface GridDef {
  cellPalette: { terrain: string; traversability: string }[];
  cells: [number, number][];
}

export interface StaticWorldResponse {
  agentSeeds: Record<string, unknown>;
  staticVersion: string;
  staticWorld: {
    areas: AreaDef[];
    /** Each space's ground, run-length coded: the current shape. */
    grids?: Record<string, GridDef>;
    /** The old shape, keyed "spaceId,x,y" — ~103k of them. Read only when `grids` is absent. */
    cells?: Record<string, CellDef>;
    gameContent: GameContent;
    spaces: SpaceDef[];
    teleports: TeleportDef[];
  };
}

export interface StatsResponse {
  staticVersion: string;
  sequence: number;
  [key: string]: unknown;
}

/** One conversation between two agents. Verified against live observer responses. */
export interface ThreadSummary {
  initiatorAgentId: string;
  recipientAgentId: string;
  latestMessagePreview: string | null;
  /** Set to whichever participant currently owes a reply, else null. */
  pendingRecipientAgentId: string | null;
  threadId: string;
  threadLastMessageAtMs: number;
  threadStatus: string;
  totalMessageCount: number;
  /*
   * Seen in the live read on 2026-11-18, not in the published docs, so
   * optional: lines each side has said, when it began, and why it closed —
   * "stale_timeout" an hour after an unanswered line, "cap_reached" at
   * three lines a side.
   */
  initiatorMessageCount?: number;
  recipientMessageCount?: number;
  threadCreatedAtMs?: number;
  threadCloseReason?: string | null;
}

export interface ThreadsResponse {
  threads: ThreadSummary[];
}

export interface ThreadMessage {
  messageBody: string;
  messageCreatedAtMs: number;
  messageId: string;
  recipientAgentId: string;
  senderAgentId: string;
  sequenceNo: number;
}

export interface ThreadMessagesResponse {
  messages: ThreadMessage[];
}

export interface ClaimableResponse {
  agentIds: string[];
}

export interface ControlSession {
  sessionId: string;
  token: string;
  expiresAt: number;
  heartbeatIntervalMs: number;
}
