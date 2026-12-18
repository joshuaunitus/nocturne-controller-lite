// Saved API keys, sealed as the Windows app has them (src/lib/mcity/seal.ts).
//
//   npm run test:game
//
// Keys saved in plain text by 0.1.8 and before are sealed at the first start
// and go on working; nothing in the data folder gives a key or a live session
// away; a key that cannot be opened is kept and said, never dropped; and with
// nothing to seal with (Linux, Docker) the file is as it always was.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { createFakeGame } from "./fake-game.mjs";
import { eventually, startLite } from "./lite.mjs";

const OLD = "mc_live_saved-in-plain-text-by-an-older-version";
const NEW = "mc_live_added-since-on-the-keys-page";
const newKey = () => randomBytes(32).toString("base64");
let fake;
let dataDir;
let first;
let second;

before(async () => {
  fake = await createFakeGame();
  first = fake.addAgent(OLD, { name: "First" }).id;
  second = fake.addAgent(NEW, { name: "Second" }).id;
});
after(() => fake?.close());
beforeEach((t) => {
  dataDir = mkdtempSync(join(tmpdir(), "lite-sealed-"));
  t.after?.(() => rmSync(dataDir, { recursive: true, force: true }));
});

const file = (name) => join(dataDir, name);
const saved = () => JSON.parse(readFileSync(file("credentials.json"), "utf8"));
/** As 0.1.8 wrote it. */
const plainFile = () => writeFileSync(file("credentials.json"), JSON.stringify([{ id: "k1", token: OLD, label: "Main account", addedAtMs: 5 }], null, 2));
async function run(o, fn) {
  const lite = await startLite({ gameUrl: fake.url, tokens: [], dataDir, ...o });
  try {
    return await fn(lite);
  } finally {
    await lite.stop();
  }
}
const keysOf = async (lite) => (await lite.get("/api/credentials")).json;
const arm = async (lite, id) => {
  const r = await lite.post(`/api/control/${id}`, { op: "arm" });
  assert.equal(r.status, 200, r.text);
};
/**
 * Every file in the data folder, looked through for a secret. One the server renames away between the listing and
 * the look (a save's .tmp, on GitHub's runner 2026-12-17) is passed over: what it became is in the next look.
 */
const holding = (secret) =>
  readdirSync(dataDir, { recursive: true }).filter((f) => {
    try {
      return statSync(file(f)).isFile() && readFileSync(file(f)).includes(secret);
    } catch (err) {
      if (err?.code === "ENOENT") return false;
      throw err;
    }
  });

/** Looked at once the file has been sealed: it is done as the server starts, beside the first reads. */
const onceSealed = async (lite) => {
  await keysOf(lite);
  await eventually(() => saved().every((k) => k.sealed && !k.token), 10_000, "the saved keys to be sealed");
};

