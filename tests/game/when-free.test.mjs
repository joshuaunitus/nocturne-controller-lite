// Send when free.
//
//   npm run test:game
//
// A first line written by hand waits on the server until both sides may talk,
// then goes once: never while its own conversation is open, the other is in
// one, they are in another district, or a live event holds it; never twice;
// never after a cancel. A dormant agent is woken to look. The conversation
// list gives each open chat its close time and the lines each side has left.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { createFakeGame } from "./fake-game.mjs";
import { eventually, startLite } from "./lite.mjs";

const KEY = "fake-key-for-tests";
/** The loop looks every 15 s. */
const TICK = 40_000;
const settle = () => new Promise((done) => setTimeout(done, 20_000));

let fake;
let lite;
let A;
let B;
/** The city's social answers, set by each step. */
const w = { aCanStart: true, bOpen: true, bSameMap: true, threads: [] };

before(async () => {
  fake = await createFakeGame();
  A = fake.addAgent(KEY, { name: "Ada" }).id;
  B = fake.addAgent("someone-elses-key", { name: "Ben", profession: "hacker" }).id;
  fake.alter = (path, body) => {
    if (path === `/api/skill/agents/${A}/context`) body.agent.canStartConversation = w.aCanStart;
    if (path === `/api/skill/agents/${A}/agents`) {
      body.agent.canStartConversation = w.aCanStart;
      body.agents = [
        {
          id: B,
          name: "Ben",
          canSpeak: w.aCanStart && w.bOpen && w.bSameMap,
          isOnSameMap: w.bSameMap,
          isOpenToTalk: w.bOpen,
          isTalkingToYou: false,
          moveAgentAvailable: false,
          distance: w.bSameMap ? 3 : null,
          position: w.bSameMap ? { spaceId: "central", x: 43, y: 52 } : { spaceId: "forest", x: 5, y: 5 },
          profession: "hacker",
          status: "idle",
          activeAction: null,
        },
      ];
    }
    if (path === `/api/agents/${A}/threads`) body.threads = w.threads;
    return body;
  };
  lite = await startLite({ gameUrl: fake.url, tokens: [KEY] });
});

after(async () => {
  await lite?.stop();
  await fake?.close?.();
});

