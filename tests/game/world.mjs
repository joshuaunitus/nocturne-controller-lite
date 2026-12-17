// A small made-up world for the stand-in game.
//
// Nothing here is copied from Midnight City. The maps are plain rectangles, and
// the names, numbers, quests and prices are invented. Only the shapes are the
// game's (StaticWorldResponse in src/lib/mcity/types.ts), and the few ids that
// Lite's own code or a test goes by: `central`, `tree_stand`, `log` and such.
//
// The game's real world file is the game's: never add a copy of it to this
// repository. To try Lite on the real one, run it (npm run dev) and it reads
// the world from the game itself.

const WALL = 0;
const FLOOR = 1;

/** [id, name, kind, width, height]. Big enough for every place the tests stand in. */
const SPACES = [
  ["central", "Central", "district", 120, 100],
  ["forest", "Forest", "district", 80, 70],
  ["cedar-bison-forest", "Second Forest", "district", 80, 70],
  ["bison-valley", "Valley", "district", 80, 60],
  ["volcano", "Volcano", "district", 100, 100],
  ["hacker-house-interior", "First House", "interior", 50, 50],
  ["cipher-hacker-house-interior", "Second House", "interior", 50, 50],
  ["goodtimes-interior", "Bar", "interior", 30, 30],
];

/** Doors: [building, inside, where its door stands in Central]. */
const DOORS = [
  ["hacker-house", "hacker-house-interior", { x: 108, y: 86 }],
  ["cipher-hacker-house", "cipher-hacker-house-interior", { x: 100, y: 86 }],
  ["goodtimes", "goodtimes-interior", { x: 90, y: 86 }],
];

/**
 * Where districts lie on the city's one map, in tiles. Two that touch are walked between: the Valley is just west of
 * Central, open to it from row 40 to row 49. The rest lie apart, and are reached by district travel alone.
 */
const LAYOUT = { central: { x: 0, y: 0 }, "bison-valley": { x: -80, y: 0 } };
const GATE = { central: "west", "bison-valley": "east" };
const inGate = (y) => y >= 40 && y < 50;

/** Walled all round and open inside, but for a gate, as runs of [palette index, how many]. */
function ground(id, kind, width, height) {
  const cells = [[WALL, width]];
  const edge = (side, y) => [GATE[id] === side && inGate(y) ? FLOOR : WALL, 1];
  for (let y = 1; y < height - 1; y++) cells.push(edge("west", y), [FLOOR, width - 2], edge("east", y));
  cells.push([WALL, width]);
  return {
    cellPalette: [
      { terrain: "ground", traversability: "blocked" },
      { terrain: kind === "interior" ? "interior" : "road", traversability: "walkable" },
    ],
    cells,
  };
}

const box = (x, y, size = 2) => ({ minX: x, minY: y, maxX: x + size - 1, maxY: y + size - 1 });

const area = (id, name, kind, spaceId, x, y, bounds = box(x, y)) => ({ id, name, kind, spaceId, slug: id, anchor: { spaceId, x, y }, bounds });

const item = (id, name, category, over = {}) => ({ id, name, category, consumable: null, dormant: false, equipment: null, maxQuantity: null, tool: null, ...over });

const source = (id, name, skill, sourceFamily, toolType, gives) => ({
  id,
  name,
  skill,
  sourceFamily,
  toolType,
  outputs: [{ itemId: gives, quantity: 1 }],
  rareOutputs: [],
  regenerationTicks: 20,
  requiredLevel: 1,
  uses: 5,
  workTicks: 4,
  xp: 10,
});

