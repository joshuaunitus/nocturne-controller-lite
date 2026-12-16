// The game letting go of every agent at once, and an agent somebody else has.
//
//   npm run test:game
//
// On 2026-12-15 at 17:02 the game dropped every self-hosted agent's session at
// once and answered each new claim with an empty 409 for over an hour. Lite
// read it as another controller taking over: every switch off, and All On put
// back an older set. Now it waits, asks again, and carries on where it was — and
// still stops when somebody else really has the agent, which the game's own map
// says (`externalControllerActive`).
//
// A drop is for every agent of the game, so the scenarios run one after another,
// each with agents of its own.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, test } from "node:test";

import { IDS, createFakeGame } from "./fake-game.mjs";
import { eventually, startLite } from "./lite.mjs";

const KEY = "fake-key-for-tests";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** What the scenarios ask of one fake game and one Lite, whichever is running. */
function kit(fake, lite) {
  const url = (id) => `/api/control/${encodeURIComponent(id)}`;
  const act = (id, body) => lite().post(url(id), body);
  const look = async (id) => (await lite().get(url(id))).json;
  const k = {
    act,
    look,
    banner: async () => (await lite().get("/api/safety-stop")).json.waiting ?? null,
    on: (c) => Object.keys(c.automation).filter((r) => c.automation[r].enabled).sort(),
    switchOn: async (id, ...rules) => {
      const r = await act(id, { op: "automation", automation: Object.fromEntries(rules.map((x) => [x, { enabled: true }])) });
      assert.equal(r.status, 200, r.text);
    },
    works: (id) => fake.sent(id, "perform_job").length,
    crafts: (id) => fake.sent(id, "craft").length,
    claims: (id) => fake.state.claims.filter((c) => c.agentId === id),
    /** A craft long enough to outlast any scenario, its first order sent. */
    longQueue: async (id) => {
      fake.agent(id).inventory[IDS.log] = 100_000;
      const r = await act(id, { op: "craft-queue", recipeId: IDS.planks, batches: 20_000 });
      assert.equal(r.status, 200, r.text);
      await eventually(() => k.crafts(id) > 0, 20_000, "the queue's first order");
    },
    working: async (id) => {
      await k.switchOn(id, "work");
      await eventually(() => k.works(id) > 0, 40_000, "work to start");
    },
    /** Nothing of the engine's own stopped it: the log line that turning the switches off leaves. */
    neverStopped: (c) => assert.deepEqual(c.automationLog.filter((l) => l.kind === "stopped").map((l) => l.text), [], "nothing was stopped"),
  };
  return k;
}

