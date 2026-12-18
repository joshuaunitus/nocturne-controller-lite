// What the buying switches may spend: only the crystal over the amount kept (a peer review of 2026-12-17 watched
// Keep salves spend 1,000 crystal on salves in one buy, leaving nothing).
//
//   npm run test:game        (after npm run build; or LITE_TEST_SERVER=<server.js>)
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { IDS, createFakeGame } from "./fake-game.mjs";
import { eventually, startLite } from "./lite.mjs";

const KEY = "fake-key-for-tests";
const PRICE = 25;
let fake;
let lite;
const A = {};

before(async () => {
  fake = await createFakeGame();
  // Beside the one seller, so the buy is a short walk.
  for (const name of ["keeps", "keepsNone"]) {
    A[name] = fake.addAgent(KEY, { name, position: { spaceId: "central", x: 30, y: 90 }, inventory: { crystal: 175 } }).id;
  }
  fake.state.merchants = [
    {
      entityType: "npc",
      kind: "merchant",
      name: "Medicine Vendor",
      offer: { acceptsItemId: "crystal", acceptsQuantity: PRICE, paysItemId: IDS.heal, paysQuantity: 1, summary: `${PRICE} crystal -> 1 salve` },
      position: { spaceId: "central", x: 29, y: 94 },
      source: "test",
      trade: { batchMultiple: PRICE, itemId: "crystal", merchantName: "Medicine Vendor", minQuantity: PRICE },
    },
  ];
  lite = await startLite({ gameUrl: fake.url, tokens: [KEY] });
});

after(async () => {
  await lite?.stop();
  await fake?.close();
});

const act = (id, body) => lite.post(`/api/control/${encodeURIComponent(id)}`, body);

test("Keep salves leaves the crystal kept: 100 unless set", async () => {
  // Five salves wanted, 125 crystal; 175 carried, 100 kept: 75 to spend, three salves.
  const r = await act(A.keeps, { op: "automation", automation: { salves: { enabled: true, threshold: 1, amount: 5 } } });
  assert.equal(r.status, 200, r.text);
  const sent = await eventually(() => fake.sent(A.keeps, "trade")[0], 70_000, "salves to be bought");
  assert.equal(sent.action.quantity, 3 * PRICE, "only what is over the 100 kept");
  await act(A.keeps, { op: "release" });
});

test("set to nothing kept, it buys all it needs", async () => {
  const r = await act(A.keepsNone, { op: "automation", automation: { salves: { enabled: true, threshold: 1, amount: 5, floor: 0 } } });
  assert.equal(r.status, 200, r.text);
  const sent = await eventually(() => fake.sent(A.keepsNone, "trade")[0], 70_000, "salves to be bought");
  assert.equal(sent.action.quantity, 5 * PRICE);
  await act(A.keepsNone, { op: "release" });
});
