// Lite in the city as it has been since 2026-12-04, when Portside and the Eastern Wilderness opened.
//
//   npm run test:game
//
// - Asked for a source alone, the game may choose a node in another district
//   with one free beside the agent. Lite followed it there by travel, and an
//   agent kept to a zone was brought back and sent off again without end.
// - A far-off shop sells salves for a crystal less than the near ones.
// - Go to takes an agent into a building from anywhere in one press.
// - Experience is recorded by any read of an agent's skills, not only an open page's and the switches'.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { IDS, createFakeGame } from "./fake-game.mjs";
import { eventually, startLite } from "./lite.mjs";

const KEY = "fake-key-for-tests";
let fake;
let lite;
const A = {};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Trees of one kind in two forests. */
const trees = [
  { id: "here-1", position: { spaceId: "forest", x: 30, y: 55 } },
  { id: "here-2", position: { spaceId: "forest", x: 60, y: 20 } },
  { id: "away-1", position: { spaceId: "cedar-bison-forest", x: 34, y: 58 } },
];
let hereFree = true;
const free = () => trees.filter((t) => hereFree || t.position.spaceId !== "forest").map((t) => t.id);

before(async () => {
  fake = await createFakeGame();
  A.chop = fake.addAgent(KEY, { name: "chop", position: { spaceId: "forest", x: 34, y: 60 } }).id;
  A.salves = fake.addAgent(KEY, { name: "salves", position: { spaceId: "central", x: 30, y: 90 }, inventory: { crystal: 500 } }).id;
  A.xp = fake.addAgent(KEY, { name: "xp" }).id;
  A.go = fake.addAgent(KEY, { name: "go", position: { spaceId: "volcano", x: 48, y: 43 } }).id;
  fake.state.merchants = [
    ["Island Medic", 24, { spaceId: "volcano", x: 90, y: 95 }],
    ["Medicine Vendor", 25, { spaceId: "central", x: 29, y: 94 }],
  ].map(([name, price, position]) => ({
    entityType: "npc",
    kind: "merchant",
    name,
    offer: { acceptsItemId: "crystal", acceptsQuantity: price, paysItemId: IDS.heal, paysQuantity: 1, summary: `${price} crystal -> 1 salve` },
    position,
    source: "test",
    trade: { batchMultiple: price, itemId: "crystal", merchantName: name, minQuantity: price },
  }));
  fake.alter = (path, body) => {
    const id = decodeURIComponent(path.split("/")[4] ?? "");
    if (path.endsWith("/resources")) {
      return {
        resources: trees.map((t) => ({
          ...t,
          areaId: t.position.spaceId,
          name: "Tree",
          kind: "tree_stand",
          interaction: "chop_wood",
          state: free().includes(t.id) ? "available" : "reserved",
          reservedBy: free().includes(t.id) ? null : "someone",
          availableToAgent: free().includes(t.id),
          sameSpace: t.position.spaceId === fake.agent(id)?.position.spaceId,
          distance: 1,
        })),
      };
    }
    if (path.endsWith("/progression") && id === A.chop) {
      body.capabilities.sources = [
        { sourceId: IDS.tree, skill: "woodcutting", level: 5, requiredLevel: 1, failureReason: null, nodeIds: trees.map((t) => t.id), availableNodeIds: free() },
      ];
      const job = fake.agent(id).gathering;
      body.activeWork = job ? { kind: "gather", node_id: job, source_id: IDS.tree } : null;
    }
    if (path.endsWith("/navigation-options") && id === A.go && body.currentSpace.id === "central") {
      body.enterableBuildings = [{ buildingId: "goodtimes", name: "Good Times", interiorSpaceId: "goodtimes-interior" }];
    }
    return body;
  };
  // The game's side of it: a source alone goes to the other forest, and never arrives; a node named is worked.
  fake.onAction = (a, action) => {
    if (a.id === A.chop && action.kind === "gather") {
      const node = trees.find((t) => t.id === action.nodeId) ?? trees.find((t) => t.id === "away-1");
      const away = node.position.spaceId !== a.position.spaceId;
      a.gathering = away ? node.id : null;
      a.activeAction = away
        ? { actionId: "g", kind: "gather", activity: "chop_wood", phase: "traveling", destination: node.position, engageTargetId: node.id, startedAtMs: null, endsAtMs: null }
        : null;
    }
    if (a.id === A.go && action.kind === "enter_building") a.position = { spaceId: "goodtimes-interior", x: 5, y: 5 };
  };
  lite = await startLite({ gameUrl: fake.url, tokens: [KEY] });
});

