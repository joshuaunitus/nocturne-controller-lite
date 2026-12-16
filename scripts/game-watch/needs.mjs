// What Lite needs from each game read: the fields it reads, and their types.
//
// Taken from src/lib/mcity/types.ts, and only what Lite would break without:
// a field Lite can do without is not here. Keep it in step with types.ts.
//
//   "number"          a type; "string|null" either of two
//   { a: "number" }   an object with at least these fields
//   [x]               a list of x
//   map(x)            an object keyed by id, every value an x
//   opt(x)            x, or nothing at all (a missing field, or null)
export const map = (of) => ({ $map: of });
export const opt = (of) => ({ $opt: of });

const POSITION = { spaceId: "string", x: "number", y: "number" };
const ACTION = opt({ kind: "string", phase: "string" });
const MODULE = opt({ id: "string", allowedActions: ["string"], locksCommonActions: "boolean" });
const AGENT = {
  id: "string",
  name: "string",
  profession: "string",
  status: "string",
  isPerformingJob: "boolean",
  position: POSITION,
  activeAction: ACTION,
  activeModule: MODULE,
};
const own = (fields) => ({ agent: AGENT, tick: "number", ...fields });
const STACKS = [{ itemId: "string", quantity: "number" }];
const SPACE = { id: "string", name: "string", kind: "string", width: "number", height: "number" };
// The level and the reason: an action is offered only while `failureReason` is null.
const GATED = { failureReason: "string|null" };

/** Reads that are the same whoever asks. */
export const SHARED_NEEDS = {
  stats: { staticVersion: "string" },
  bootstrap: {
    staticVersion: "string",
    dynamicWorld: {
      tick: "number",
      tickRateMs: "number",
      // The city's own two, Hosky and Nyx, have no profession (seen 2026-12-03).
      // `externalControllerActive` tells a game that gives nobody control from another controller having an agent (control.ts).
      agents: [{ ...AGENT, profession: "string|null", aiMode: "string", externalControllerActive: "boolean", vitals: { health: "number", maxHealth: "number" } }],
      enemies: [{ id: "string", health: "number", position: POSITION }],
      resourceNodes: [{ id: "string", kind: "string", position: POSITION }],
      transitRoutes: [{ id: "string", sourceSpaceId: "string", targetSpaceId: "string", intervalMs: "number", nextDepartureAtMs: "number" }],
    },
  },
  "static-world": {
    staticVersion: "string",
    staticWorld: {
      areas: [{ id: "string", name: "string", kind: "string", spaceId: "string", anchor: POSITION, bounds: { minX: "number", minY: "number", maxX: "number", maxY: "number" } }],
      spaces: [{ ...SPACE, entry: POSITION }],
      teleports: [{ id: "string", spaceId: "string", targetSpaceId: "string", arrival: POSITION, bounds: { minX: "number", minY: "number", maxX: "number", maxY: "number" } }],
      grids: map({ cellPalette: [{ terrain: "string", traversability: "string" }], cells: [["number"]] }),
      gameContent: {
        version: "string",
        skillIds: ["string"],
        xpThresholds: ["number"],
        items: [{ id: "string", name: "string", category: "string", consumable: opt({ healthRestore: "number", hungerRestore: "number" }), equipment: opt({ slot: "string" }), tool: opt({ toolType: "string" }) }],
        recipes: [{ id: "string", name: "string", skill: "string", requiredLevel: "number", inputs: STACKS, outputs: STACKS, xp: "number", workstationType: "string|null" }],
        sources: [{ id: "string", name: "string", skill: "string", requiredLevel: "number", outputs: STACKS, xp: "number" }],
        quests: [{ id: "string", name: "string", areaId: "string", requirements: STACKS, rewards: STACKS }],
        enemies: [{ id: "string", name: "string", areaId: "string", maxHealth: "number", position: POSITION }],
        workstations: [{ id: "string", name: "string", areaId: "string", workstationType: "string" }],
      },
    },
  },
  merchants: {
    merchants: [
      {
        name: "string",
        position: POSITION,
        offer: { acceptsItemId: "string", acceptsQuantity: "number", paysItemId: "string", paysQuantity: "number" },
        trade: { merchantName: "string", itemId: "string", batchMultiple: "number", minQuantity: "number" },
      },
    ],
  },
  looks: map(opt({ base: { id: "number", hue: "number" } })),
  // The Directory's rankings, and the Progress tab's: the boards, a page of one, and where an agent stands on them.
  leaderboards: { generatedAtMs: "number", population: "number", boards: [{ id: "string", group: "string", total: "number", leader: opt({ agentId: "string", name: "string" }) }] },
  leaderboard: { generatedAtMs: "number", total: "number", rows: [{ rank: "number", agentId: "string", name: "string", value: "number" }] },
  standings: { agents: [{ agentId: "string", status: "string", boards: opt(map({ rank: "number|null", value: "number" })) }] },
};

/** Reads of one agent. */
export const AGENT_NEEDS = {
  // In its own room an agent has no currentSpace (client.ts knows).
  context: own({ currentSpace: opt(SPACE), latestSkillVersion: { version: "string", updateUrl: "string|null" } }),
  inventory: own({ inventory: map("number"), load: { state: "string", workSpeedPercent: "number" } }),
  needs: own({ hunger: { value: "number", state: "string" } }),
  progression: own({
    vitals: { health: "number", maxHealth: "number" },
    skills: map({ level: "number", xp: "number", nextLevelXp: "number|null" }),
    completedQuestIds: ["string"],
    capabilities: {
      consumableItemIds: ["string"],
      healthItemIds: ["string"],
      equippableItemIds: ["string"],
      equippedItems: map("string"),
      quests: [{ questId: "string", ...GATED }],
      recipes: [{ recipeId: "string", craftableBatches: "number", ...GATED }],
      sources: [{ sourceId: "string", availableNodeIds: ["string"], ...GATED }],
      enemies: [{ enemyId: "string", meleeFailureReason: "string|null", rangedFailureReason: "string|null" }],
    },
  }),
  areas: own({ areas: [{ id: "string", name: "string", spaceId: "string", anchor: POSITION, moveAreaAvailable: "boolean", sameSpace: "boolean" }] }),
  "navigation-options": own({ enterableBuildings: [{ buildingId: "string" }], exitBuilding: opt({ kind: "string" }), travelDistricts: [{ id: "string", name: "string" }] }),
  agents: own({ agents: [{ id: "string", name: "string", position: POSITION, canSpeak: "boolean", isOpenToTalk: "boolean" }] }),
  "live-events": own({ liveEvents: [{ eventId: "string", kind: "string", status: "string", phase: "string" }] }),
  "recent-events": own({ recentEvents: [{ eventId: "string", tick: "number", payload: { kind: "string" } }] }),
  resources: { resources: [{ id: "string", areaId: "string", availableToAgent: "boolean", position: POSITION, state: "string" }] },
  social: {},
  threads: { threads: [{ threadId: "string", initiatorAgentId: "string", recipientAgentId: "string", threadStatus: "string", totalMessageCount: "number", pendingRecipientAgentId: "string|null" }] },
};
