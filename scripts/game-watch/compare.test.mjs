// The game check against a small made-up game, whole and then altered the way
// an update might. The world is the stand-in game's (tests/game/world.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";

import { breaks, changes, inBrief } from "./compare.mjs";
import { replay } from "./replay.mjs";
import { makeWorld } from "../../tests/game/world.mjs";

const game = () => {
  const agent = {
    id: "user-agent-a", name: "A", profession: "miner", status: "idle", aiMode: "open", externalControllerActive: true, isPerformingJob: false,
    position: { spaceId: "central", x: 40, y: 52 }, activeAction: null, activeModule: null, vitals: { health: 100, maxHealth: 100 },
  };
  const inventory = { agent: structuredClone(agent), tick: 1, inventory: { log: 3 }, load: { state: "normal", workSpeedPercent: 100 } };
  return {
    missing: [],
    skill: { version: "1", text: "a" },
    notes: ["One"],
    shared: {
      bootstrap: { staticVersion: "1", dynamicWorld: { tick: 1, tickRateMs: 500, agents: [agent], enemies: [], resourceNodes: [], transitRoutes: [] } },
      "static-world": makeWorld(),
    },
    agents: [{ id: agent.id, reads: { inventory }, gone: [] }],
  };
};

test("the game as it is breaks nothing, and is not new", () => {
  assert.deepEqual(breaks(game()), []);
  assert.deepEqual(changes(inBrief(game()), game()), []);
});

test("places Lite cannot walk to are caught", () => {
  const g = game();
  Object.assign(g.shared.bootstrap.dynamicWorld.agents[0].position, { x: 40.5, z: 0 });
  assert.match(breaks(g).join(), /between tiles/);
  assert.match(changes(inBrief(game()), g).join(), /position\.z/);
  g.shared.bootstrap.dynamicWorld.agents[0].position = { spaceId: "elsewhere", x: 1, y: 1 };
  assert.match(breaks(g).join(), /places the world file does not have/);
});

test("a changed field, ground and tick are caught", () => {
  const g = game();
  g.agents[0].reads.inventory.inventory = [{ itemId: "log", quantity: 3 }];
  delete g.shared["static-world"].staticWorld.grids;
  g.shared.bootstrap.dynamicWorld.tickRateMs = 250;
  const said = breaks(g).join("\n");
  for (const re of [/inventory is now list/, /grids is gone/, /tick is 250 ms/]) assert.match(said, re);
});

test("new rules, notes and maps are new, not broken", () => {
  const g = game();
  g.skill.version = "2";
  g.notes = ["Two", "One"];
  const w = g.shared["static-world"].staticWorld;
  w.spaces.push({ ...w.spaces[0], id: "neon" });
  w.grids.neon = w.grids[w.spaces[0].id];
  assert.deepEqual(breaks(g), []);
  const said = changes(inBrief(game()), g).join("\n");
  for (const re of [/new version: 2/, /release notes: Two/, /New map: neon/]) assert.match(said, re);
});

test("what was empty before is not called new", () => {
  const was = game();
  was.agents[0].reads.inventory.done = [];
  const g = game();
  g.agents[0].reads.inventory.done = ["x"];
  assert.deepEqual(changes(inBrief(was), g), []);
});

test("a saved game is served again, and nothing else", async () => {
  const s = await replay(new Map([["/a?b=1", { status: 200, type: "application/json", body: "{}" }]]));
  try {
    assert.equal(await (await fetch(`${s.url}/a?b=1`)).text(), "{}");
    assert.equal((await fetch(`${s.url}/other`)).status, 404);
    assert.equal((await fetch(`${s.url}/a?b=1`, { method: "POST" })).status, 404);
  } finally {
    await s.close();
  }
});
