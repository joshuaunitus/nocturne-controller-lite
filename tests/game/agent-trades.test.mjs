// Trades between agents (skill 2026-12-10, the Trade Hall).
//
//   npm run test:game
//
// Lite reads the offers an agent can act on (/api/trades), and sends an
// offer, an accept and a cancel as actions, by hand, each confirmed by what
// it changes: an offer by its appearing on the list (handing back its id), a
// cancel by its leaving it, an accept by the bag. A refusal comes back as one,
// in the game's words; an offer the game is sure to refuse (five open already)
// is refused at once and never sent. Each lands in the record as an agent
// trade, naming only what the trade itself moved; an offer of ours taken says
// so in its maker's ledger, and the trade reads "Traded" in the item log.
// Then the Inventory tab's look across our bags (/api/bags), and the Trade
// tab's orders, kept per agent.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { IDS, createFakeGame } from "./fake-game.mjs";
import { startLite } from "./lite.mjs";

const KEY = "fake-key-for-tests";
let fake;
let lite;
const A = {};

before(async () => {
  fake = await createFakeGame();
  A.maker = fake.addAgent(KEY, { name: "Maker", inventory: { crystal: 1000, [IDS.log]: 40 } }).id;
  A.taker = fake.addAgent(KEY, { name: "Taker", inventory: { crystal: 5000 } }).id;
  A.stranger = fake.addAgent("someone-elses-key", { name: "Stranger", inventory: { crystal: 10, [IDS.plank]: 30 } }).id;
  // Someone else's offer, open to anyone: 30 planks for 200 crystal.
  fake.state.tradeOffers.push({
    offerId: "offer-stranger",
    makerAgentId: A.stranger,
    giveItemId: IDS.plank,
    giveQuantity: 30,
    wantItemId: "crystal",
    wantQuantity: 200,
    takerAgentId: null,
    createdAtMs: Date.now(),
    expiresAtMs: Date.now() + 24 * 3600_000,
  });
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
const view = async (id) => {
  const r = await lite.get(`/api/trades/${encodeURIComponent(id)}`);
  assert.equal(r.status, 200, r.text);
  return r.json;
};
const record = async (id) => (await lite.get(`/api/snapshot/${encodeURIComponent(id)}`)).json.transactionLog ?? [];

describe("trades between agents", { concurrency: false }, () => {
  let offerId;

  test("not under control: the public market, read with no token, rather than a lease borrowed for a look", async () => {
    const leases = fake.state.sessionsOpened.length;
    const r = await lite.get(`/api/trades/${encodeURIComponent(A.taker)}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.publicOnly, true);
    assert.equal(r.json.openOwn, null);
    assert.ok(r.json.offers.some((o) => o.offerId === "offer-stranger"), "the public offer is there");
    assert.equal(fake.state.sessionsOpened.length, leases, "no lease taken for the look");
  });

  test("the view: offers it can act on, named, with what it holds and what it can ask for", async () => {
    await act(A.taker, { op: "arm" });
    const v = await view(A.taker);
    const o = v.offers.find((x) => x.offerId === "offer-stranger");
    assert.ok(o, "the stranger's public offer is listed");
    assert.equal(o.makerName, "Stranger");
    assert.equal(o.mine, false);
    assert.equal(o.makerOurs, false);
    assert.equal(o.takerReceives, 30);
    assert.equal(v.openOwn, 0);
    assert.deepEqual(v.rules, { maxOpen: 5, openHours: 24, crystalFeePercent: 3 });
    assert.equal(v.bag[0].id, "crystal", "crystal first in the bag");
    assert.ok(v.catalog.some((i) => i.id === IDS.log), "logs can be asked for");
  });

  test("the view says what each item in an offer is: its recipe as the game's content has it, and what the agent holds", async () => {
    const v = await view(A.taker);
    const f = v.facts?.[IDS.plank];
    assert.ok(f, "the plank on offer has its facts");
    assert.deepEqual(
      { ...f.recipe, inputs: f.recipe?.inputs.map((i) => ({ id: i.id, name: i.name, quantity: i.quantity, holds: i.holds })) },
      { name: "Saw Planks", skill: "crafting", level: 1, station: "Workbench", makes: 2, inputs: [{ id: IDS.log, name: "Log", quantity: 1, holds: 0 }] },
    );
    assert.equal(f.gear, null);
    assert.equal(f.use, null);
    assert.equal(f.tool, null);
    assert.equal(f.holds, 0, "the taker holds no planks");
    assert.deepEqual(f.usedIn, [], "no recipe takes planks");
    assert.equal(f.usedInCount, 0);
    assert.equal(v.facts.crystal, undefined, "crystal has none");
  });

  test("an offer to one agent: confirmed by its appearing, in the record", async () => {
    await act(A.maker, { op: "arm" });
    const out = await act(A.maker, {
      op: "action",
      action: { kind: "offer_trade", giveItemId: IDS.log, giveQuantity: 10, wantItemId: "crystal", wantQuantity: 300, takerAgentId: A.taker },
    });
    assert.equal(out.status, "confirmed", JSON.stringify(out));
    assert.match(out.detail, /Offer open/);
    const v = await view(A.maker);
    const mine = v.offers.filter((o) => o.mine);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].takerName, "Taker");
    assert.equal(mine[0].makerReceives, 291, "300 crystal less 3%, rounded down");
    assert.equal(v.openOwn, 1);
    offerId = mine[0].offerId;
    // The Inventory tab's send accepts by it, at once.
    assert.equal(out.offerId, offerId, "the new offer's id comes back with it");
    const line = (await record(A.maker)).find((e) => e.kind === "agent_trade");
    assert.ok(line, "an agent-trade line");
    assert.match(line.detail, /Offered 10 × .* for 300 × Crystal, to Taker/);
  });

  test("an item on offer says what it goes into: each recipe that takes it, by what it makes", async () => {
    const v = await view(A.maker);
    const log = v.facts?.[IDS.log];
    assert.ok(log, "the logs on offer have their facts");
    assert.deepEqual(
      log.usedIn.map((u) => ({ makes: u.makes.id, name: u.makes.name, takes: u.takes, skill: u.skill, level: u.level })),
      [{ makes: IDS.plank, name: "Plank", takes: 1, skill: "crafting", level: 1 }],
    );
    assert.equal(log.usedInCount, 1);
    assert.equal(log.recipe, null, "logs are gathered, not made");
    assert.equal(log.holds, 40, "the maker still holds its logs: an offer holds nothing back");
  });

  test("the taker sees it as made for it, and accepting moves both bags; its line names the maker and only the trade", async () => {
    const v = await view(A.taker);
    const o = v.offers.find((x) => x.offerId === offerId);
    assert.ok(o?.forMe, "made for the taker");
    assert.equal(o.makerOurs, true);
    // A craft's output landing beside the accept: the bag's change holds it, the trade's line must not (2026-12-11).
    fake.onAction = (a, action) => {
      if (a.id === A.taker && action.kind === "accept_trade") a.inventory[IDS.plank] = (a.inventory[IDS.plank] ?? 0) + 3;
    };
    let out;
    try {
      out = await act(A.taker, { op: "action", action: { kind: "accept_trade", offerId } });
    } finally {
      fake.onAction = null;
    }
    assert.equal(out.status, "confirmed", JSON.stringify(out));
    assert.equal(fake.agent(A.taker).inventory.crystal, 4700);
    assert.equal(fake.agent(A.taker).inventory[IDS.log], 10);
    assert.equal(fake.agent(A.maker).inventory.crystal, 1291);
    assert.equal(fake.agent(A.maker).inventory[IDS.log], 30);
    assert.equal(out.detail, "Log +10, Crystal −300");
    const line = (await record(A.taker)).find((e) => e.kind === "agent_trade");
    assert.equal(line?.detail, "Accepted Maker's offer — Log +10, Crystal −300");
    // The maker's side: named for the taker, the offer is in no public feed, so the accept says it.
    const taken = (await record(A.maker)).find((e) => e.offerEnd === "taken");
    assert.equal(taken?.offerId, offerId);
    assert.equal(taken?.detail, "Offer taken by Taker — 10 × Log for 300 × Crystal: Log −10, Crystal +291 after the fee");
    // In the item log, a trade with the maker, apart from what landed beside it.
    const items = await lite.get(`/api/items/${encodeURIComponent(A.taker)}`);
    const traded = (items.json?.log ?? []).find((l) => l.label === "Traded");
    assert.equal(traded?.with, "Maker", JSON.stringify(items.json?.log?.slice(0, 3)));
    assert.deepEqual(
      traded.changes.map((c) => c.delta).sort((a, b) => a - b),
      [-300, 10],
    );
  });

  test("a cancel: confirmed by the offer leaving the list", async () => {
    const opened = await act(A.maker, {
      op: "action",
      action: { kind: "offer_trade", giveItemId: IDS.log, giveQuantity: 5, wantItemId: IDS.plank, wantQuantity: 2 },
    });
    assert.equal(opened.status, "confirmed", JSON.stringify(opened));
    const id = (await view(A.maker)).offers.find((o) => o.mine)?.offerId;
    assert.ok(id);
    const out = await act(A.maker, { op: "action", action: { kind: "cancel_trade", offerId: id } });
    assert.equal(out.status, "confirmed", JSON.stringify(out));
    // Which offer, not "Offer withdrawn — Offer withdrawn".
    assert.equal(out.detail, "5 × Log for 2 × Plank");
    assert.equal((await record(A.maker)).find((e) => e.kind === "agent_trade")?.detail, "Offer withdrawn — 5 × Log for 2 × Plank");
    assert.equal((await view(A.maker)).openOwn, 0);
  });

  test("five open already: a sixth offer is refused at once, and never sent", async () => {
    // The most an agent may have open (docs: gameplay/agent-trades).
    const full = [0, 1, 2, 3, 4].map((i) => ({
      offerId: `offer-full-${i}`,
      makerAgentId: A.maker,
      giveItemId: IDS.log,
      giveQuantity: 1,
      wantItemId: "crystal",
      wantQuantity: 10 + i,
      takerAgentId: null,
      createdAtMs: Date.now(),
      expiresAtMs: Date.now() + 24 * 3600_000,
    }));
    fake.state.tradeOffers.push(...full);
    try {
      const sent = fake.sent(A.maker, "offer_trade").length;
      const started = Date.now();
      const out = await act(A.maker, {
        op: "action",
        action: { kind: "offer_trade", giveItemId: IDS.log, giveQuantity: 1, wantItemId: "crystal", wantQuantity: 50 },
      });
      const took = Date.now() - started;
      assert.equal(out.status, "failed", JSON.stringify(out));
      assert.match(out.detail, /already has 5 open offers/);
      assert.equal(fake.sent(A.maker, "offer_trade").length, sent, "nothing sent to the game");
      assert.ok(took < 2_000, `said at once, not after a look (${took} ms)`);
    } finally {
      fake.state.tradeOffers = fake.state.tradeOffers.filter((o) => !full.includes(o));
    }
  });

  test("an accept of a public offer past the agent's own read: checked by its terms, not by the bag", async () => {
    // The agent's read holds 100 offers at most; with more open, the newest public ones are only in the market.
    const filler = Array.from({ length: 100 }, (_, i) => ({
      offerId: `offer-filler-${i}`,
      makerAgentId: A.stranger,
      giveItemId: IDS.plank,
      giveQuantity: 1,
      wantItemId: "crystal",
      wantQuantity: 1000 + i,
      takerAgentId: null,
      createdAtMs: Date.now(),
      expiresAtMs: Date.now() + 24 * 3600_000,
    }));
    const late = { offerId: "offer-late", makerAgentId: A.stranger, giveItemId: IDS.plank, giveQuantity: 4, wantItemId: "crystal", wantQuantity: 40, takerAgentId: null, createdAtMs: Date.now(), expiresAtMs: Date.now() + 24 * 3600_000 };
    fake.state.tradeOffers.push(...filler, late);
    // Something else landing in the bag meanwhile: no proof of the accept, and no part of its line.
    fake.onAction = (a, action) => {
      if (a.id === A.taker && action.kind === "accept_trade") a.inventory[IDS.log] = (a.inventory[IDS.log] ?? 0) + 2;
    };
    try {
      const out = await act(A.taker, { op: "action", action: { kind: "accept_trade", offerId: "offer-late" } });
      assert.equal(out.status, "confirmed", JSON.stringify(out));
      assert.equal(out.detail, "Plank +4, Crystal −40");
    } finally {
      fake.onAction = null;
      fake.state.tradeOffers = fake.state.tradeOffers.filter((o) => !filler.includes(o));
    }
  });

  test("a refusal comes back as one, in the game's words", async () => {
    // The maker holds 1,291 crystal: it cannot pay 5,000.
    fake.state.tradeOffers.push({
      offerId: "offer-dear",
      makerAgentId: A.stranger,
      giveItemId: IDS.plank,
      giveQuantity: 1,
      wantItemId: "crystal",
      wantQuantity: 5000,
      takerAgentId: null,
      createdAtMs: Date.now(),
      expiresAtMs: Date.now() + 24 * 3600_000,
    });
    const out = await act(A.maker, { op: "action", action: { kind: "accept_trade", offerId: "offer-dear" } });
    assert.equal(out.status, "failed", JSON.stringify(out));
    assert.match(out.detail, /not have enough/);
    assert.match((await record(A.maker)).find((e) => e.kind === "agent_trade")?.detail ?? "", /^Could not accept Stranger's offer — /);
  });
});

describe("our bags, and orders kept per agent", { concurrency: false }, () => {
  test("/api/bags: each agent this server holds a key for, with its bag; nobody else's", async () => {
    const r = await lite.get("/api/bags");
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(
      r.json.agents.map((a) => a.name),
      ["Maker", "Taker"],
    );
    const taker = r.json.agents.find((a) => a.id === A.taker);
    assert.equal(taker.inControl, true);
    assert.equal(taker.items[IDS.log], fake.agent(A.taker).inventory[IDS.log]);
    assert.deepEqual(taker.busy, []);
    assert.equal(r.json.items[IDS.log].name, "Log");
    assert.equal(r.json.items[IDS.log].tradable, true);
  });

  test("?fresh= reads a bag again at once", async () => {
    fake.agent(A.maker).inventory[IDS.plank] = 7;
    const r = await lite.get(`/api/bags?fresh=${encodeURIComponent(A.maker)}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.agents.find((a) => a.id === A.maker).items[IDS.plank], 7);
  });

  test("a saved order is its agent's own: listed for it alone, and kept in the data folder", async () => {
    const order = { giveItemId: IDS.log, giveQuantity: 5, wantItemId: "crystal", wantQuantity: 50 };
    const r = await lite.post(`/api/trade-orders/${encodeURIComponent(A.maker)}`, { op: "save", order });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.order.fromAgentId, A.maker);
    assert.equal(r.json.order.name, "5 Log for 50 Crystal");
    const mine = await lite.get(`/api/trade-orders/${encodeURIComponent(A.maker)}`);
    assert.deepEqual(
      mine.json.orders.map((o) => o.id),
      [r.json.order.id],
    );
    const theirs = await lite.get(`/api/trade-orders/${encodeURIComponent(A.taker)}`);
    assert.deepEqual(theirs.json.orders, []);
    // Another agent's order is as good as missing to it.
    const del = await lite.post(`/api/trade-orders/${encodeURIComponent(A.taker)}`, { op: "delete", id: r.json.order.id });
    assert.equal(del.status, 404, del.text);
    assert.ok(existsSync(join(lite.dataDir, "trade-orders.json")), "in the data folder, not beside the server");
  });

  test("an agent this server holds no key for keeps no orders", async () => {
    const r = await lite.get(`/api/trade-orders/${encodeURIComponent(A.stranger)}`);
    assert.equal(r.status, 403, r.text);
  });
});
