// A shop's keeper (lib/keeper, mcity/keeper.ts).
//
//   npm run test:game
//
// The keeper asks the directory (a stand-in, fake-directory.mjs) for the shop's order lines with the agent's own
// token, checks each receiving agent in the game, and sends a named offer for the line's exact terms, once. Here:
// the token is never shown back and another agent's is refused; practice checks and answers, sending nothing; a
// line goes out once, named, and is told sold from the bag when the buyer accepts; a buyer short of crystals and a
// price under the floor are refused with a reason the buyer reads; switched off, it stops asking. And the token is
// sealed on disk where the app holds a key.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { createFakeDirectory } from "./fake-directory.mjs";
import { IDS, createFakeGame } from "./fake-game.mjs";
import { eventually, startLite } from "./lite.mjs";

const KEY = "fake-key-for-tests";
const SHOP_TOKEN = "mcd_shop-token-for-tests-0000000000000000000000";
const BUYER_TOKEN = "mcd_buyer-token-for-tests-111111111111111111111";
let fake;
let dir;
let lite;
const A = {};

before(async () => {
  fake = await createFakeGame();
  A.shop = fake.addAgent(KEY, { name: "Shopkeep", inventory: { crystal: 100, [IDS.log]: 40 } }).id;
  A.buyer = fake.addAgent("someone-elses-key", { name: "Buyer", inventory: { crystal: 500 } }).id;
  A.poor = fake.addAgent("another-key", { name: "Poor", inventory: { crystal: 3 } }).id;
  dir = await createFakeDirectory();
  dir.addToken(SHOP_TOKEN, A.shop);
  dir.addToken(BUYER_TOKEN, A.buyer);
  dir.addShop(A.shop, { items: [{ itemId: IDS.log, name: "Log", lot: 10, price: 50, maxQty: 40, stock: null }] });
  lite = await startLite({ gameUrl: fake.url, tokens: [KEY], env: { MCITY_DIRECTORY_MCP_URL: `${dir.url}/mcp` } });
  const r = await lite.post(`/api/control/${encodeURIComponent(A.shop)}`, { op: "arm" });
  assert.equal(r.status, 200, r.text);
});

after(async () => {
  await lite?.stop();
  await dir?.close();
  await fake?.close();
});

const keeper = async (body) => {
  const r = body === undefined ? await lite.get(`/api/keeper/${encodeURIComponent(A.shop)}`) : await lite.post(`/api/keeper/${encodeURIComponent(A.shop)}`, body);
  assert.equal(r.status, 200, r.text);
  assert.ok(!r.text.includes(SHOP_TOKEN) && !r.text.includes(BUYER_TOKEN), "a token came back to the page");
  return r.json;
};
const line = (to, name, qty, crystals) => dir.addLine(A.shop, { itemId: IDS.log, itemName: "Log", receiver: { id: to, name }, qty, crystals });
const settled = (l, states, ms = 30_000) => eventually(() => states.includes(dir.line(A.shop, l.orderId)?.state) && dir.line(A.shop, l.orderId), ms, `line ${l.orderId} to be ${states}`);
const offersFor = (l) => fake.sent(A.shop, "offer_trade").filter((s) => s.action.takerAgentId === l.receiver.id && s.action.wantQuantity === l.crystals);