describe("the game lets go of its agents", () => {
  let fake;
  let lite;
  let k;
  const A = {};

  before(async () => {
    fake = await createFakeGame();
    // Lite's shortest: what a session gone looks like is found within seconds, not half a minute.
    fake.state.heartbeatMs = 5_000;
    // Somebody is always on the map, as in the game; the city's own agents are held by its own AI.
    fake.addHosted({ name: "Of the city" });
    for (const name of ["work", "queue", "late", "once", "shut", "letGo", "letGoAsking", "letGoLate", "taken", "mine", "run"]) A[name] = fake.addAgent(KEY, { name }).id;
    lite = await startLite({ gameUrl: fake.url, tokens: [KEY] });
    k = kit(fake, () => lite);
  });
  after(async () => {
    await lite?.stop();
    await fake?.close();
  });
  // Whatever a scenario left, or failed in the middle of: the game open and quick, and no agent held.
  afterEach(async () => {
    Object.assign(fake.state, { open: true, claimMs: 0, heartbeatMs: 5_000 });
    fake.state.noEffect.clear();
    for (const id of Object.values(A)) {
      fake.takenBy(id, null);
      fake.state.outOfWorld.delete(id);
      await k.act(id, { op: "release" });
    }
  });

  test("switches and a craft queue wait, with nothing switched off, and carry on once it gives them back", async () => {
    await k.working(A.work);
    await k.longQueue(A.queue);
    fake.dropAll();
    const sent = fake.state.actions.length;

    // Every look of the work switch's (30 s) and the queue's (5 s) falls in here, and several claims.
    const waiting = await eventually(async () => {
      const w = await k.banner();
      return w?.agentIds.length === 2 && w.heldByAnyone === 0 ? w : null;
    }, 40_000, "Lite to say it waits for both, and that nobody has control");
    assert.deepEqual([...waiting.agentIds].sort(), [A.work, A.queue].sort());
    assert.match(waiting.why, /gives no control of this agent just now \(409\)/);
    await wait(35_000);

    const work = await k.look(A.work);
    assert.deepEqual(k.on(work), ["work"], "the switch is still on");
    assert.equal(work.offline, true, "it is out of the world");
    assert.equal(work.control.armed, false);
    assert.ok(work.control.waiting, "its page says it is waited for");
    k.neverStopped(work);
    assert.ok(work.automationLog.some((l) => /Lost touch with the city .*The switches stay on/.test(l.text)), "its log says why");
    const queue = await k.look(A.queue);
    assert.equal(queue.craftJob?.status, "running", "the craft job is still at work");
    k.neverStopped(queue);

    // An order by hand says so, and is not kept for later.
    const r = await k.act(A.work, { op: "action", action: { kind: "eat" } });
    assert.match(r.text, /asked for again until it does/);
    // A switch turned on meanwhile is on, and starts with the rest.
    await k.switchOn(A.late, "work");
    assert.equal(fake.state.actions.length, sent, "nothing reached the game");

    const [works, crafts] = [k.works(A.work), k.crafts(A.queue)];
    fake.open();
    await eventually(() => k.crafts(A.queue) > crafts, 80_000, "the craft queue to carry on");
    await eventually(() => k.works(A.work) > works, 80_000, "work to carry on");
    await eventually(() => k.works(A.late) > 0, 80_000, "the switch turned on meanwhile to start");
    // One given back, the rest are asked for at once.
    const [a, b] = [A.work, A.queue].map((id) => k.claims(id).filter((c) => c.granted).at(-1).atMs);
    assert.ok(Math.abs(a - b) < 10_000, `both back together, not ${Math.abs(a - b)} ms apart`);
    assert.equal(fake.sent(A.work, "eat").length, 0);
    const back = await k.look(A.work);
    assert.equal(back.control.armed, true);
    assert.equal(back.control.waiting, null);
    assert.ok(back.automationLog.some((l) => /Back in touch with the city after/.test(l.text)));
    assert.equal(await k.banner(), null, "the banner is gone");
  });

  test("an action on a session the game has dropped goes once more on a new one, and lands exactly once", async () => {
    // No heartbeat of its own finds the session gone first.
    fake.state.heartbeatMs = 60_000;
    await k.act(A.once, { op: "arm" });
    fake.lose(A.once);
    const food = fake.agent(A.once).inventory[IDS.food];
    const eat = await k.act(A.once, { op: "action", action: { kind: "eat" } });
    assert.equal(eat.json?.status, "confirmed", eat.text);
    const away = () => fake.state.turnedAway.filter((x) => x.agentId === A.once);
    assert.equal(away().length, 1, "turned away once, for want of a session");
    assert.equal(fake.sent(A.once, "eat").length, 1);
    assert.notEqual(fake.sent(A.once, "eat")[0].token, away()[0].token, "and taken on the new session");
    assert.equal(fake.agent(A.once).inventory[IDS.food], food - 1);

    // What spends, pressed twice at once.
    fake.lose(A.once);
    const buy = () => k.act(A.once, { op: "buy", merchantName: "Test Merchant", itemId: IDS.log, batches: 1 });
    const both = await Promise.all([buy(), buy()]);
    for (const r of both) assert.equal(r.json?.status, "confirmed", r.text);
    assert.equal(fake.sent(A.once, "trade").length, 1, "one trade");
  });

  test("with no new session to be had, the action is not sent, then or later", async () => {
    fake.state.heartbeatMs = 60_000;
    await k.act(A.shut, { op: "arm" });
    fake.state.open = false;
    fake.lose(A.shut);
    const r = await k.act(A.shut, { op: "action", action: { kind: "eat" } });
    assert.match(r.json?.error ?? r.json?.detail ?? "", /asked for again until it does/, r.text);
    fake.open();
    await eventually(async () => (await k.look(A.shut)).control.armed, 40_000, "control to come back");
    await wait(3_000);
    assert.equal(fake.sent(A.shut).length, 0);
  });

  test("Release while waiting is not undone", async () => {
    await k.working(A.letGo);
    await k.longQueue(A.letGo);
    await k.working(A.letGoAsking);
    fake.dropAll();
    await eventually(async () => (await k.banner())?.agentIds.length === 2, 40_000, "Lite to wait for both");

    const r = await k.act(A.letGo, { op: "release" });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.armed, false);
    assert.equal(r.json.waiting, null, "no longer waited for");

    // The other two with a claim on its way, on a game slow to answer: one waited for, one whose switch is new.
    await k.switchOn(A.letGoLate, "work");
    fake.state.claimMs = 5_000;
    fake.open();
    for (const id of [A.letGoAsking, A.letGoLate]) {
      await eventually(() => k.claims(id).some((c) => c.granted === null), 70_000, "a claim on its way");
      const x = await k.act(id, { op: "release" });
      assert.equal(x.status, 200, x.text);
    }
    await wait(20_000);
    fake.state.claimMs = 0;
    const sent = fake.state.actions.length;
    const claims = k.claims(A.letGo).length;
    await wait(15_000);
    assert.equal(k.claims(A.letGo).length, claims, "not asked for again");
    assert.equal(fake.state.actions.length, sent, "nothing sent for any of them");
    for (const id of [A.letGo, A.letGoAsking, A.letGoLate]) {
      const c = await k.look(id);
      assert.deepEqual([c.control.armed, c.control.waiting, k.on(c)], [false, null, []], `${fake.agent(id).name}: let go, and stays so`);
      assert.equal(fake.held(id), false, `${fake.agent(id).name}: no session left held`);
      assert.equal(c.craftJob, null);
    }
    assert.equal(await k.banner(), null);
  });

  test("a run on the Map tab, cut off on its way to its tile, waits and then gets there", async () => {
    // Along the street it stands on, in the saved world file.
    fake.agent(A.run).position = { spaceId: "central", x: 36, y: 50 };
    const tile = { x: 44, y: 49 };
    const run = async () => (await lite.get("/api/placements")).json.runs.flatMap((r) => r.agents).find((a) => a.agentId === A.run);
    const walks = () => fake.sent(A.run, "move_to").length;
    await k.working(A.run);
    // Walks take their time: the game has the order, and the agent is not there yet.
    fake.state.noEffect.add("move_to");
    const r = await lite.post("/api/stage", { op: "solo", agentId: A.run, spaceId: "central", slot: tile });
    assert.equal(r.status, 200, r.text);
    await eventually(() => walks() > 0, 15_000, "the walk to be sent");
    // Left on the map, where each look finds it idle and short of its tile: eight of those used to end the run.
    fake.dropAll({ outOfWorld: false });
    await eventually(async () => (await k.look(A.run)).control.waiting, 20_000, "Lite to wait for it");
    const sent = walks();
    await wait(40_000);
    const held = await run();
    assert.notEqual(held?.state, "failed", held?.note);
    assert.match(held.note, /asked for again until it does/, "the run says what it waits for");
    assert.equal(walks(), sent, "no walk sent meanwhile");

    fake.state.noEffect.clear();
    fake.open();
    await eventually(async () => (await run())?.state === "placed", 80_000, "it to reach its tile");
    const { spaceId, x, y } = fake.agent(A.run).position;
    assert.deepEqual({ spaceId, x, y }, { spaceId: "central", ...tile });
    // Let go, it is back to the switch it had.
    const works = k.works(A.run);
    const done = await lite.post("/api/stage", { op: "solo-release", agentId: A.run });
    assert.equal(done.status, 200, done.text);
    assert.deepEqual(k.on(await k.look(A.run)), ["work"]);
    await eventually(() => k.works(A.run) > works, 40_000, "work to carry on");
  });

  test("another controller having the agent still stops everything, and All On puts back what was on", async () => {
    // An older pause, with less on: what All On used to put back.
    await k.switchOn(A.taken, "eat");
    await k.act(A.taken, { op: "automation-all", on: false });
    await k.switchOn(A.taken, "eat");
    await k.working(A.taken);
    await k.working(A.mine);

    fake.takenBy(A.taken);
    const sent = fake.sent(A.taken).length;
    await wait(20_000);
    assert.deepEqual(k.on(await k.look(A.taken)), ["eat", "work"], "not at first sight: the map may be behind");
    const c = await eventually(async () => {
      const x = await k.look(A.taken);
      return k.on(x).length === 0 ? x : null;
    }, 110_000, "its switches to go off");
    assert.ok(c.automationLog.some((l) => l.kind === "stopped" && /Control was lost/.test(l.text)), "its log says why");
    assert.deepEqual([c.control.armed, c.control.waiting], [false, null]);
    assert.equal(await k.banner(), null, "nothing is waited for");
    const claims = k.claims(A.taken).length;
    await wait(12_000);
    assert.equal(k.claims(A.taken).length, claims, "and it is not fought for");
    assert.equal(fake.sent(A.taken).length, sent, "nothing sent since");

    const mine = await k.look(A.mine);
    assert.deepEqual([mine.control.armed, k.on(mine)], [true, ["work"]], "the other agent is not touched");
    k.neverStopped(mine);

    fake.takenBy(A.taken, null);
    const r = await lite.post("/api/fleet", { op: "resume", agentIds: [A.taken] });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(k.on(await k.look(A.taken)), ["eat", "work"], "all that was on, not the older pause's");
    assert.equal(fake.held(A.taken), true);
  });
});

