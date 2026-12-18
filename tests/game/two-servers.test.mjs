// Two Lite servers with the same key, both driving one agent.
//
//   npm run test:game
//
// The game gives a claim the agent and ends the session before it, so two servers take an agent from one another.
// 0.1.9 took it back every time, at once: 31 claims in 150 s, both still on, nothing in either log (a peer review,
// 2026-12-17). The README promises the one that loses it stops and says why. Now the one that has to take it back a
// second time within five minutes does, and the other carries on.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { createFakeGame } from "./fake-game.mjs";
import { eventually, startLite } from "./lite.mjs";

const KEY = "fake-key-for-tests";
let fake;
const lites = [];
let agent;

before(async () => {
  fake = await createFakeGame();
  // As the real game: a new claim ends the session before it. And a heartbeat every five seconds, for a short test.
  fake.state.newClaimEndsOld = true;
  fake.state.heartbeatMs = 5_000;
  agent = fake.addAgent(KEY, { name: "shared" }).id;
  lites.push(await startLite({ gameUrl: fake.url, tokens: [KEY] }), await startLite({ gameUrl: fake.url, tokens: [KEY] }));
});

after(async () => {
  for (const l of lites) await l.stop();
  await fake?.close();
});

const path = () => `/api/control/${encodeURIComponent(agent)}`;
const look = async (lite) => (await lite.get(path())).json;
const switchOn = async (lite) => {
  const r = await lite.post(path(), { op: "automation", automation: { work: { enabled: true } } });
  assert.equal(r.status, 200, r.text);
};

test("the second server to have to take the agent back stops, says why, and the other keeps it", async () => {
  await switchOn(lites[0]);
  await eventually(async () => (await look(lites[0])).control?.armed, 20_000, "the first server to hold it");
  await switchOn(lites[1]);

  // One of them stops, and says another server has the agent.
  const stopped = await eventually(
    async () => {
      for (const [i, lite] of lites.entries()) {
        const c = await look(lite);
        const line = (c.automationLog ?? []).find((l) => l.kind === "stopped" && /another server seems to be driving it/.test(l.text));
        if (line && !c.control?.armed) return { i, line };
      }
      return null;
    },
    90_000,
    "one server to stop",
  );
  const other = lites[1 - stopped.i];
  const kept = await look(other);
  assert.equal(kept.control?.armed, true, "the other still holds it");
  assert.deepEqual(Object.keys(kept.automation).filter((r) => kept.automation[r].enabled), ["work"], "and its switch is still on");

  // And the taking back stops: no more claims over several heartbeats.
  const claims = () => fake.state.claims.filter((c) => c.agentId === agent).length;
  const before = claims();
  await new Promise((r) => setTimeout(r, 20_000));
  assert.ok(claims() - before <= 1, `claims went on: ${claims() - before} more in 20 s`);
  assert.ok(fake.held(agent), "somebody holds the agent");
});
