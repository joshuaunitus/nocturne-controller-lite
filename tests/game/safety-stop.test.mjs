// The safety stop: when the game's data no longer makes sense to Lite, nothing
// automatic is sent, the switches stay on, and they carry on once it does.
//
// The stand-in game's answers are altered the way an update might change them.
// Each alteration is for one scenario's own agent, so the rest are not touched —
// but the stop is for the whole of Lite, so the scenarios run one after another,
// each leaving the game as it found it and the stop over.
import assert from "node:assert/strict";
import { after, afterEach, before, describe, test } from "node:test";

import { IDS, createFakeGame } from "./fake-game.mjs";
import { eventually, startLite } from "./lite.mjs";

const KEY = "fake-key-for-tests";
const CLEAR_MS = 4_000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let fake;
let lite;
const A = {};

const stop = async () => (await lite.get("/api/safety-stop")).json;
const act = (id, body) => lite.post(`/api/control/${encodeURIComponent(id)}`, body);
const control = async (id) => (await lite.get(`/api/control/${encodeURIComponent(id)}`)).json;
/** Looked at until the game has made sense for long enough. */
const over = () =>
  eventually(
    async () => {
      const s = await stop();
      for (const id of s.agentIds) await lite.get(`/api/snapshot/${encodeURIComponent(id)}`);
      return !s.stopped && !s.ignored;
    },
    30_000,
    "the stop to end",
  );

/** Alters every read of one agent. */
const alterAgent = (id, change) => {
  fake.alter = (path, body) => {
    if (!path.includes(encodeURIComponent(id))) return undefined;
    change(body, path.split("/").pop());
    return body;
  };
};
/** Places as a 3D update might give them: between tiles, with a height. */
const threeD = (body) => {
  if (body.agent?.position) Object.assign(body.agent.position, { x: body.agent.position.x + 0.5, z: 0 });
};

before(async () => {
  fake = await createFakeGame();
  for (const name of ["work", "eat", "bag", "craft", "hand", "anyway", "newMap", "newMap2", "moved", "rules"]) A[name] = fake.addAgent(KEY, { name }).id;
  lite = await startLite({ gameUrl: fake.url, tokens: [KEY], env: { MCITY_SAFETY_CLEAR_MS: String(CLEAR_MS) } });
});
after(async () => {
  await lite?.stop();
  await fake?.close();
});
afterEach(async () => {
  fake.alter = null;
  fake.gone = null;
  // Whatever a scenario left on, off: the next one's stop is its own.
  for (const id of Object.values(A)) await act(id, { op: "release" });
  await over();
});

