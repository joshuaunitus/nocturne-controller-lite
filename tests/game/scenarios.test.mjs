// Lite against the fake game: what it sends, and what it says happened.
//
//   npm run test:game        (after npm run build; or LITE_TEST_SERVER=<server.js>)
//
// One fake game and one Lite server for the whole file, an agent of its own for
// each scenario, so they cannot disturb one another. Each scenario checks one
// of the game's rules, from its skill text, against what reached the "game".
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { IDS, LOCKED_REASON, createFakeGame } from "./fake-game.mjs";
import { eventually, startLite } from "./lite.mjs";

const KEY = "fake-key-for-tests";
let fake;
let lite;
const A = {};

before(async () => {
  fake = await createFakeGame();
  // Every agent up front: Lite learns a key's agents when it reads the key.
  for (const name of ["surface", "eat", "craftRefused", "tradeRefused", "tradeOk", "saleLine", "buyOk", "wornLimit", "quest", "locked", "working", "fleet", "heal", "sell", "queue", "join", "shout", "stage", "letGo", "letGoFleet", "keptOn"]) {
    A[name] = fake.addAgent(KEY, { name }).id;
  }
  lite = await startLite({ gameUrl: fake.url, tokens: [KEY] });
});

after(async () => {
  await lite?.stop();
  await fake?.close();
});

const control = (id) => lite.get(`/api/control/${encodeURIComponent(id)}`);
const act = (id, body) => lite.post(`/api/control/${encodeURIComponent(id)}`, body);
async function arm(id) {
  const r = await act(id, { op: "arm" });
  assert.equal(r.status, 200, `arm ${id}: ${r.text}`);
}
const logOf = async (id) => (await control(id)).json?.automationLog ?? [];

describe("the harness", () => {
  test("Lite reads an agent from the fake game", async () => {
    const r = await control(A.surface);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.offline, false);
    assert.ok(r.json.surface, "an action surface");
    assert.ok(Array.isArray(r.json.surface.districts) && r.json.surface.districts.length > 0, "districts on the surface");
  });

  test("a hand-sent eat lands, with the session token, and is confirmed", async () => {
    await arm(A.eat);
    const r = await act(A.eat, { op: "action", action: { kind: "eat" } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.status, "confirmed", r.text);
    const sent = fake.sent(A.eat, "eat");
    assert.equal(sent.length, 1);
    assert.match(sent[0].token, /^session-/, "actions carry the lease's token, never the API key");
  });
});

