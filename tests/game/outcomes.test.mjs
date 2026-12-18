// What Lite says became of an action, with the game's timing: a refusal kept for half a second, a game clock that
// is not this PC's, an answer that never comes, a sender paid while it sends. From a peer review of 2026-12-17, whose
// scenarios found each of these on 0.1.9.
//
//   npm run test:game        (after npm run build; or LITE_TEST_SERVER=<server.js>)
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { IDS, createFakeGame } from "./fake-game.mjs";
import { eventually, startLite } from "./lite.mjs";

const KEY = "fake-key-for-tests";
let fake;
let lite;
const A = {};

before(async () => {
  fake = await createFakeGame();
  for (const name of ["clockBehind", "clockAhead", "lateRefusal", "paidMeanwhile", "receiver", "unconfirmedSend", "unanswered", "keepsFood", "saleOnce"]) {
    A[name] = fake.addAgent(KEY, { name }).id;
  }
  lite = await startLite({ gameUrl: fake.url, tokens: [KEY] });
});

after(async () => {
  await lite?.stop();
  await fake?.close();
});

const act = (id, body) => lite.post(`/api/control/${encodeURIComponent(id)}`, body);
async function arm(id) {
  const r = await act(id, { op: "arm" });
  assert.equal(r.status, 200, `arm ${id}: ${r.text}`);
}
const logOf = async (id) => (await lite.get(`/api/control/${encodeURIComponent(id)}`)).json?.automationLog ?? [];
const ledgerOf = async (id) => (await lite.get(`/api/snapshot/${encodeURIComponent(id)}`)).json?.transactionLog ?? [];

describe("refusals, kept by the game for half a second", () => {
  // The stand-in keeps every event for 500 ms, as the real game does (measured 2026-12-17).
  test("a refusal is seen with the game's clock three seconds behind this PC's", async () => {
    await arm(A.clockBehind);
    fake.state.gameClockAheadMs = -3_000;
    fake.refuseNext("craft", "No bench here.");
    try {
      const r = await act(A.clockBehind, { op: "action", action: { kind: "craft", recipeId: IDS.planks, batches: 1 } });
      assert.equal(r.json?.status, "failed", r.text);
      assert.match(r.json.detail, /No bench here/);
    } finally {
      fake.state.gameClockAheadMs = 0;
    }
  });

  test("a refusal is seen with the game's clock three seconds ahead", async () => {
    await arm(A.clockAhead);
    fake.state.gameClockAheadMs = 3_000;
    fake.refuseNext("craft", "No bench here.");
    try {
      const r = await act(A.clockAhead, { op: "action", action: { kind: "craft", recipeId: IDS.planks, batches: 1 } });
      assert.equal(r.json?.status, "failed", r.text);
    } finally {
      fake.state.gameClockAheadMs = 0;
    }
  });

  test("a refusal that comes seconds later, during the walk, is seen", async () => {
    await arm(A.lateRefusal);
    fake.state.noEffect.add("trade");
    // 6.7 s: between two of 0.1.9's looks, every two seconds, which saw it only when one fell on it.
    fake.refuseNext("trade", "The merchant left.", { afterMs: 6_700 });
    try {
      const started = Date.now();
      const r = await act(A.lateRefusal, { op: "buy", merchantName: "Test Merchant", itemId: IDS.log, batches: 1 });
      assert.equal(r.json?.status, "failed", r.text);
      assert.match(r.json.detail, /The merchant left/);
      assert.ok(Date.now() - started < 15_000, "said within seconds of the refusal, not at the end of the wait");
    } finally {
      fake.state.noEffect.delete("trade");
    }
  });
});

