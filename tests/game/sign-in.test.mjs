// Guessing the password, for a server opened to a network. Nothing slowed it until 2026-12-17: a peer review made
// 118 guesses a second against a password set in the browser and 1,743 against one in .env, which was taken at three
// letters.
//
//   npm run test:game        (after npm run build; or LITE_TEST_SERVER=<server.js>)
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { createFakeGame } from "./fake-game.mjs";
import { startLite } from "./lite.mjs";

const KEY = "fake-key-for-tests";
const PASSWORD = "correct horse battery";
let fake;

before(async () => {
  fake = await createFakeGame();
});
after(async () => {
  await fake?.close();
});

/** A sign-in, as if from `address` (a proxy in front names it). */
async function signIn(lite, password, address) {
  const started = Date.now();
  const res = await fetch(`${lite.url}/api/auth`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": address },
    body: JSON.stringify({ password }),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, error: body.error ?? "", ms: Date.now() - started };
}

describe("a password set in the browser", () => {
  let lite;
  before(async () => {
    lite = await startLite({ gameUrl: fake.url, tokens: [KEY] });
    const r = await lite.post("/api/auth", { action: "setup", password: PASSWORD });
    assert.equal(r.status, 200, r.text);
  });
  after(async () => {
    await lite?.stop();
  });

  test("a burst of guesses from one address: twenty answered, each a second late, then turned away", async () => {
    const all = await Promise.all(Array.from({ length: 25 }, (_, i) => signIn(lite, `guess number ${i}`, "203.0.113.7")));
    const wrong = all.filter((r) => r.status === 401);
    const away = all.filter((r) => r.status === 429);
    assert.equal(wrong.length, 20, JSON.stringify(all.map((r) => r.status)));
    assert.equal(away.length, 5);
    for (const r of wrong) assert.ok(r.ms >= 900, `a wrong one answered in ${r.ms} ms`);
    assert.match(away[0].error, /Too many tries at the password\. Wait \d+ min/);

    // The right one is turned away too, from that address: it is the tries that are counted.
    assert.equal((await signIn(lite, PASSWORD, "203.0.113.7")).status, 429);
    // From another, it goes in.
    assert.equal((await signIn(lite, PASSWORD, "203.0.113.8")).status, 200);
  });
});

describe("MCITY_AUTH_PASSWORD", () => {
  let lite;
  before(async () => {
    lite = await startLite({ gameUrl: fake.url, tokens: [KEY], env: { MCITY_AUTH_PASSWORD: "abc" } });
  });
  after(async () => {
    await lite?.stop();
  });

  test("shorter than eight characters, it is refused, and says why", async () => {
    const r = await signIn(lite, "abc", "203.0.113.9");
    assert.equal(r.status, 403);
    assert.match(r.error, /shorter than 8 characters/);
  });
});