/** A new copy each time, so a test may change its own. */
export function makeWorld() {
  return {
    staticVersion: "made-up-world-1",
    agentSeeds: {},
    staticWorld: {
      spaces: SPACES.map(([id, name, kind, width, height]) => ({
        id,
        name,
        kind,
        width,
        height,
        entry: { spaceId: id, x: Math.floor(width / 2), y: Math.floor(height / 2) },
        ...(LAYOUT[id] ? { layout: LAYOUT[id] } : {}),
      })),
      grids: Object.fromEntries(SPACES.map(([id, , kind, width, height]) => [id, ground(id, kind, width, height)])),
      areas: [
        ...SPACES.map(([id, name, kind, width, height]) =>
          area(id, name, kind === "interior" ? "building" : "district", id, Math.floor(width / 2), Math.floor(height / 2), { minX: 1, minY: 1, maxX: width - 2, maxY: height - 2 }),
        ),
        area("test-workshop", "Workshop", "building", "central", 50, 50, box(50, 50, 4)),
        area("test-square", "Square", "park", "central", 60, 60, box(60, 60, 6)),
      ],
      buildingLinks: [],
      pressureSystems: [],
      // Each door both ways. No door says that two districts touch: only where they lie does.
      teleports: DOORS.flatMap(([building, inside, door]) => [
        {
          id: `${building}-entrance`,
          spaceId: "central",
          targetSpaceId: inside,
          targetTpId: `${building}-exit`,
          arrival: { spaceId: "central", ...door },
          bounds: box(door.x, door.y),
        },
        {
          id: `${building}-exit`,
          spaceId: inside,
          targetSpaceId: "central",
          targetTpId: `${building}-entrance`,
          arrival: { spaceId: inside, x: 5, y: 5 },
          bounds: box(4, 4),
        },
      ]),
      gameContent: {
        version: "made-up-content-1",
        skillIds: ["woodcutting", "mining", "hacking", "crafting", "fishing", "farming", "scavenging", "energy", "agility", "infiltration"],
        // Level n starts at (n - 1) × 100, as the stand-in game counts it.
        xpThresholds: Array.from({ length: 99 }, (_, i) => i * 100),
        items: [
          item("crystal", "Crystal", "currency"),
          item("log", "Log", "raw_resource"),
          item("plank", "Plank", "processed_material"),
          item("test_packet", "Test Packet", "raw_resource"),
          item("test_letter", "Test Letter", "quest_item"),
          item("test_bread", "Test Bread", "food", { consumable: { healthRestore: 0, hungerRestore: 20 } }),
          item("test_salve", "Test Salve", "medicine", { consumable: { healthRestore: 50, hungerRestore: 0 } }),
          item("test_axe", "Test Axe", "tool", {
            maxQuantity: 1,
            tool: { outputBonusBasisPoints: 0, requiredLevel: 1, skill: "woodcutting", sourceFamily: "wood", toolType: "axe", wearChanceBasisPoints: 0, workBonusPercent: 0 },
          }),
          item("test_coat", "Test Coat", "utility_equipment", {
            maxQuantity: 1,
            equipment: { attack: 0, defence: 1, ranged: 0, requiredLevel: 1, skill: "defence", slot: "utility", vitality: 0 },
          }),
        ],
        recipes: [
          {
            id: "saw_planks",
            name: "Saw Planks",
            family: "fabrication",
            skill: "crafting",
            requiredLevel: 1,
            inputs: [{ itemId: "log", quantity: 1 }],
            outputs: [{ itemId: "plank", quantity: 2 }],
            workTicks: 4,
            workstationType: "workbench",
            xp: 10,
          },
        ],
        sources: [
          source("tree_stand", "Tree", "woodcutting", "wood", "axe", "log"),
          source("crypto_terminal", "Terminal", "hacking", "data", "decoder", "test_packet"),
        ],
        quests: [
          {
            id: "test_delivery",
            name: "Test Delivery",
            areaId: "test-square",
            skill: "crafting",
            requiredLevel: 1,
            requirements: [{ itemId: "test_letter", quantity: 1 }],
            rewards: [{ itemId: "crystal", quantity: 5 }],
            xp: 10,
          },
        ],
        enemies: [
          {
            id: "test_target",
            name: "Test Target",
            areaId: "volcano",
            position: { spaceId: "volcano", x: 20, y: 20 },
            attack: 1,
            defence: 1,
            ranged: 0,
            maxHealth: 10,
            requiredLevel: 1,
            respawnTicks: 100,
            bountyXp: 1,
            damageXp: 1,
            loot: [{ itemId: "log", quantity: 1, chancePercent: 100 }],
          },
        ],
        workstationTypes: [{ id: "workbench", name: "Workbench", tier: 1 }],
        workstations: [{ id: "test_workbench", name: "Test Workbench", areaId: "test-workshop", supportedRecipeFamilies: ["fabrication"], workstationType: "workbench" }],
        constructionSites: [],
      },
    },
  };
}