after(async () => {
  await lite?.stop();
  await fake?.close();
});

const act = async (id, body) => {
  const r = await lite.post(`/api/control/${encodeURIComponent(id)}`, body);
  assert.equal(r.status, 200, r.text);
  return r;
};

describe("the city since Portside", () => {
  test("a gather is named here from the first order, never sent to another district", async () => {
    await act(A.chop, { op: "automation", automation: { chop: { enabled: true, target: IDS.tree, zone: "forest" } } });
    await eventually(() => fake.sent(A.chop, "gather").some((s) => s.action.nodeId === "here-1"), 60_000, "a gather at the nearest tree here");
    await wait(12_000);
    assert.equal(fake.sent(A.chop, "travel_to_district").length, 0, "it never left the forest it keeps to");
    // The nearest free tree here is named from the first order on: a source asked for alone is the game's to place,
    // and this game places it in the other forest. (Until 2026-12-23 the first order went unnamed, and was fetched back.)
    assert.equal(fake.sent(A.chop, "gather").filter((s) => !s.action.nodeId).length, 0, JSON.stringify(fake.sent(A.chop, "gather").map((s) => s.action.nodeId)));
  });

  test("with every node here taken, it waits here", async () => {
    hereFree = false;
    await wait(4_000);
    const before = fake.sent(A.chop, "gather").length;
    await wait(8_000);
    assert.equal(fake.sent(A.chop, "gather").length, before, "nothing ordered that would send it away");
    assert.equal(fake.sent(A.chop, "travel_to_district").length, 0);
    hereFree = true;
    await eventually(() => fake.sent(A.chop, "gather").length > before, 20_000, "gathering again once a tree is free");
    await act(A.chop, { op: "release" });
  });

  test("salves are bought from the near shop, not a far one a crystal cheaper", async () => {
    await act(A.salves, { op: "automation", automation: { salves: { enabled: true, threshold: 1, amount: 2 } } });
    const sent = await eventually(() => fake.sent(A.salves, "trade")[0], 70_000, "salves to be bought");
    assert.equal(sent.action.merchantName, "Medicine Vendor");
    assert.equal(fake.sent(A.salves, "travel_to_district").length, 0, "no trip for a crystal");
    await act(A.salves, { op: "release" });
  });

  test("Go to a building in another district: one press travels there and goes in", async () => {
    await act(A.go, { op: "arm" });
    const r = await act(A.go, { op: "action", action: { kind: "go", districtId: "central", insideId: "goodtimes-interior" } });
    assert.notEqual(r.json.status, "failed", r.text);
    await eventually(() => fake.agent(A.go).position.spaceId === "goodtimes-interior", 30_000, "the agent inside");
    assert.equal(fake.sent(A.go, "travel_to_district")[0]?.action.districtId, "central");
    assert.equal(fake.sent(A.go, "enter_building")[0]?.action.buildingId, "goodtimes");
  });

  test("experience earned with every switch off and no page open is recorded, with the time it took", async () => {
    const look = () => lite.get("/api/control/" + encodeURIComponent(A.xp));
    await look();
    // A level up in the stand-in game is a hundred experience.
    fake.agent(A.xp).skills.woodcutting += 1;
    const gain = await eventually(async () => {
      await look();
      const r = await lite.get("/api/history/" + encodeURIComponent(A.xp) + "?range=1h");
      return r.json?.gains?.find((g) => g.skill === "woodcutting");
    }, 30_000, "the gain in the last hour's chart");
    assert.equal(gain.xp, 100);
    assert.ok(gain.sinceMs <= gain.atMs, "since when it was earned");
  });
});