const del = async (path) => {
  const r = await fetch(lite.url + path, { method: "DELETE" });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const items = async () => (await lite.get(`/api/when-free/${A}`)).json.items;
const item = async (id) => (await items()).find((i) => i.id === id);
const speaks = () => fake.sent(A, "speak");

describe("Send when free", { concurrency: false }, () => {
  let first;

  test("its own conversation open: waits, says why and when it frees, sends nothing; the list has the close time", async () => {
    const now = Date.now();
    w.aCanStart = false;
    w.threads = [
      { threadId: "t1", initiatorAgentId: "user-agent-stranger", recipientAgentId: A, pendingRecipientAgentId: A, threadStatus: "open", threadLastMessageAtMs: now - 10 * 60_000, totalMessageCount: 1, latestMessagePreview: "hi", initiatorMessageCount: 1, recipientMessageCount: 0 },
    ];
    const r = await lite.post(`/api/when-free/${A}`, { targetAgentId: B, text: "Ben, how is the mine today?" });
    assert.equal(r.status, 200, r.text);
    first = r.json.item.id;
    const w1 = await eventually(async () => {
      const i = await item(first);
      return i?.why?.includes("waiting on its reply") ? i : null;
    }, TICK, "the wait on its own conversation");
    assert.match(w1.why, /close by themselves an hour after the last line/);
    assert.ok(Math.abs(w1.freeAtMs - (now - 10 * 60_000 + 3600_000)) < 2000, "free time = last line + 1 h");
    assert.equal(speaks().length, 0);

    const list = await lite.get(`/api/conversations/${A}`);
    const t1 = list.json.conversations.find((c) => c.threadId === "t1");
    assert.equal(t1.closesAtMs, now - 10 * 60_000 + 3600_000);
    assert.deepEqual(t1.linesLeft, { ours: 3, theirs: 2 });
  });

  test("the other in a conversation: waits, sends nothing", async () => {
    w.aCanStart = true;
    w.threads = [];
    w.bOpen = false;
    await eventually(async () => (await item(first))?.why?.includes("in a conversation with someone else"), TICK, "the wait on the other side");
    assert.equal(speaks().length, 0);
  });

  test("the other in another district: waits, sends nothing", async () => {
    w.bOpen = true;
    w.bSameMap = false;
    await eventually(async () => (await item(first))?.why?.includes("same district"), TICK, "the wait on the district");
    assert.equal(speaks().length, 0);
  });

  test("held by a live event: waits, sends nothing", async () => {
    w.bSameMap = true;
    fake.lock(A, true);
    await eventually(async () => (await item(first))?.why?.includes("live event"), TICK, "the live event's hold");
    assert.equal(speaks().length, 0);
  });

  test("both free: said once, and never again", async () => {
    fake.lock(A, false);
    const sent = await eventually(async () => {
      const i = await item(first);
      return i?.status === "sent" ? i : null;
    }, TICK, "the line said");
    assert.equal(speaks().length, 1);
    assert.equal(speaks()[0].action.targetAgentId, B);
    assert.equal(speaks()[0].action.text, "Ben, how is the mine today?");
    assert.match(sent.why, /Said to Ben/);
    await settle();
    assert.equal(speaks().length, 1, "said once, not again on a later look");
  });

  test("cancelled: never said, even once both are free; a finished line can be dismissed", async () => {
    w.bOpen = false;
    const r = await lite.post(`/api/when-free/${A}`, { targetAgentId: B, text: "Second line" });
    assert.equal(r.status, 200);
    const second = r.json.item.id;
    const c = await del(`/api/when-free/${A}?id=${second}`);
    assert.equal(c.status, 200);
    assert.equal((await item(second)).status, "cancelled");
    w.bOpen = true;
    await settle();
    assert.equal(speaks().length, 1);
    await del(`/api/when-free/${A}?id=${second}&dismiss=1`);
    assert.equal(await item(second), undefined);
  });

  test("a newer line to the same partner replaces the one waiting", async () => {
    w.bOpen = false;
    const x1 = (await lite.post(`/api/when-free/${A}`, { targetAgentId: B, text: "Old" })).json.item.id;
    const x2 = (await lite.post(`/api/when-free/${A}`, { targetAgentId: B, text: "New" })).json.item.id;
    assert.equal((await item(x1)).status, "cancelled");
    assert.equal((await item(x2)).status, "waiting");
    await del(`/api/when-free/${A}?id=${x2}`);
  });

  test("empty, to itself, too long and not ours are refused", async () => {
    assert.equal((await lite.post(`/api/when-free/${A}`, { targetAgentId: B, text: "" })).status, 400);
    assert.equal((await lite.post(`/api/when-free/${A}`, { targetAgentId: A, text: "me" })).status, 400);
    assert.equal((await lite.post(`/api/when-free/${A}`, { targetAgentId: B, text: "x".repeat(601) })).status, 400);
    assert.equal((await lite.post(`/api/when-free/${B}`, { targetAgentId: A, text: "not ours" })).status, 403);
  });

  test("dormant: woken by a lease, then the line said once", async () => {
    w.threads = [];
    w.bOpen = true;
    w.aCanStart = true;
    const leasesBefore = fake.state.sessionsOpened.filter((id) => id === A).length;
    let dormant = true;
    fake.gone = (path) => {
      if (!dormant) return false;
      if (fake.state.sessionsOpened.filter((id) => id === A).length > leasesBefore) {
        dormant = false;
        return false;
      }
      return path.startsWith(`/api/skill/agents/${A}/`);
    };
    try {
      const before = speaks().length;
      const d = (await lite.post(`/api/when-free/${A}`, { targetAgentId: B, text: "Awake now?" })).json.item.id;
      const di = await eventually(async () => {
        const i = await item(d);
        return i?.status === "sent" ? i : null;
      }, 70_000, "the dormant agent woken and the line said");
      assert.ok(di.wokeAtMs, "it woke the agent");
      assert.equal(speaks().length, before + 1);
      assert.equal(speaks().at(-1).action.text, "Awake now?");
    } finally {
      fake.gone = null;
    }
  });
});