describe("rule misses", () => {
  // 1. "outcome.status: "confirmed" means a matching success event was observed."
  test("1a. a refused craft is failed, even while the bag changes for another reason", async () => {
    await arm(A.craftRefused);
    fake.refuseNext("craft", "No bench here.");
    // A job's pull landing meanwhile: one more log.
    fake.onAction = (a, action) => {
      if (a.id === A.craftRefused && action.kind === "craft") a.inventory[IDS.log] += 1;
    };
    try {
      const r = await act(A.craftRefused, { op: "action", action: { kind: "craft", recipeId: IDS.planks, batches: 1 } });
      assert.equal(r.json?.status, "failed", r.text);
      assert.match(r.json.detail ?? "", /No bench here/);
    } finally {
      fake.onAction = null;
    }
  });

  test("1b. a refused trade is failed, even while crystal arrives from elsewhere", async () => {
    await arm(A.tradeRefused);
    fake.refuseNext("trade", "The merchant is gone.");
    fake.onAction = (a, action) => {
      if (a.id === A.tradeRefused && action.kind === "trade") a.inventory.crystal += 50;
    };
    try {
      const r = await act(A.tradeRefused, { op: "buy", merchantName: "Test Merchant", itemId: IDS.log, batches: 1 });
      assert.equal(r.json?.status, "failed", r.text);
    } finally {
      fake.onAction = null;
    }
  });

  test("1c. an accepted sale is still confirmed", async () => {
    await arm(A.tradeOk);
    const r = await act(A.tradeOk, { op: "buy", merchantName: "Test Merchant", itemId: IDS.log, batches: 1 });
    assert.equal(r.json?.status, "confirmed", r.text);
  });

  test("1c2. a sale's line names what it handed over and what came back, not the rest of the bag", async () => {
    await arm(A.saleLine);
    // Something else landing in the bag meanwhile, as hacking once put its packets in a sale's line (2026-12-11).
    fake.onAction = (a, action) => {
      if (a.id === A.saleLine && action.kind === "trade") a.inventory[IDS.plank] = (a.inventory[IDS.plank] ?? 0) + 2;
    };
    try {
      // 5 logs at 3 crystal each, less the depot's 3%: 14.
      const r = await act(A.saleLine, { op: "buy", merchantName: "Test Merchant", itemId: IDS.log, batches: 5 });
      assert.equal(r.json?.status, "confirmed", r.text);
      assert.equal(r.json.detail, "Crystal +14, Log −5");
      const log = (await lite.get(`/api/snapshot/${encodeURIComponent(A.saleLine)}`)).json?.transactionLog ?? [];
      assert.equal(log.find((e) => e.kind === "trade")?.detail, "Test Merchant — Crystal +14, Log −5");
    } finally {
      fake.onAction = null;
    }
  });

  test("1c3. a craft of what the agent already carries (or wears) in full is refused with the game's reason", async () => {
    await arm(A.wornLimit);
    fake.agent(A.wornLimit).limitReached = true;
    try {
      const r = await act(A.wornLimit, { op: "craft-queue", recipeId: IDS.planks, batches: 1 });
      assert.equal(r.status, 400, r.text);
      assert.match(r.json?.error ?? "", /counts one worn as well as the bag's/);
      assert.equal(fake.sent(A.wornLimit, "craft").length, 0, "no craft sent");
    } finally {
      fake.agent(A.wornLimit).limitReached = false;
    }
  });

  test("1d. an accepted buy (crystal handed over, as the game's buys are) is confirmed", async () => {
    await arm(A.buyOk);
    const r = await act(A.buyOk, { op: "buy", merchantName: "Test Grocer", itemId: "crystal", batches: 1 });
    assert.equal(r.json?.status, "confirmed", r.text);
    assert.equal(fake.sent(A.buyOk, "trade")[0]?.action.quantity, 58, "the quantity is crystal");
  });

  test("1e. a quest delivery is confirmed by the game counting it done", async () => {
    await arm(A.quest);
    const r = await act(A.quest, { op: "action", action: { kind: "deliver_quest", questId: IDS.quest } });
    assert.equal(r.json?.status, "confirmed", r.text);
  });

  // 2 and 13. "A common action has no effect during a live event."
  test("2. while a live event locks the agent, Lite sends no common action, and says why", async () => {
    await arm(A.locked);
    fake.lock(A.locked);
    try {
      for (const body of [
        { op: "action", action: { kind: "equip", itemId: IDS.heal } },
        { op: "action", action: { kind: "move_to", destination: { spaceId: "central", x: 41, y: 52 } } },
        { op: "buy", merchantName: "Test Merchant", itemId: IDS.log, batches: 1 },
        { op: "transfer", recipientAgentId: A.surface, quantity: 5 },
      ]) {
        const r = await act(A.locked, body);
        assert.equal(r.status, 409, `${JSON.stringify(body)} → ${r.status} ${r.text}`);
        assert.match(r.json?.error ?? "", /live event/i);
      }
      assert.deepEqual(fake.sent(A.locked).map((s) => s.action.kind), []);
    } finally {
      fake.lock(A.locked, false);
    }
  });

  // 3. Work while already working sends a second perform_job, which never confirms.
  test("3. perform_job is not sent while the agent is already working", async () => {
    await arm(A.working);
    fake.agent(A.working).isPerformingJob = true;
    const r = await act(A.working, { op: "action", action: { kind: "perform_job" } });
    assert.equal(r.status, 409, r.text);
    assert.match(r.json?.error ?? "", /already working/i);
    assert.equal(fake.sent(A.working, "perform_job").length, 0);
  });

  // 6. Fleet "Eat now" takes no lease and sends nothing to a locked agent.
  test("6. fleet Eat now leaves a locked agent alone", async () => {
    fake.lock(A.fleet);
    try {
      const r = await lite.post("/api/fleet", { op: "eat", agentIds: [A.fleet] });
      assert.equal(r.status, 200, r.text);
      const row = r.json?.results?.find?.((x) => x.agentId === A.fleet) ?? r.json?.[0] ?? r.json;
      assert.equal(row?.ok, false, r.text);
      assert.match(row?.text ?? "", /live event/i);
      assert.equal(fake.sent(A.fleet).length, 0);
      assert.ok(!fake.state.sessionsOpened.includes(A.fleet), "no lease taken");
    } finally {
      fake.lock(A.fleet, false);
    }
  });

  // 7. The heal switch records "used" only for a heal that landed.
  test("7. a refused heal is a note with the game's reason, not 'used'", async () => {
    const a = fake.agent(A.heal);
    a.health = 40;
    fake.refuseNext("use_item", "Cannot use that now.");
    await act(A.heal, { op: "automation", automation: { heal: { enabled: true, threshold: 60 } } });
    await eventually(() => fake.sent(A.heal, "use_item").length > 0, 30_000, "the heal switch to act");
    const line = await eventually(async () => (await logOf(A.heal)).find((l) => l.rule === "heal" && /Cannot use that now|refused/i.test(l.text)), 20_000, "a heal line with the reason");
    assert.equal(line.kind, "note", JSON.stringify(line));
    const used = (await logOf(A.heal)).filter((l) => l.rule === "heal" && l.kind === "acted" && /used/i.test(l.text));
    assert.deepEqual(used, [], "no 'used' line for a refused heal");
    await act(A.heal, { op: "release" });
  });

  // 8. The sell switch records "sold" only for a sale that landed.
  test("8. a refused sale is a note with the game's reason, not 'sold'", async () => {
    const a = fake.agent(A.sell);
    a.load = { state: "heavy", workSpeedPercent: 70 };
    a.inventory[IDS.log] = 20;
    fake.refuseNext("trade", "Merchant closed.");
    await act(A.sell, { op: "automation", automation: { sell: { enabled: true, threshold: 90 } } });
    await eventually(() => fake.sent(A.sell, "trade").length > 0, 30_000, "the sell switch to act");
    const line = await eventually(async () => (await logOf(A.sell)).find((l) => l.rule === "sell" && /Merchant closed|refused/i.test(l.text)), 70_000, "a sell line with the reason");
    assert.equal(line.kind, "note", JSON.stringify(line));
    const sold = (await logOf(A.sell)).filter((l) => l.rule === "sell" && l.kind === "acted" && /\bsold\b/i.test(l.text));
    assert.deepEqual(sold, [], "no 'sold' line for a refused sale");
    await act(A.sell, { op: "release" });
  });

  // 10. The craft queue sends no craft while a live event locks the agent.
  test("10. the craft queue waits out a live event", async () => {
    await arm(A.queue);
    fake.lock(A.queue);
    try {
      const r = await act(A.queue, { op: "craft-queue", recipeId: IDS.planks, batches: 2 });
      assert.equal(r.status, 200, r.text);
      await new Promise((res) => setTimeout(res, 12_000));
      assert.equal(fake.sent(A.queue, "craft").length, 0, "no craft sent while locked");
    } finally {
      fake.lock(A.queue, false);
      await act(A.queue, { op: "craft-queue-clear" });
    }
  });

  // 11. An agent held by one event's lock is not signed up for another.
  test("11. no sign-up for another event while one locks the agent", async () => {
    await arm(A.join);
    fake.lock(A.join, true, ["vote"]);
    fake.state.liveEvents = [{ eventId: "event-B", kind: "talent_show", status: "open", phase: "signup", participants: [], rapBattle: null }];
    try {
      const r = await lite.post(`/api/live-events/${encodeURIComponent(A.join)}`, { eventId: "event-B", actionType: "join", payload: { requestedRole: "audience" } });
      assert.notEqual(r.status, 200, r.text);
      assert.equal(fake.sent(A.join, "event_action").length, 0);
    } finally {
      fake.lock(A.join, false);
      fake.state.liveEvents = [];
    }
  });

  // 12. A shout the city never echoed is not in the shout log as said.
  test("12. an unconfirmed shout is not logged as said", async () => {
    fake.state.noEffect.add("shout_message");
    try {
      const text = `test shout ${Date.now()}`;
      const r = await lite.post(`/api/social/${encodeURIComponent(A.shout)}`, { op: "shout", text });
      assert.equal(r.json?.status ?? r.json?.outcome?.status, "pending", r.text);
      const log = await lite.get("/api/shouts");
      assert.ok(!log.text.includes(text), "the pending shout is not in the log");
    } finally {
      fake.state.noEffect.delete("shout_message");
    }
  });

  // 13. A Map or stage walk is not sent while a live event locks the agent.
  test("13. a solo stage walk is refused while locked", async () => {
    await arm(A.stage);
    fake.lock(A.stage);
    try {
      const r = await lite.post("/api/stage", { op: "solo", agentId: A.stage, spaceId: "central", slot: { x: 41, y: 53 } });
      await new Promise((res) => setTimeout(res, 3_000));
      assert.equal(fake.sent(A.stage, "move_to").length, 0, `no walk sent: ${r.text}`);
      assert.notEqual(r.status, 200, r.text);
    } finally {
      fake.lock(A.stage, false);
    }
  });

  // 14. Release drops the craft queue: a job left running took the agent back for its next order, from whatever had
  // it by then (2026-12-15, two agents released in one controller and taken in another). Only the button drops it.
  const longQueue = async (id) => {
    fake.agent(id).inventory[IDS.log] = 5_000;
    await arm(id);
    for (const batches of [2_000, 300]) {
      const r = await act(id, { op: "craft-queue", recipeId: IDS.planks, batches });
      assert.equal(r.status, 200, r.text);
    }
    assert.ok(await eventually(() => fake.sent(id, "craft").length >= 1, 15_000), "the queue's first order is sent");
  };
  const letGo = async (id) => {
    const crafts = fake.sent(id, "craft").length;
    const sessions = fake.state.sessionsOpened.filter((x) => x === id).length;
    // Two of the queue's looks, and more.
    await new Promise((res) => setTimeout(res, 14_000));
    assert.equal(fake.sent(id, "craft").length, crafts, "no order after the release");
    assert.equal(fake.state.sessionsOpened.filter((x) => x === id).length, sessions, "control is not taken back");
    const c = (await control(id)).json;
    assert.equal(c.control.armed, false);
    assert.equal(c.craftJob, null, "no job left");
    assert.deepEqual(c.craftQueue.items, [], "nothing waiting");
    assert.match((await logOf(id)).find((l) => /craft queue was dropped/.test(l.text))?.text ?? "", /of 2,000 made; 300 × Saw Planks/, "the log says what went");
  };

  test("14a. Release on the agent's page drops its craft queue, and the agent stays released", async () => {
    await longQueue(A.letGo);
    const r = await act(A.letGo, { op: "release" });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.armed, false);
    await letGo(A.letGo);
  });

  test("14b. so does Release on the Agents page", async () => {
    await longQueue(A.letGoFleet);
    const r = await lite.post("/api/fleet", { op: "release", agentIds: [A.letGoFleet] });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.results[0].text, "Handed back, its craft queue dropped (2 crafts).");
    await letGo(A.letGoFleet);
  });

  test("14c. All Off leaves the craft queue to carry on", async () => {
    await longQueue(A.keptOn);
    const r = await lite.post("/api/fleet", { op: "pause", agentIds: [A.keptOn] });
    assert.equal(r.status, 200, r.text);
    const crafts = fake.sent(A.keptOn, "craft").length;
    assert.ok(await eventually(() => fake.sent(A.keptOn, "craft").length > crafts, 20_000), "its next order goes out");
    await act(A.keptOn, { op: "release" });
  });
});

export { LOCKED_REASON };