describe("a crystal send", () => {
  test("one that lands while a pull pays the sender is confirmed, by the receiver's crystal", async () => {
    await arm(A.paidMeanwhile);
    fake.agent(A.paidMeanwhile).inventory.crystal = 1_000;
    // A job's pull paying the sender in the same moment: its crystal falls by less than was sent.
    fake.onAction = (a, action) => {
      if (a.id === A.paidMeanwhile && action.kind === "crystal_transfer") a.inventory.crystal += 30;
    };
    try {
      const r = await act(A.paidMeanwhile, { op: "transfer", recipientAgentId: A.receiver, quantity: 100 });
      assert.equal(r.json?.status, "confirmed", r.text);
      assert.equal(fake.sent(A.paidMeanwhile, "crystal_transfer").length, 1);
    } finally {
      fake.onAction = null;
    }
  });

  test("one not seen to land is in the ledger as it goes, says to look first, and is not sent again", async () => {
    await arm(A.unconfirmedSend);
    fake.agent(A.unconfirmedSend).inventory.crystal = 1_000;
    fake.state.noEffect.add("crystal_transfer");
    try {
      const sending = act(A.unconfirmedSend, { op: "transfer", recipientAgentId: A.receiver, quantity: 100 });
      // A line before the answer: a restart during the wait would keep it.
      const line = await eventually(
        async () => (await ledgerOf(A.unconfirmedSend)).find((e) => e.kind === "crystal_transfer"),
        10_000,
        "a ledger line while the send is still out",
      );
      assert.equal(line.status, "pending");
      assert.match(line.detail, /100 crystal going, not confirmed yet/);

      const r = await sending;
      assert.equal(r.json?.status, "pending", r.text);
      assert.match(r.json.detail, /Look at .+'s crystal before sending again/);
      const lines = (await ledgerOf(A.unconfirmedSend)).filter((e) => e.kind === "crystal_transfer");
      assert.equal(lines.length, 1, "one line, settled in place");
      assert.equal(lines[0].status, "pending");

      // Pressed again: held, and nothing goes.
      const again = await act(A.unconfirmedSend, { op: "transfer", recipientAgentId: A.receiver, quantity: 100 });
      assert.equal(again.status, 409, again.text);
      assert.match(again.json?.error ?? "", /held.+Nothing was sent/);
      assert.equal(fake.sent(A.unconfirmedSend, "crystal_transfer").length, 1);
    } finally {
      fake.state.noEffect.delete("crystal_transfer");
    }
  });

  test("one the game takes but never answers is pending, never 'not sent'", async () => {
    await arm(A.unanswered);
    fake.agent(A.unanswered).inventory.crystal = 1_000;
    // Taken at once, answered after Lite has stopped waiting (20 s).
    fake.state.slowAnswer.set("crystal_transfer", 25_000);
    try {
      const r = await act(A.unanswered, { op: "transfer", recipientAgentId: A.receiver, quantity: 50 });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json?.status, "pending", r.text);
      assert.match(r.json.detail, /did not answer.+may have gone through/);
      const line = (await ledgerOf(A.unanswered)).find((e) => e.kind === "crystal_transfer");
      assert.equal(line?.status, "pending", JSON.stringify(line));
    } finally {
      fake.state.slowAnswer.delete("crystal_transfer");
    }
  });
});

describe("the sell switch", () => {
  // A buyer for food, so that selling it is possible at all.
  const foodBuyer = {
    entityType: "npc",
    kind: "merchant",
    name: "Test Fishmonger",
    offer: { acceptsItemId: IDS.food, acceptsQuantity: 1, paysItemId: "crystal", paysQuantity: 2, summary: "1 food for 2 crystal" },
    position: { spaceId: "central", x: 44, y: 52 },
    source: "test",
    trade: { batchMultiple: 1, itemId: IDS.food, merchantName: "Test Fishmonger", minQuantity: 1 },
  };

  test("leaves the food alone, with Eat on and Keep food off", async () => {
    const a = fake.agent(A.keepsFood);
    a.inventory = { crystal: 0, [IDS.plank]: 30, [IDS.food]: 40 };
    // Planks slow it down, and nobody buys planks: 0.1.9 sold the food instead.
    a.load = { state: "heavy", workSpeedPercent: 70, heaviestItem: IDS.plank };
    fake.state.merchants.push(foodBuyer);
    try {
      await act(A.keepsFood, { op: "automation", automation: { sell: { enabled: true, threshold: 90 }, eat: { enabled: true } } });
      // Its look at the bag, not the note that it was switched on, which may come first.
      const first = await eventually(
        async () => (await logOf(A.keepsFood)).find((l) => l.rule === "sell" && /nobody is buying it, nor anything else/.test(l.text)),
        45_000,
        "the sell switch to find no buyer for the planks",
      );
      assert.ok(first);
      // Food the heaviest now: kept, as Eat is on (Keep food's 50, and it carries 40).
      a.load = { state: "heavy", workSpeedPercent: 70, heaviestItem: IDS.food };
      const kept = await eventually(async () => (await logOf(A.keepsFood)).find((l) => l.rule === "sell" && /Keeping 40 food to eat/.test(l.text)), 45_000, "the food kept");
      assert.ok(kept);
      assert.equal(fake.sent(A.keepsFood, "trade").length, 0, "no food sold");
      assert.equal(a.inventory[IDS.food], 40);
    } finally {
      fake.state.merchants.splice(fake.state.merchants.indexOf(foodBuyer), 1);
      await act(A.keepsFood, { op: "release" });
    }
  });

  test("a sale not seen to land is offered once, not every pass", async () => {
    const a = fake.agent(A.saleOnce);
    a.load = { state: "heavy", workSpeedPercent: 70 };
    a.inventory[IDS.log] = 20;
    fake.state.noEffect.add("trade");
    try {
      await act(A.saleOnce, { op: "automation", automation: { sell: { enabled: true, threshold: 90 } } });
      await eventually(() => fake.sent(A.saleOnce, "trade").length > 0, 45_000, "the sell switch to act");
      // Its wait for the sale (a minute), and the passes after it.
      const line = await eventually(
        async () => (await logOf(A.saleOnce)).find((l) => l.rule === "sell" && /not confirmed yet, so not offered there again/.test(l.text)),
        120_000,
        "the sale's unconfirmed line",
      );
      assert.ok(line);
      await new Promise((r) => setTimeout(r, 40_000));
      assert.equal(fake.sent(A.saleOnce, "trade").length, 1, "offered once");
    } finally {
      fake.state.noEffect.delete("trade");
      await act(A.saleOnce, { op: "release" });
    }
  });
});
