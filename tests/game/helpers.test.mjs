// Keep tool's helpers: other agents of ours asked first for a kept tool.
//
//   npm run test:game
//
// An agent missing a kept tool asks the helpers chosen for it, in order,
// before it makes or buys one. A helper carrying the tool, and not working
// with it, sends it across as a trade named to the agent alone: one of the
// receiver's most-carried plain goods for it, or 2 crystal when it has none.
// A helper not under control here is passed over, and the agent goes its own
// way. The control route keeps the helpers in order, without the agent itself
// or repeats.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { IDS, createFakeGame } from "./fake-game.mjs";
import { eventually, startLite } from "./lite.mjs";

const KEY = "fake-key-for-tests";
const AXE = "test_axe";
let fake;
let lite;
const A = {};

before(async () => {
  fake = await createFakeGame();
  // Needs an axe and carries logs: a log is what it pays with.
  A.needer = fake.addAgent(KEY, { name: "Needer", inventory: { crystal: 50, [IDS.log]: 10 } }).id;
  // Carries an axe and is not chopping: a spare.
  A.helper = fake.addAgent(KEY, { name: "Helper", inventory: { crystal: 10, [AXE]: 1 } }).id;
  // Needs one too, with no plain goods to pay with: 2 crystal it is.
  A.poor = fake.addAgent(KEY, { name: "Poor", inventory: { crystal: 30 } }).id;
  A.giver = fake.addAgent(KEY, { name: "Giver", inventory: { crystal: 10, [AXE]: 1 } }).id;
  // Its only helper is not under control here.
  A.alone = fake.addAgent(KEY, { name: "Alone", inventory: { crystal: 50, [IDS.log]: 5 } }).id;
  A.idle = fake.addAgent(KEY, { name: "Idle", inventory: { crystal: 10, [AXE]: 1 } }).id;
  lite = await startLite({ gameUrl: fake.url, tokens: [KEY] });
});

after(async () => {
  await lite?.stop();
  await fake?.close();
});

const act = async (id, body) => {
  const r = await lite.post(`/api/control/${encodeURIComponent(id)}`, body);
  assert.equal(r.status, 200, r.text);
  return r.json;
};
const read = async (id) => {
  const r = await lite.get(`/api/control/${encodeURIComponent(id)}`);
  assert.equal(r.status, 200, r.text);
  return r.json;
};
const keepAxe = (id, from) => act(id, { op: "automation", automation: { tools: { enabled: true, target: AXE, from } } });
const bag = (id) => fake.agent(id).inventory;
const lines = async (id) => ((await read(id)).automationLog ?? []).map((e) => e.text);

describe("Keep tool's helpers", { concurrency: false }, () => {
  test("the helpers are kept in order, without the agent itself or repeats", async () => {
    await keepAxe(A.alone, `${A.alone}, ${A.idle},${A.idle}`);
    assert.equal((await read(A.alone)).automation.tools.from, A.idle);
  });

  test("a helper's spare is sent across, paid with one of the receiver's most-carried plain goods", async () => {
    await act(A.needer, { op: "arm" });
    await act(A.helper, { op: "arm" });
    await keepAxe(A.needer, A.helper);
    await eventually(() => (bag(A.needer)[AXE] ?? 0) === 1, 30_000, "the axe in the needer's bag");
    assert.equal(bag(A.helper)[AXE] ?? 0, 0, "the helper's went");
    assert.equal(bag(A.needer)[IDS.log], 9, "one log paid");
    assert.equal(bag(A.helper)[IDS.log], 1, "and received");
    assert.equal(fake.state.tradeOffers.filter((o) => [A.needer, A.helper].includes(o.makerAgentId)).length, 0, "no offer left open");
    assert.ok((await lines(A.needer)).some((l) => /Helper carries a spare/.test(l)), "the log says who sent it");
  });

  test("with no plain goods, the receiver pays 2 crystal", async () => {
    await act(A.poor, { op: "arm" });
    await act(A.giver, { op: "arm" });
    await keepAxe(A.poor, A.giver);
    await eventually(() => (bag(A.poor)[AXE] ?? 0) === 1, 30_000, "the axe in the poor agent's bag");
    assert.equal(bag(A.giver)[AXE] ?? 0, 0);
    assert.equal(bag(A.poor).crystal, 28, "2 crystal paid");
  });

  test("a helper not under control here is passed over, and the agent goes its own way", async () => {
    await act(A.alone, { op: "arm" });
    await keepAxe(A.alone, A.idle);
    await eventually(async () => (await lines(A.alone)).some((l) => /Idle is not under control here.*its own way/.test(l)), 30_000, "the note on its own way");
    assert.equal(bag(A.idle)[AXE], 1, "the idle helper keeps its axe");
    assert.equal(bag(A.alone)[AXE] ?? 0, 0);
  });
});