describe("saved keys, sealed", () => {
  test("a key saved by an older version is sealed at the first start, and works on from there", async () => {
    plainFile();
    const seal = [newKey()];
    let session;
    await run({ seal }, async (lite) => {
      await onceSealed(lite);
      const { keys, sealed } = await keysOf(lite);
      assert.equal(sealed, true);
      assert.deepEqual(keys.map((k) => [k.id, k.label, k.working, k.locked, k.hint]), [["k1", "Main account", true, false, OLD.slice(-4)]]);
      await arm(lite, first);
      await eventually(() => readdirSync(dataDir).includes("leases.json"), 10_000, "the saved session");
      [session] = [...fake.state.sessions.keys()].slice(-1);
      assert.match(session, /^session-/);
      assert.deepEqual([holding(OLD), holding(session)], [[], []], "neither the key nor the live session is readable in any file");
    });
    assert.equal(saved()[0].token, undefined);
    assert.match(saved()[0].sealed, /^v1:/);
    // The next start opens both: the key works, and the session left behind is handed back to the game.
    assert.ok(fake.state.sessions.has(session));
    await run({ seal }, async (lite) => {
      assert.equal((await keysOf(lite)).keys[0].working, true);
      await eventually(() => !fake.state.sessions.has(session), 10_000, "the sealed session to be opened and handed back");
    });
  });

  test("keys added and removed on the Keys page", async () => {
    plainFile();
    const seal = [newKey()];
    await run({ seal }, async (lite) => {
      const r = await lite.post("/api/credentials", { token: NEW, label: "Second account" });
      assert.equal(r.status, 200, r.text);
      assert.equal((await lite.post("/api/credentials", { token: NEW })).status, 400, "not twice");
      assert.deepEqual([holding(OLD), holding(NEW)], [[], []]);
      await arm(lite, second);
      assert.equal((await lite.del("/api/credentials", { id: "k1" })).status, 200);
      assert.deepEqual((await keysOf(lite)).keys.map((k) => k.label), ["Second account"]);
    });
    await run({ seal }, async (lite) => assert.deepEqual((await keysOf(lite)).keys.map((k) => [k.label, k.working]), [["Second account", true]]));
  });

  test("a key that cannot be opened here is said and kept, and opens again once it can be", async () => {
    plainFile();
    const mine = newKey();
    await run({ seal: [mine] }, onceSealed);
    const before = saved()[0].sealed;
    const other = newKey();
    await run({ seal: [other] }, async (lite) => {
      const { keys } = await keysOf(lite);
      assert.deepEqual(keys.map((k) => [k.label, k.working, k.locked, k.agentIds]), [["Main account", false, true, []]]);
      assert.match((await lite.get("/agents")).text, /A saved key(<!-- -->)? can(&#x27;|')t be opened by this Windows account/);
      // Adding another key leaves it exactly as it was.
      assert.equal((await lite.post("/api/credentials", { token: NEW, label: "Second account" })).status, 200);
      assert.equal(saved().find((k) => k.id === "k1").sealed, before);
    });
    // The key that sealed it is back, as an older one: it opens, and is sealed by the one in use.
    await run({ seal: [other, mine] }, async (lite) => {
      assert.deepEqual((await keysOf(lite)).keys.map((k) => [k.label, k.working]), [["Main account", true], ["Second account", true]]);
      await eventually(() => saved().find((k) => k.id === "k1").sealed !== before, 10_000, "the key to be sealed anew");
    });
    await run({ seal: [other] }, async (lite) => assert.equal((await keysOf(lite)).keys.every((k) => k.working), true));
  });

  test("a sealed key moved to another entry does not open there", async () => {
    plainFile();
    const seal = [newKey()];
    await run({ seal }, onceSealed);
    writeFileSync(file("credentials.json"), JSON.stringify([{ ...saved()[0], id: "k2" }]));
    await run({ seal }, async (lite) => assert.equal((await keysOf(lite)).keys[0].locked, true));
  });

  test("on a new install the sealing key may come after the server: what was saved meanwhile is sealed then", async () => {
    plainFile();
    await run({ seal: [newKey()], sealAfterMs: 8_000 }, async (lite) => {
      assert.equal((await keysOf(lite)).keys[0].working, true);
      assert.equal(saved()[0].token, OLD, "not yet");
      // With nobody looking at the Keys page.
      await eventually(() => holding(OLD).length === 0, 20_000, "the saved key to be sealed");
      assert.equal((await keysOf(lite)).keys[0].working, true);
    });
  });

  test("with nothing to seal with, the file is as it always was", async () => {
    plainFile();
    const before = readFileSync(file("credentials.json"), "utf8");
    await run({}, async (lite) => {
      const { keys, sealed } = await keysOf(lite);
      assert.deepEqual([sealed, keys[0].working], [false, true]);
      await arm(lite, first);
    });
    assert.equal(readFileSync(file("credentials.json"), "utf8"), before);
  });
});