describe("the safety stop", () => {
  test("a job switch sends nothing while places make no sense, stays on, and carries on after", async () => {
    alterAgent(A.work, threeD);
    await act(A.work, { op: "automation", automation: { work: { enabled: true } } });
    const s = await eventually(async () => ((await stop()).stopped ? stop() : null), 15_000, "the stop");
    assert.match(JSON.stringify(s.reasons), /between tiles/i);
    await act(A.work, { op: "nudge" });
    assert.deepEqual(fake.sent(A.work).map((x) => x.action.kind), [], "nothing sent");
    const c = await control(A.work);
    assert.equal(c.automation.work.enabled, true, "the switch is still on");
    assert.ok(c.automationLog.some((l) => /safety stop/i.test(l.text)), "its log says why");

    fake.alter = null;
    await control(A.work);
    await over();
    await act(A.work, { op: "nudge" });
    await eventually(() => fake.sent(A.work, "perform_job").length > 0, 20_000, "work to carry on");
  });

  test("an agent still eats while only places make no sense", async () => {
    fake.agent(A.eat).hunger = 95;
    alterAgent(A.eat, threeD);
    await act(A.eat, { op: "automation", automation: { eat: { enabled: true, threshold: 80 }, work: { enabled: true } } });
    await eventually(() => fake.sent(A.eat, "eat").length > 0, 20_000, "a meal");
    assert.equal((await stop()).stopped, true);
    assert.equal(fake.sent(A.eat, "perform_job").length, 0, "but no work");
  });

  test("nothing automatic is sent, not even a meal, when the bag makes no sense", async () => {
    fake.agent(A.bag).hunger = 95;
    alterAgent(A.bag, (b, read) => {
      if (read === "inventory") b.inventory = Object.entries(b.inventory).map(([itemId, quantity]) => ({ itemId, quantity }));
    });
    await act(A.bag, { op: "automation", automation: { eat: { enabled: true, threshold: 80 } } });
    await eventually(async () => (await stop()).stopped, 15_000, "the stop");
    await act(A.bag, { op: "nudge" });
    assert.deepEqual(fake.sent(A.bag), []);
  });

  test("a craft queue waits, is not ended, and carries on after", async () => {
    await act(A.craft, { op: "arm" });
    // Queued under an event's lock, so its first order is still to go when the data changes.
    fake.lock(A.craft);
    const r = await act(A.craft, { op: "craft-queue", recipeId: IDS.planks, batches: 2 });
    assert.equal(r.status, 200, r.text);
    alterAgent(A.craft, (b, read) => {
      if (read === "progression") b.capabilities.recipes = {};
    });
    fake.lock(A.craft, false);
    await eventually(async () => (await stop()).stopped, 15_000, "the stop");
    await wait(7_000);
    assert.equal(fake.sent(A.craft, "craft").length, 0);
    fake.alter = null;
    assert.equal((await control(A.craft)).craftJob?.status, "running", "still to be made");
    await eventually(() => fake.sent(A.craft, "craft").length > 0, 40_000, "the craft to carry on");
  });

  test("what is pressed by hand still goes", async () => {
    await act(A.hand, { op: "arm" });
    alterAgent(A.hand, threeD);
    await control(A.hand);
    await eventually(async () => (await stop()).stopped, 15_000, "the stop");
    const r = await act(A.hand, { op: "action", action: { kind: "equip", itemId: IDS.heal }, confirm: false });
    assert.equal(r.status, 200, r.text);
    assert.equal(fake.sent(A.hand, "equip").length, 1);
    // A solo run is a plan of its own, not a press.
    const solo = await lite.post("/api/stage", { op: "solo", agentId: A.hand, spaceId: "central", slot: { x: 41, y: 53 } });
    assert.equal(solo.status, 409, solo.text);
    assert.match(solo.json?.error ?? "", /safety stop/i);
  });

  test("Carry on anyway lets the switches act, and Stop again holds them", async () => {
    alterAgent(A.anyway, threeD);
    await act(A.anyway, { op: "automation", automation: { work: { enabled: true } } });
    await eventually(async () => (await stop()).stopped, 15_000, "the stop");
    const r = await lite.post("/api/safety-stop", { op: "carry-on" });
    assert.equal(r.json?.stopped, false, r.text);
    assert.equal(r.json?.ignored, true, r.text);
    await act(A.anyway, { op: "nudge" });
    await eventually(() => fake.sent(A.anyway, "perform_job").length > 0, 20_000, "work");
    const again = await lite.post("/api/safety-stop", { op: "hold" });
    assert.equal(again.json?.stopped, true, again.text);
  });

  test("a newly opened district stops nothing: the world is read again first", async () => {
    // Two of them there, as two agents in doubt would hold everyone.
    for (const id of [A.newMap, A.newMap2]) fake.agent(id).position = { spaceId: "neon-heights", x: 5, y: 5 };
    let asked = 0;
    fake.alter = (path, body) => {
      if (path === "/api/stats") return { ...body, staticVersion: "with-neon" };
      if (!path.startsWith("/api/static-world/")) return undefined;
      asked++;
      const w = body.staticWorld;
      w.spaces.push({ ...w.spaces[0], id: "neon-heights", name: "Neon Heights" });
      w.grids["neon-heights"] = w.grids[w.spaces[0].id];
      return { ...body, staticVersion: "with-neon" };
    };
    const look = async () => {
      for (const id of [A.newMap, A.newMap2]) await control(id);
      assert.equal((await stop()).stopped, false);
    };
    await eventually(async () => (await look(), asked > 0), 75_000, "the new world to be read");
    for (let i = 0; i < 5; i++) {
      await look();
      await wait(500);
    }
    for (const id of [A.newMap, A.newMap2]) fake.agent(id).position = { spaceId: "central", x: 40, y: 52 };
  });

  test("a read that is gone, with the agent still on the map, turns no switch off", async () => {
    await act(A.moved, { op: "automation", automation: { work: { enabled: true } } });
    fake.gone = (path) => path.includes(A.moved) && path.endsWith("/progression");
    await act(A.moved, { op: "nudge" });
    fake.gone = null;
    assert.equal((await control(A.moved)).automation.work.enabled, true);
  });

  test("a newer version of the game's rules is no reason to stop", async () => {
    alterAgent(A.rules, (b, read) => {
      if (read === "context") b.latestSkillVersion.version = "2027-01-01T00:00:00Z";
    });
    await control(A.rules);
    await wait(500);
    assert.equal((await stop()).stopped, false);
  });
});