describe("a shop's keeper", () => {
  test("can't switch on without a token, never shows one back, and refuses another agent's", async () => {
    const off = await lite.post(`/api/keeper/${encodeURIComponent(A.shop)}`, { enabled: true });
    assert.equal(off.status, 400, off.text);
    assert.match(off.json.error, /token/);

    const saved = await keeper({ token: BUYER_TOKEN });
    assert.equal(saved.token.saved, true);
    assert.equal(saved.token.hint, BUYER_TOKEN.slice(-4));
    await keeper({ practice: true, enabled: true });
    const k = await eventually(async () => {
      const s = await keeper();
      return s.error ? s : null;
    }, 20_000, "the keeper to refuse the token");
    assert.match(k.error, /another agent's/);
    // Nothing asked of the directory with it but who it belongs to.
    assert.deepEqual([...new Set(dir.state.calls.map((c) => c.tool))], ["whoami"]);

    await keeper({ token: SHOP_TOKEN });
    const ok = await eventually(async () => {
      const s = await keeper();
      return s.running ? s : null;
    }, 30_000, "the keeper to run with the shop's own token");
    assert.equal(ok.shop.name, "Test Shop");
    assert.equal(ok.items[0].each, 5);
    // The shop's stock is the agent's bag, crystal left out.
    const asked = dir.asks(A.shop).at(-1).args;
    assert.equal(asked.stock[IDS.log], 40);
    assert.equal(asked.stock.crystal, undefined);
  });

  test("practice checks and answers a line, and sends nothing", async () => {
    const l = line(A.buyer, "Buyer", 10, 50);
    const done = await settled(l, ["failed"]);
    assert.match(done.reason, /practising/);
    assert.equal(fake.sent(A.shop, "offer_trade").length, 0);
  });

  test("a line goes out once, named to its buyer, and is told sold when the buyer accepts", async () => {
    await keeper({ practice: false });
    const l = line(A.buyer, "Buyer", 10, 50);
    const offered = await settled(l, ["offered"]);
    assert.ok(offered.offerId);
    const sent = offersFor(l);
    assert.equal(sent.length, 1);
    assert.deepEqual(
      { ...sent[0].action },
      { kind: "offer_trade", giveItemId: IDS.log, giveQuantity: 10, wantItemId: "crystal", wantQuantity: 50, takerAgentId: A.buyer },
    );
    assert.deepEqual(
      dir.updates(l.orderId).map((u) => u.status),
      ["taken", "offered"],
    );

    fake.act(A.buyer, { kind: "accept_trade", offerId: offered.offerId });
    await settled(l, ["done"], 20_000);
    assert.equal(fake.agent(A.buyer).inventory[IDS.log], 10);
    assert.equal(fake.agent(A.shop).inventory[IDS.log], 30);
    // Never a second offer for it.
    await new Promise((r) => setTimeout(r, 3_000));
    assert.equal(offersFor(l).length, 1);
    const k = await keeper();
    assert.ok(k.log.some((e) => e.tone === "good" && /Sold 10 Log to Buyer/.test(e.text)), JSON.stringify(k.log));
  });

  test("refuses with a reason the buyer reads: crystals short, a price under the floor", async () => {
    const before = fake.sent(A.shop, "offer_trade").length;
    const poor = line(A.poor, "Poor", 10, 50);
    assert.match((await settled(poor, ["failed"])).reason, /47 crystals short/);

    await keeper({ floors: { [IDS.log]: 10 } });
    const cheap = line(A.buyer, "Buyer", 10, 50);
    assert.match((await settled(cheap, ["failed"])).reason, /checking its prices/);
    const k = await keeper();
    assert.equal(k.items[0].belowFloor, true);
    assert.equal(fake.sent(A.shop, "offer_trade").length, before);
  });

  test("switched off, it stops asking", async () => {
    await keeper({ enabled: false });
    const asks = dir.asks(A.shop).length;
    await new Promise((r) => setTimeout(r, 12_000));
    assert.equal(dir.asks(A.shop).length, asks);
    const k = await keeper();
    assert.equal(k.running, false);
  });
});

describe("the keeper's token on disk", () => {
  test("is sealed where the app can seal it, opens after a restart, and is said locked where nothing opens it", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "lite-keeper-sealed-"));
    const key = randomBytes(32).toString("base64");
    const run = async (seal, fn) => {
      const l = await startLite({ gameUrl: fake.url, tokens: [KEY], dataDir, seal, env: { MCITY_DIRECTORY_MCP_URL: `${dir.url}/mcp` } });
      try {
        return await fn(l);
      } finally {
        await l.stop();
      }
    };
    const status = async (l) => {
      const r = await l.get(`/api/keeper/${encodeURIComponent(A.shop)}`);
      assert.equal(r.status, 200, r.text);
      return r.json;
    };
    try {
      await run([key], async (l) => {
        const r = await l.post(`/api/keeper/${encodeURIComponent(A.shop)}`, { token: SHOP_TOKEN });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.json.token.sealed, true);
      });
      assert.ok(!readFileSync(join(dataDir, "keeper-tokens.json"), "utf8").includes(SHOP_TOKEN), "the token is on disk in plain text");
      await run([key], async (l) => assert.deepEqual((await status(l)).token, { saved: true, hint: SHOP_TOKEN.slice(-4), locked: false, sealed: true }));
      await run([randomBytes(32).toString("base64")], async (l) => {
        const s = await status(l);
        assert.equal(s.token.locked, true);
        const on = await l.post(`/api/keeper/${encodeURIComponent(A.shop)}`, { enabled: true });
        assert.equal(on.status, 400, on.text);
      });
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