describe("a restart while the game gives nobody control", () => {
  let fake;
  let lite;
  let k;
  let dataDir;
  const A = {};
  // The six minutes a start used to try for, made short. LITE_TEST_SLOW=1 waits out the real ones.
  const SLOW = process.env.LITE_TEST_SLOW === "1";
  const GIVE_UP_MS = SLOW ? 6 * 60_000 : 10_000;
  const start = () => startLite({ gameUrl: fake.url, tokens: [KEY], dataDir, env: SLOW ? {} : { MCITY_RESUME_GIVE_UP_MS: String(GIVE_UP_MS) } });

  before(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "lite-drop-"));
    fake = await createFakeGame();
    fake.addHosted({ name: "Of the city" });
    for (const name of ["work", "queue", "letGo", "letGoQueue", "taken"]) A[name] = fake.addAgent(KEY, { name }).id;
    k = kit(fake, () => lite);
  });
  after(async () => {
    await lite?.stop();
    await fake?.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  test("it is waited out past the time a start used to give up, and everything carries on", async () => {
    lite = await start();
    for (const id of [A.work, A.letGo, A.taken]) await k.working(id);
    for (const id of [A.queue, A.letGoQueue]) await k.longQueue(id);
    await lite.stop();
    fake.dropAll();
    fake.takenBy(A.taken);
    lite = await start();
    const started = Date.now();
    // Past the limit by one whole wait at the slowest pace, a minute.
    await wait(GIVE_UP_MS + 65_000);

    const work = await k.look(A.work);
    assert.deepEqual(k.on(work), ["work"]);
    assert.ok(work.control.waiting, "still waited for");
    assert.ok(work.automationLog.some((l) => /Retaking control after a restart/.test(l.text)));
    assert.ok(!work.automationLog.some((l) => /Could not take control back/.test(l.text)), "not given up");
    k.neverStopped(work);
    assert.equal((await k.look(A.queue)).craftJob?.status, "running");
    const held = (await k.banner())?.agentIds ?? [];
    assert.ok(held.includes(A.work) && held.includes(A.queue), "the banner has the switch's agent and the queue's");
    // The one somebody else has is given up past the limit, as it always was.
    assert.ok((await k.look(A.taken)).automationLog.some((l) => /Could not take control back after a restart/.test(l.text)), "the taken one is not waited for");

    const [works, crafts] = [k.works(A.work), k.crafts(A.queue)];
    fake.state.claimMs = 5_000;
    fake.open();
    // Released with a claim on its way: a switch's, and a craft queue's.
    for (const id of [A.letGo, A.letGoQueue]) {
      await eventually(() => k.claims(id).some((c) => c.granted === null), 70_000, "a claim on its way");
      const r = await k.act(id, { op: "release" });
      assert.equal(r.status, 200, r.text);
    }
    await eventually(() => k.works(A.work) > works, 80_000, "work to carry on");
    await eventually(() => k.crafts(A.queue) > crafts, 80_000, "the craft queue to carry on");
    assert.ok(Date.now() - started > GIVE_UP_MS, "past the limit");
    await wait(10_000);
    for (const id of [A.letGo, A.letGoQueue]) {
      const c = await k.look(id);
      assert.deepEqual([c.control.armed, c.control.waiting, k.on(c), c.craftJob], [false, null, [], null], `${fake.agent(id).name}: let go, and stays so`);
      assert.equal(fake.held(id), false, `${fake.agent(id).name}: no session left held`);
    }
    const back = await k.look(A.work);
    assert.ok(back.automationLog.some((l) => /Back after a restart — control retaken after/.test(l.text)));
    assert.equal(back.control.armed, true);
  });
});
