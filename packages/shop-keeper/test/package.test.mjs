// The shop keeper as a package, `nocturne-shop-keeper` (packages/shop-keeper).
//
//   npm test
//
// It builds src/lib/keeper (scripts/build.mjs) to ES modules and declarations that need nothing outside the
// package, each import a file of its own that Node can load. Then a plain .mjs
// host runs it: the README's example host, taken from the README as it stands, against the stand-in game and the
// stand-in directory (tests/game). It sends a line as one named offer and tells the sale from the bag. It refuses a
// tool to a buyer already holding one, read from the static world. It withdraws an offer not taken in time.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createFakeDirectory } from "../../../tests/game/fake-directory.mjs";
import { IDS, createFakeGame } from "../../../tests/game/fake-game.mjs";
import { makeWorld } from "../../../tests/game/world.mjs";

const PKG = fileURLToPath(new URL("..", import.meta.url));
const ROOT = join(PKG, "..", "..");
const DIST = join(PKG, "dist");
const MODULES = ["index", "core", "directory", "mcp", "types"];
/** The made-up world's one tool. */
const AXE = makeWorld().staticWorld.gameContent.items.find((i) => i.tool).id;

const KEY = "fake-key-for-package-tests";
const SHOP_TOKEN = "mcd_shop-token-for-package-tests-000000000000000";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The package's own build (npm run keeper:build), afresh. */
function build() {
  const r = spawnSync(process.execPath, [join(PKG, "scripts", "build.mjs")], { encoding: "utf8" });
  assert.equal(r.status, 0, `the build failed:\n${r.stdout}${r.stderr}`);
}

before(build);

describe("the package", () => {
  test("is ES modules and declarations, importing nothing outside itself", () => {
    const pkg = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8"));
    assert.equal(pkg.name, "nocturne-shop-keeper");
    assert.equal(pkg.type, "module");
    assert.equal(pkg.dependencies, undefined);
    for (const target of [pkg.exports["."].types, pkg.exports["."].default, pkg.main, pkg.types]) assert.ok(existsSync(join(PKG, target)), target);
    for (const m of MODULES) for (const ext of [".js", ".d.ts"]) assert.ok(existsSync(join(DIST, m + ext)), `dist/${m}${ext}`);

    // Every import and export names a file of its own: nothing from Node, npm or the rest of Lite.
    for (const file of readdirSync(DIST)) {
      const text = readFileSync(join(DIST, file), "utf8");
      for (const [, spec] of text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g)) {
        assert.match(spec, /^\.\/[a-z]+\.js$/, `${file} imports ${spec}`);
        assert.ok(existsSync(join(DIST, spec)), `${file} imports ${spec}, which isn't there`);
      }
    }
  });

  test("loads by its name and has what the README uses", async () => {
    const k = await import("nocturne-shop-keeper");
    for (const name of ["createKeeper", "runKeeper", "directoryShop", "KeeperError", "McpConnection", "McpError"]) assert.equal(typeof k[name], "function", name);
    assert.equal(typeof k.POLL_MS, "number");
    assert.equal(k.DIRECTORY_MCP_URL, "https://nocturne.directory/mcp");
  });
});

describe("a failure in the log", () => {
  test("one that passes within three rounds isn't written; one that lasts is, once; a refusal at once", async () => {
    const { createKeeper, KeeperError, McpError, POLL_MS } = await import("nocturne-shop-keeper");
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
      let fault = null;
      const shop = {
        async orders() {
          if (fault) throw fault;
          return { shop: { id: "s1", slug: "s", name: "S", open: true }, items: [], orders: [] };
        },
        async update() {},
      };
      const game = {
        bag: async () => ({ crystal: 10 }),
        receiverBag: async () => null,
        openOffers: async () => [],
        offer: async () => ({ ok: false, detail: "not in this test" }),
        withdraw: async () => false,
        locked: async () => false,
        isTool: async () => false,
      };
      const keeper = createKeeper({ agentId: "a1", game, shop, sent: { get: () => undefined, put() {} }, rules: () => ({ floors: {}, practice: false }) });
      const round = async (f) => {
        fault = f;
        now += POLL_MS;
        await keeper.step();
      };
      const said = () => keeper.state().log.filter((l) => l.tone === "bad").map((l) => l.text);
      const busy = new McpError("shop_orders: the server sent no result (HTTP 500).", null, 500);

      await round(null);
      // The directory busy for three rounds (20 s), then through: nothing written, nothing shown.
      for (let i = 0; i < 3; i++) await round(busy);
      assert.deepEqual(said(), []);
      assert.equal(keeper.state().error, null);
      await round(null);
      assert.equal(keeper.state().healthy, true);

      // Busy for four rounds (30 s): written once, shown until a round goes through.
      for (let i = 0; i < 6; i++) await round(busy);
      assert.deepEqual(said(), [busy.message]);
      assert.equal(keeper.state().error, busy.message);
      await round(null);
      assert.equal(keeper.state().error, null);

      // A refusal (401) and a problem the operator must act on: written at once.
      const refused = new McpError("The server refused the token.", null, 401);
      await round(refused);
      assert.equal(keeper.state().error, refused.message);
      await round(null);
      const unarmed = new KeeperError("This agent isn't under control here.");
      await round(unarmed);
      assert.deepEqual(said(), [unarmed.message, refused.message, busy.message]);
    } finally {
      Date.now = realNow;
    }
  });
});

