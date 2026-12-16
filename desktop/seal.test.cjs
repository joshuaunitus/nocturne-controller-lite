// @ts-check
"use strict";

// Tests for seal.cjs with a stand-in for Electron's safeStorage: an account
// that opens only what it encrypted itself. `npm test` in the project.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openSeal } = require("./seal.cjs");

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lite-seal-"));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

let n = 0;
/** A data folder and a "Local State", with Electron's own key saved in it or not. */
function place({ saved = true } = {}) {
  const dir = path.join(scratch, `p${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  const localState = path.join(dir, "Local State");
  const save = () => fs.writeFileSync(localState, JSON.stringify({ os_crypt: { encrypted_key: "x" } }));
  if (saved) save();
  return { dataDir: path.join(dir, "data"), localState, save, file: path.join(dir, "data", "seal.json") };
}

/** One Windows account. `fails` is how many times it refuses first. */
function account(/** @type {string} */ name, { available = true, fails = 0, again = false } = {}) {
  let left = fails;
  return {
    isAsyncEncryptionAvailable: async () => available,
    encryptStringAsync: async (/** @type {string} */ text) => Buffer.from(`${name}|${[...text].reverse().join("")}`),
    decryptStringAsync: async (/** @type {Buffer} */ sealed) => {
      if (left-- > 0) throw new Error("not just now");
      const [who, text] = sealed.toString().split("|");
      if (who !== name) throw new Error("not this account's");
      return { result: [...text].reverse().join(""), shouldReEncrypt: again };
    },
  };
}
const open = (/** @type {ReturnType<typeof place>} */ p, /** @type {ReturnType<typeof account>} */ storage) =>
  openSeal({ storage, dataDir: p.dataDir, localState: p.localState, waitMs: 1 });

test("a key is made once, and the same one opened at the next start", async () => {
  const p = place();
  const first = await open(p, account("me"));
  assert.equal(first.keys.length, 1);
  assert.equal(Buffer.from(first.keys[0], "base64").length, 32);
  assert.deepEqual((await open(p, account("me"))).keys, first.keys);
  assert.ok(!fs.readFileSync(p.file, "utf8").includes(first.keys[0]), "the key itself is not in the file");
});

test("nothing is made until Electron has saved its own key", async () => {
  const p = place({ saved: false });
  const early = await open(p, account("me"));
  assert.deepEqual([early.keys, early.later, fs.existsSync(p.file)], [[], true, false]);
  p.save();
  assert.equal((await open(p, account("me"))).keys.length, 1);
});

test("another account's key does not open: a new one is made, the old kept and tried again", async () => {
  const p = place();
  const mine = await open(p, account("me"));
  const theirs = await open(p, account("other"));
  assert.equal(theirs.keys.length, 1);
  assert.notEqual(theirs.keys[0], mine.keys[0]);
  // Back with the first account: its key opens what it sealed, after the new one no longer does.
  const back = await open(p, account("me"));
  assert.equal(back.keys.length, 2);
  assert.ok(back.keys.includes(mine.keys[0]), "the first key still opens");
  assert.notEqual(back.keys[0], mine.keys[0], "a key of its own seals from here on");
});

test("a refusal for a moment costs nothing", async () => {
  const p = place();
  const first = await open(p, account("me"));
  const before = fs.readFileSync(p.file, "utf8");
  assert.deepEqual((await open(p, account("me", { fails: 2 }))).keys, first.keys);
  assert.equal(fs.readFileSync(p.file, "utf8"), before);
});

test("kept anew when Windows asks for it, as the same key", async () => {
  const p = place();
  const first = await open(p, account("me"));
  assert.deepEqual((await open(p, account("me", { again: true }))).keys, first.keys);
  assert.deepEqual((await open(p, account("me"))).keys, first.keys);
});

test("a damaged file is set aside, not written over", async () => {
  const p = place();
  fs.mkdirSync(p.dataDir, { recursive: true });
  fs.writeFileSync(p.file, "{ not json");
  assert.equal((await open(p, account("me"))).keys.length, 1);
  const aside = fs.readdirSync(p.dataDir).find((f) => f.startsWith("seal.json.damaged-"));
  assert.equal(fs.readFileSync(path.join(p.dataDir, aside ?? ""), "utf8"), "{ not json");
});

test("where Windows cannot encrypt there is no key, and nothing is written", async () => {
  const p = place();
  const none = await open(p, account("me", { available: false }));
  assert.deepEqual([none.keys, none.later, fs.existsSync(p.file)], [[], false, false]);
});

test("a key that is not given back as it was is never relied on", async () => {
  const p = place();
  const broken = { ...account("me"), decryptStringAsync: async () => ({ result: "something else", shouldReEncrypt: false }) };
  assert.deepEqual((await open(p, broken)).keys, []);
  assert.equal(fs.existsSync(p.file), false);
});