describe("a world Lite cannot read", () => {
  for (const [what, change, says] of [
    ["ground sent in a new way", (w) => delete w.grids, /ground/i],
    ["maps twice as wide, the ground not", (w) => w.spaces.forEach((s) => (s.width *= 2)), /ground/i],
    ["no maps at all", (w) => delete w.spaces, /maps/i],
  ]) {
    test(`${what}: stopped from the start, and it says so`, async () => {
      const game = await createFakeGame();
      const id = game.addAgent(KEY, { name: "boot" }).id;
      game.alter = (path, body) => {
        if (!path.startsWith("/api/static-world/")) return undefined;
        change(body.staticWorld);
        return body;
      };
      const app = await startLite({ gameUrl: game.url, tokens: [KEY] });
      try {
        await app.post(`/api/control/${encodeURIComponent(id)}`, { op: "automation", automation: { work: { enabled: true } } });
        const s = await eventually(
          async () => {
            await app.get(`/api/control/${encodeURIComponent(id)}`);
            const r = (await app.get("/api/safety-stop")).json;
            return r?.stopped ? r : null;
          },
          20_000,
          "the stop",
        );
        assert.match(JSON.stringify(s.reasons), says);
        await wait(2_000);
        assert.deepEqual(game.sent(id), []);
        // Hurt meanwhile: it still heals, the item list being none of the trouble.
        game.agent(id).health = 30;
        await app.post(`/api/control/${encodeURIComponent(id)}`, { op: "automation", automation: { heal: { enabled: true, threshold: 60 } } });
        await app.post(`/api/control/${encodeURIComponent(id)}`, { op: "nudge" });
        await eventually(() => game.sent(id, "use_item").length > 0, 20_000, "a heal");
        assert.deepEqual(game.sent(id).map((x) => x.action.kind).filter((k) => k !== "use_item"), []);
      } finally {
        await app.stop();
        await game.close();
      }
    });
  }

  test("a row or two gone wrong in the world file stop nothing", async () => {
    const game = await createFakeGame();
    const id = game.addAgent(KEY, { name: "row" }).id;
    game.alter = (path, body) => {
      if (!path.startsWith("/api/static-world/")) return undefined;
      body.staticWorld.areas[3].anchor = null;
      delete body.staticWorld.grids[body.staticWorld.spaces[5].id];
      return body;
    };
    const app = await startLite({ gameUrl: game.url, tokens: [KEY] });
    try {
      await app.post(`/api/control/${encodeURIComponent(id)}`, { op: "automation", automation: { work: { enabled: true } } });
      await eventually(() => game.sent(id, "perform_job").length > 0, 20_000, "work");
      assert.equal((await app.get("/api/safety-stop")).json.stopped, false);
    } finally {
      await app.stop();
      await game.close();
    }
  });
});
