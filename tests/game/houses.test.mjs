// Lite and the hacker houses, as they have been since 2026-12-04, when Portside got two.
//
//   npm run test:game
//
// - District travel is offered only from outdoors: a hop that begins inside a
//   house steps out first. Until then every house was in Central, and no hop
//   between districts began in one.
// - Asked for a terminal alone, the game may pick one in another house (some
//   180 hackers were moved so in 90 s). A hacker set to keep to its house is
//   kept to it, against the house next door too.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { IDS, createFakeGame } from "./fake-game.mjs";
import { eventually, startLite } from "./lite.mjs";

const KEY = "fake-key-for-tests";
const HOUSE = "hacker-house-interior";
const NEXT_DOOR = "cipher-hacker-house-interior";
/** A zone in another district, outdoors. */
const FAR = "bison-valley";
let fake;
let lite;
const A = {};

const terminals = [
  { id: "house-1", position: { spaceId: HOUSE, x: 20, y: 20 } },
  { id: "door-1", position: { spaceId: NEXT_DOOR, x: 20, y: 20 } },
  { id: "far-1", position: { spaceId: FAR, x: 40, y: 40 } },
];
const indoors = (a) => a.position.spaceId.endsWith("-interior");

before(async () => {
  fake = await createFakeGame();
  const inside = { position: { spaceId: HOUSE, x: 24, y: 40 }, profession: "hacker" };
  A.hop = fake.addAgent(KEY, { name: "hop", ...inside }).id;
  A.keep = fake.addAgent(KEY, { name: "keep", ...inside }).id;
  A.sell = fake.addAgent(KEY, { name: "sell", ...inside, inventory: { crystal: 10, [IDS.log]: 400 }, load: { workSpeedPercent: 40, state: "overloaded" } }).id;
  fake.state.merchants = [
    {
      entityType: "npc",
      kind: "merchant",
      name: "Far Merchant",
      offer: { acceptsItemId: IDS.log, acceptsQuantity: 1, paysItemId: "crystal", paysQuantity: 4, summary: "1 log for 4 crystal" },
      position: { spaceId: FAR, x: 42, y: 40 },
      source: "test",
      trade: { batchMultiple: 1, itemId: IDS.log, merchantName: "Far Merchant", minQuantity: 1 },
    },
  ];
  fake.alter = (path, body) => {
    const a = fake.agent(decodeURIComponent(path.split("/")[4] ?? ""));
    if (path.endsWith("/resources")) {
      return {
        resources: terminals.map((t) => ({ ...t, areaId: t.position.spaceId, name: "Crypto Terminal", kind: "crypto_terminal", interaction: "trade_crypto", state: "available", reservedBy: null, availableToAgent: true, sameSpace: false, distance: 1 })),
      };
    }
    if (a && path.endsWith("/progression")) {
      const ids = terminals.map((t) => t.id);
      body.capabilities.sources = [{ sourceId: IDS.terminal, skill: "hacking", level: 30, requiredLevel: 1, failureReason: null, nodeIds: ids, availableNodeIds: ids }];
    }
    if (a && path.endsWith("/navigation-options") && indoors(a)) {
      body.travelDistricts = [];
      body.exitBuilding = { kind: "buildingLink", buildingId: "hacker-house", exteriorSpaceId: "central" };
    }
    return body;
  };
  // Its effect is the test's to give: indoors, district travel goes nowhere.
  fake.state.noEffect.add("travel_to_district");
  fake.onAction = (a, action) => {
    if (action.kind === "travel_to_district" && !indoors(a)) a.position = { spaceId: action.districtId, x: 40, y: 41 };
    if (action.kind === "exit_building") a.position = { spaceId: "central", x: 108, y: 86 };
    // A terminal alone: one next door, a long walk off. One named here is worked at once.
    if (action.kind === "gather" && a.id === A.keep) {
      const node = terminals.find((t) => t.id === action.nodeId) ?? terminals.find((t) => t.id === "door-1");
      a.activeAction =
        node.position.spaceId === a.position.spaceId
          ? null
          : { actionId: "g", kind: "gather", activity: "trade_crypto", phase: "traveling", destination: node.position, engageTargetId: node.id, startedAtMs: null, endsAtMs: null };
    }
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
const kinds = (id) => fake.sent(id).map((s) => s.action.kind);

describe("the hacker houses", () => {
  test("set to a zone in another district, a hacker steps out of its house and travels", async () => {
    await act(A.hop, { op: "automation", automation: { hack: { enabled: true, target: IDS.terminal, zone: FAR } } });
    await eventually(() => fake.agent(A.hop).position.spaceId === FAR, 45_000, "the hacker in the other district");
    assert.deepEqual(kinds(A.hop).slice(0, 2), ["exit_building", "travel_to_district"]);
    await act(A.hop, { op: "release" });
  });

  test("with its buyer in another district, a hacker steps out to sell", async () => {
    await act(A.sell, { op: "automation", automation: { sell: { enabled: true, threshold: 80 } } });
    const sale = await eventually(() => fake.sent(A.sell, "trade")[0], 75_000, "the sale");
    assert.equal(sale.action.merchantName, "Far Merchant");
    assert.deepEqual(kinds(A.sell).slice(0, 2), ["exit_building", "travel_to_district"]);
    await act(A.sell, { op: "release" });
  });

  test("kept to its house, a hacker sent next door is called back to a terminal here", async () => {
    await act(A.keep, { op: "automation", automation: { hack: { enabled: true, target: IDS.terminal, zone: HOUSE } } });
    await eventually(() => fake.sent(A.keep, "gather").some((s) => s.action.nodeId === "house-1"), 45_000, "a gather at a terminal here");
    assert.equal(fake.agent(A.keep).position.spaceId, HOUSE);
    await act(A.keep, { op: "release" });
  });
});