describe("the README's example host, in plain JavaScript", () => {
  let fake;
  let dir;
  let tmp;
  let keeper;
  const A = {};
  const log = [];

  before(async () => {
    fake = await createFakeGame();
    A.shop = fake.addAgent(KEY, { name: "Shopkeep", inventory: { crystal: 100, [IDS.log]: 40, [AXE]: 1 } }).id;
    // The buyer holds a log (not a tool: sold to it all the same) and an axe (a tool: not sold it).
    A.buyer = fake.addAgent("someone-elses-key", { name: "Buyer", inventory: { crystal: 500, [IDS.log]: 1, [AXE]: 1 } }).id;
    dir = await createFakeDirectory();
    dir.addToken(SHOP_TOKEN, A.shop);
    dir.addShop(A.shop, {
      items: [
        { itemId: IDS.log, name: "Log", lot: 10, price: 50, maxQty: 40, stock: null },
        { itemId: AXE, name: "Test Axe", lot: 1, price: 20, maxQty: 1, stock: null },
      ],
    });

    // The harness's one session for the agent, as it would have made it.
    const claim = await fetch(`${fake.url}/api/local-control/session`, {
      method: "POST",
      headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ agentId: A.shop }),
    });
    assert.equal(claim.status, 200);
    const session = await claim.json();

    // The README's second block, with the stand-in game's address.
    const observer = fake.url;
    async function send(path, init = {}) {
      const res = await fetch(`${observer}${path}`, { ...init, headers: { Authorization: `Bearer ${session.token}`, "Content-Type": "application/json" } });
      if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path}: HTTP ${res.status}`);
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    }
    const harness = {
      observer,
      get: (path) => send(path),
      act: (action) => send("/api/actions", { method: "POST", body: JSON.stringify({ agentId: A.shop, ...action }) }),
    };

    // The README's first block, as it stands.
    const readme = readFileSync(join(ROOT, "src", "lib", "keeper", "README.md"), "utf8");
    const block = /<!-- shop-host\.mjs -->\r?\n```js\r?\n([\s\S]*?)\r?\n```/.exec(readme)?.[1];
    assert.ok(block, "the README has no example host block");
    tmp = mkdtempSync(join(tmpdir(), "shop-keeper-host-"));
    writeFileSync(join(tmp, "shop-host.mjs"), block);
    const host = await import(pathToFileURL(join(tmp, "shop-host.mjs")).href);

    const { createKeeper, directoryShop } = await import("nocturne-shop-keeper");
    keeper = createKeeper({
      agentId: A.shop,
      game: host.gameOf(A.shop, harness),
      shop: directoryShop({ agentId: A.shop, token: SHOP_TOKEN, url: `${dir.url}/mcp` }),
      sent: host.fileStore(join(tmp, "sent.json")),
      rules: () => ({ floors: {}, practice: false }),
      onLog: (e) => log.push(e),
    });
  });

  after(async () => {
    await dir?.close();
    await fake?.close();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  /** Steps the keeper until `seen` gives something back. */
  async function until(seen, what, ms = 30_000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      await keeper.step();
      const v = seen();
      if (v) return v;
      await sleep(100);
    }
    throw new Error(`timed out waiting for ${what}; the keeper's log: ${JSON.stringify(log.map((e) => e.text))}`);
  }
  const line = (itemId, itemName, qty, crystals) => dir.addLine(A.shop, { itemId, itemName, receiver: { id: A.buyer, name: "Buyer" }, qty, crystals });
  const stateOf = (l, states) => () => (states.includes(dir.line(A.shop, l.orderId)?.state) ? dir.line(A.shop, l.orderId) : null);
  const offers = () => fake.sent(A.shop, "offer_trade");

  test("sends a line as one offer named to its buyer, and tells the sale from the bag", async () => {
    const l = line(IDS.log, "Log", 10, 50);
    const offered = await until(stateOf(l, ["offered"]), "the line to be offered");
    assert.ok(offered.offerId);
    assert.equal(offers().length, 1);
    assert.deepEqual(offers()[0].action, { kind: "offer_trade", giveItemId: IDS.log, giveQuantity: 10, wantItemId: "crystal", wantQuantity: 50, takerAgentId: A.buyer });
    assert.ok(JSON.parse(readFileSync(join(tmp, "sent.json"), "utf8"))[`${l.orderId}|${IDS.log}`], "the send wasn't kept");

    fake.act(A.buyer, { kind: "accept_trade", offerId: offered.offerId });
    await until(stateOf(l, ["done"]), "the line to be done");
    assert.equal(fake.agent(A.shop).inventory[IDS.log], 30);
    assert.equal(fake.agent(A.buyer).inventory[IDS.log], 11);
    assert.deepEqual(JSON.parse(readFileSync(join(tmp, "sent.json"), "utf8")), {});
    assert.ok(log.some((e) => e.tone === "good" && /Sold 10 Log to Buyer/.test(e.text)), JSON.stringify(log));
    assert.equal(offers().length, 1, "a second offer went out");
  });

  test("won't sell a tool to a buyer already holding one", async () => {
    const l = line(AXE, "Test Axe", 1, 20);
    const failed = await until(stateOf(l, ["failed"]), "the line to be refused");
    assert.match(failed.reason, /already has a Test Axe/);
    assert.equal(offers().length, 1);
  });

  test("withdraws an offer not taken in time", async () => {
    const l = line(IDS.log, "Log", 5, 25);
    await until(stateOf(l, ["offered"]), "the line to be offered");
    // Its time is up, as the directory says on the next round.
    dir.line(A.shop, l.orderId).expiresAt = new Date(Date.now() - 1000).toISOString();
    await until(stateOf(l, ["expired"]), "the line to expire");
    assert.equal(fake.sent(A.shop, "cancel_trade").length, 1);
    assert.equal(fake.agent(A.shop).inventory[IDS.log], 30);
  });
});
