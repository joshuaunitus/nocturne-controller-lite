// Work in another district: travelled to, or walked to where that is shorter.
//
//   npm run test:game
//
// - A gather sent by hand goes by district travel when all its nodes are in
//   another district, as a craft's way to its bench does. The game would walk
//   the agent there, for minutes.
// - Central and the Valley lie side by side on the city's one map, and the game
//   walks straight across. An agent close to the border is left to walk:
//   travel lands at the district's entry, which can be further off.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { IDS, createFakeGame } from "./fake-game.mjs";
import { eventually, startLite } from "./lite.mjs";

const KEY = "fake-key-for-tests";
const VALLEY = "bison-valley";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let fake;
let lite;
const A = {};

/** Trees by the border, at Central's west edge; deep in Central; and in the Valley. */
const NEAR = { id: "near-1", position: { spaceId: "central", x: 4, y: 44 } };
const DEEP = { id: "deep-1", position: { spaceId: "central", x: 70, y: 60 } };
const VALLEY_TREE = { id: "valley-1", position: { spaceId: VALLEY, x: 30, y: 30 } };
/** Every tree there is: the game gives each agent the same list, and Lite keeps one copy of where they are. */
const ALL = [NEAR, DEEP, VALLEY_TREE];
/** agent -> the trees its source is worked at. */
const trees = new Map();

before(async () => {
  fake = await createFakeGame();
  const add = (name, position, offered, over = {}) => {
    A[name] = fake.addAgent(KEY, { name, position: { spaceId: VALLEY, ...position }, ...over }).id;
    trees.set(A[name], offered);
  };
  add("far", { x: 20, y: 30 }, [DEEP]);
  add("close", { x: 76, y: 44 }, [NEAR]);
  add("both", { x: 20, y: 30 }, [DEEP, VALLEY_TREE]);
  add("named", { x: 20, y: 30 }, [DEEP, VALLEY_TREE]);
  add("switched", { x: 76, y: 44 }, [NEAR]);
  add("walking", { x: 76, y: 44 }, [NEAR]);
  fake.alter = (path, body) => {
    const id = decodeURIComponent(path.split("/")[4] ?? "");
    const mine = trees.get(id);
    if (!mine) return body;
    if (path.endsWith("/resources")) {
      const at = fake.agent(id).position.spaceId;
      return {
        resources: ALL.map((t) => ({ ...t, areaId: t.position.spaceId, name: "Tree", kind: "tree_stand", interaction: "chop_wood", state: "available", reservedBy: null, availableToAgent: true, sameSpace: t.position.spaceId === at, distance: 1 })),
      };
    }
    if (path.endsWith("/progression")) {
      const ids = mine.map((t) => t.id);
      body.capabilities.sources = [{ sourceId: IDS.tree, skill: "woodcutting", level: 5, requiredLevel: 1, failureReason: null, nodeIds: ids, availableNodeIds: ids }];
    }
    return body;
  };
  fake.onAction = (a, action) => {
    // The game walks it there: on its way, with no arrival.
    if (a.id === A.walking && action.kind === "gather") {
      a.activeAction = { actionId: "g", kind: "gather", activity: "chop_wood", phase: "traveling", destination: NEAR.position, engageTargetId: NEAR.id, startedAtMs: null, endsAtMs: null };
    }
  };
  lite = await startLite({ gameUrl: fake.url, tokens: [KEY] });
  for (const id of Object.values(A)) {
    const r = await lite.post(`/api/control/${encodeURIComponent(id)}`, { op: "arm" });
    assert.equal(r.status, 200, r.text);
  }
});

after(async () => {
  await lite?.stop();
  await fake?.close();
});

const gather = async (id, over = {}) => {
  const r = await lite.post(`/api/control/${encodeURIComponent(id)}`, { op: "action", action: { kind: "gather", sourceId: IDS.tree, ...over } });
  assert.equal(r.status, 200, r.text);
  return r.json;
};
const kinds = (id) => fake.sent(id).map((s) => s.action.kind);

describe("work in another district", () => {
  test("a gather by hand, its nodes all in another district, travels there first", async () => {
    const out = await gather(A.far);
    assert.equal(out.status, "pending", JSON.stringify(out));
    assert.equal(out.detail, "Off to Central by district travel, then starting there.");
    await eventually(() => fake.sent(A.far, "gather").length > 0, 30_000, "the gather, on arrival");
    assert.deepEqual(kinds(A.far), ["travel_to_district", "gather"]);
    assert.equal(fake.sent(A.far, "travel_to_district")[0].action.districtId, "central");
  });

  test("close to the border it is walked over: the gather goes at once, with no travel", async () => {
    await gather(A.close);
    await wait(3_000);
    assert.deepEqual(kinds(A.close), ["gather"]);
  });

  test("with a node of it in this district, the gather goes at once", async () => {
    await gather(A.both);
    await wait(3_000);
    assert.deepEqual(kinds(A.both), ["gather"]);
  });

  test("a node named in another district is travelled to, whatever else is here", async () => {
    await gather(A.named, { nodeId: DEEP.id });
    await eventually(() => fake.sent(A.named, "gather").length > 0, 30_000, "the gather, on arrival");
    assert.deepEqual(kinds(A.named), ["travel_to_district", "gather"]);
    assert.equal(fake.sent(A.named, "gather")[0].action.nodeId, DEEP.id);
  });

  test("a switch leaves an agent close to the border to walk, going out and on the way", async () => {
    for (const id of [A.switched, A.walking]) {
      const r = await lite.post(`/api/control/${encodeURIComponent(id)}`, { op: "automation", automation: { chop: { enabled: true, target: IDS.tree } } });
      assert.equal(r.status, 200, r.text);
    }
    await eventually(() => [A.switched, A.walking].every((id) => fake.sent(id, "gather").length > 0), 45_000, "both at work");
    await wait(12_000);
    for (const id of [A.switched, A.walking]) {
      assert.equal(fake.sent(id, "travel_to_district").length, 0, kinds(id).join(", "));
      await lite.post(`/api/control/${encodeURIComponent(id)}`, { op: "release" });
    }
  });
});
