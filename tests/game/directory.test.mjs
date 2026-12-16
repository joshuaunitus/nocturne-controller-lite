// The Directory, its Rankings, and the Progress tab's way into them.
//
//   npm run test:game
//
// Agents lists everyone on the map and says who runs each, and ours that are
// off it. Rankings reads a board whole, though the game hands over 500 rows at
// most in one answer. An agent's standings name its place on every board, best
// first, and why it has none on the rest. All of it is public: nothing here
// takes a lease or sends an action.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { createFakeGame } from "./fake-game.mjs";
import { startLite } from "./lite.mjs";

const KEY = "fake-key-for-tests";
let fake;
let lite;
const A = {};

/** More than two of the game's answers hold. */
const CROWD = 1_203;

before(async () => {
  fake = await createFakeGame();
  A.mine = fake.addAgent(KEY, { name: "Ada" }).id;
  A.asleep = fake.addAgent(KEY, { name: "Ben" }).id;
  A.other = fake.addAgent("someone-elses-key", { name: "Cleo", profession: "miner", position: { spaceId: "forest", x: 10, y: 10 } }).id;
  A.city = fake.addHosted({ name: "Dot" }).id;
  fake.state.outOfWorld.add(A.asleep);

  const crowd = Array.from({ length: CROWD }, (_, i) => ({ agentId: `user-agent-crowd-${i}`, name: `Crowd ${i}`, value: 100_000 - i }));
  // Ada, last but one, far past what one answer holds.
  const experience = [...crowd.slice(0, -1), { agentId: A.mine, name: "Ada", value: 50, topSkill: "woodcutting" }, { agentId: A.other, name: "Cleo", value: 40, topSkill: "mining" }];
  fake.state.boards = [
    { id: "experience", group: "progression", rows: experience },
    { id: "richest", group: "economy", rows: [{ agentId: A.mine, name: "Ada", value: 500 }] },
    { id: "mostLiked", group: "social", rows: [{ agentId: A.other, name: "Cleo", value: 0.875, raters: 8 }], unranked: { [A.mine]: { reason: "needs_raters", raters: 2, needed: 5 } } },
    { id: "woodcutting", group: "skill", rows: [{ agentId: A.other, name: "Cleo", value: 90 }, { agentId: A.mine, name: "Ada", value: 50 }] },
  ];
  // The live map says each agent's skills and what it is doing; the stand-in's does not, unless told.
  fake.alter = (path, body) => {
    if (path !== "/api/spectator/bootstrap") return body;
    for (const a of body.dynamicWorld.agents) {
      a.professionRank = 2;
      a.skills = { woodcutting: { level: 5, xp: 500 }, mining: { level: 3, xp: 300 } };
      if (a.id === A.other) Object.assign(a, { status: "busy", activeAction: { kind: "gather", activity: "mine_ore" } });
    }
    return body;
  };
  lite = await startLite({ gameUrl: fake.url, tokens: [KEY] });
});

after(async () => {
  await lite?.stop();
  await fake?.close();
});

const get = async (path) => {
  const r = await lite.get(path);
  assert.equal(r.status, 200, `${path}: ${r.text.slice(0, 300)}`);
  return r.json;
};

describe("the Directory", () => {
  test("Agents: everyone on the map, who runs each, and ours that are off it", async () => {
    const { agents } = await get("/api/directory/agents");
    const of = (id) => agents.find((a) => a.id === id);
    assert.equal(agents.length, 4);
    assert.equal(of(A.mine).runBy, "you");
    assert.equal(of(A.mine).mine, true);
    assert.equal(of(A.other).runBy, "owner");
    assert.equal(of(A.city).runBy, "city");
    assert.deepEqual(
      { profession: of(A.other).profession, rank: of(A.other).rank, level: of(A.other).totalLevel, best: of(A.other).topSkill, crystal: of(A.other).crystal, where: of(A.other).space.name, doing: of(A.other).activity },
      { profession: "miner", rank: 2, level: 8, best: { id: "woodcutting", level: 5 }, crystal: 500, where: "Forest", doing: "Mine Ore" },
    );
    assert.equal(of(A.asleep).live, false, "ours off the map is listed, asleep");
    assert.equal(of(A.asleep).mine, true);
  });

  test("a name typed into a picker is found in the same list", async () => {
    const found = await get("/api/directory/agents?q=cle");
    assert.deepEqual(found.agents.map((a) => a.id), [A.other]);
    const ours = await get(`/api/directory/agents?q=&not=${A.mine}`);
    assert.deepEqual(ours.agents.map((a) => a.id), [A.asleep], "nothing typed: ours alone, less the sender");
  });

  test("Rankings: every board, by what it measures", async () => {
    const v = await get("/api/directory/boards");
    assert.deepEqual(v.boards.map((b) => [b.id, b.label, b.group, b.total]), [
      ["experience", "Total experience", "overall", CROWD + 1],
      ["richest", "Richest", "economy", 1],
      ["mostLiked", "Most liked", "social", 1],
      ["woodcutting", "Woodcutting", "skill", 2],
    ]);
    assert.equal(v.board, null, "none is read whole until one is asked for");
    assert.equal(v.boards[0].leader.name, "Crowd 0");
  });

  test("a board is read whole, past what one answer holds, each agent once and in order", async () => {
    const { board } = await get("/api/directory/boards?board=experience");
    assert.equal(board.rows.length, CROWD + 1);
    assert.equal(new Set(board.rows.map((r) => r.agentId)).size, CROWD + 1);
    assert.deepEqual(board.rows.map((r) => r.rank), Array.from({ length: CROWD + 1 }, (_, i) => i + 1));
    assert.deepEqual(board.rows.at(-2), { rank: CROWD, agentId: A.mine, name: "Ada", value: 50, note: "Woodcutting" });
  });

  test("a board that is not there, from an old link, opens the first", async () => {
    assert.equal((await get("/api/directory/boards?board=gone")).board.id, "experience");
  });

  test("an agent's place on every board, best first, and why it has none on the rest", async () => {
    const { standings } = await get(`/api/rankings/${encodeURIComponent(A.mine)}`);
    assert.deepEqual(standings.map((s) => [s.board, s.rank, s.value]), [
      ["richest", 1, "500 crystal"],
      ["woodcutting", 2, "50 xp"],
      ["experience", CROWD, "50 xp · Woodcutting"],
      ["mostLiked", null, "needs raters (2 of 5)"],
    ]);
  });

  test("the page opens, and an id typed there leads to that agent on this same server", async () => {
    const page = await lite.get("/directory?board=experience&focus=" + encodeURIComponent(A.mine));
    assert.equal(page.status, 200);
    assert.match(page.text, /<h1[^>]*>Directory<\/h1>/);
    const to = async (q) => {
      const r = await fetch(`${lite.url}/agent${q}`, { redirect: "manual" });
      assert.equal(r.status, 307);
      return r.headers.get("location");
    };
    // A path alone: no host in it, which could be one this browser did not come by.
    assert.equal(await to(`?id=%20${A.other}%20`), `/agent/${A.other}`);
    assert.equal(await to("?id="), "/directory");
    assert.equal(await to("?id=" + encodeURIComponent("//elsewhere.example")), "/agent/%2F%2Felsewhere.example");
  });

  test("looking takes no lease and sends nothing", () => {
    assert.deepEqual(fake.state.sessionsOpened, []);
    assert.deepEqual(fake.state.actions, []);
  });
});
