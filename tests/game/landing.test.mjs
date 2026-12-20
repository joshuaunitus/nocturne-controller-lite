// Where to work a source found in several places, and the node named on landing.
//
//   npm run test:game
//
// - Of several forests (or mines) in other districts, travel goes to the one
//   whose free nodes are the least walk from where it lands. It went to the
//   first on the game's list, whatever was free there.
// - Asked for a source alone, the game may choose a node in another district
//   (2026-12-17: an agent taken to one mine was sent on to another). So a
//   gather names its node: on landing, sent by hand, and from where the agent
//   stands, the nearest free one on foot and not one another of ours was just
//   sent to; or the one it is already walking to or working.
//
// The stand-in game here walks an agent a tile a tick to its node, and, sent a
// source alone, chooses a free node in another district and walks it there.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { IDS, createFakeGame } from "./fake-game.mjs";
import { eventually, startLite } from "./lite.mjs";
import { makeWorld } from "./world.mjs";

const KEY = "fake-key-for-tests";
const FOREST = "forest";
const SECOND = "cedar-bison-forest";
const SPACES = new Map(makeWorld().staticWorld.spaces.map((s) => [s.id, s]));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Every tree there is, by id. The game gives each agent the same list, and Lite keeps one copy of where they are. */
const NODES = new Map();
const tree = (id, spaceId, x, y) => {
  NODES.set(id, { id, position: { spaceId, x, y } });
  return id;
};
/**
 * Five trees in the Forest, far from where travel lands (its middle), and five in the Second Forest right beside it.
 * The Forest's come first on the list.
 */
const twoForests = (name) => [
  ...[0, 1, 2, 3, 4].map((i) => tree(`${name}-far-${i}`, FOREST, 70 + i, 62)),
  ...[1, 2, 3, 4, 5].map((i) => tree(`${name}-near-${i}`, SECOND, 40 + i, 35)),
];

/** agent -> its source's trees, in the order the game lists them. */
const offered = new Map();
/** agent -> spaces where nothing is free to it. */
const full = new Map();
/** treeId -> agent at work there. */
const taken = new Map();
/** agent -> where the game is taking it: { nodeId, cross (ticks before it is over in the node's space), path, until }. */
const goal = new Map();
/** agent -> every space it has been in, in order. */
const trail = new Map();

let fake;
let lite;
let timer;
const A = {};

const spaceOf = (id) => NODES.get(id).position.spaceId;
const freeFor = (agentId) => offered.get(agentId).filter((id) => !taken.has(id) && !(full.get(agentId) ?? []).includes(spaceOf(id)));
/** A tile a tick, along x and then along y: the made-up spaces are open inside their walls. */
const pathTo = (from, to) => {
  const out = [];
  let { x, y } = from;
  while (x !== to.x) out.push({ x: (x += Math.sign(to.x - x)), y });
  while (y !== to.y) out.push({ x, y: (y += Math.sign(to.y - y)) });
  return out;
};

before(async () => {
  fake = await createFakeGame();
  const add = (name, position, trees) => {
    A[name] = fake.addAgent(KEY, { name, position }).id;
    offered.set(A[name], trees);
    trail.set(A[name], [position.spaceId]);
  };
  const central = { spaceId: "central", x: 40, y: 52 };

  add("switched", central, twoForests("switched"));
  add("hand", central, twoForests("hand"));
  add("valley", { spaceId: "bison-valley", x: 20, y: 30 }, twoForests("valley"));
  // The Second Forest first on its list, with nothing free in it.
  add("full", central, twoForests("full").reverse());
  full.set(A.full, [SECOND]);
  // Two at one tile, with the same trees in Central.
  const pair = [tree("pair-1", "central", 46, 52), tree("pair-2", "central", 48, 52), tree("pair-3", "central", 70, 70)];
  add("one", central, pair);
  add("two", central, pair);
  // In the Second Forest already: the nearer tree second on the list.
  add("here", { spaceId: SECOND, x: 20, y: 20 }, [tree("here-1", SECOND, 60, 60), tree("here-2", SECOND, 22, 24)]);
  // A walk of some seconds to the nearer.
  add("again", central, [tree("again-1", "central", 70, 52), tree("again-2", "central", 40, 66)]);
  add("named", central, [tree("named-1", "central", 42, 52), tree("named-2", "central", 80, 80)]);

  fake.alter = (path, body) => {
    const id = decodeURIComponent(path.split("/")[4] ?? "");
    if (!offered.has(id)) return body;
    if (path.endsWith("/resources")) {
      const at = fake.agent(id).position.spaceId;
      return {
        resources: [...NODES.values()].map((t) => ({
          ...t,
          areaId: t.position.spaceId,
          name: "Tree",
          kind: "tree_stand",
          interaction: "chop_wood",
          state: taken.has(t.id) ? "busy" : "available",
          reservedBy: taken.get(t.id) ?? null,
          availableToAgent: !taken.has(t.id),
          sameSpace: t.position.spaceId === at,
          distance: 1,
        })),
      };
    }
    if (path.endsWith("/progression")) {
      body.capabilities.sources = [
        { sourceId: IDS.tree, skill: "woodcutting", level: 20, requiredLevel: 1, failureReason: null, nodeIds: [...offered.get(id)], availableNodeIds: freeFor(id) },
      ];
      const g = goal.get(id);
      body.activeWork = g ? { kind: "gather", node_id: g.nodeId, source_id: IDS.tree } : null;
    }
    return body;
  };

  fake.onAction = (a, act, refused) => {
    if (refused || !offered.has(a.id)) return;
    if (act.kind === "travel_to_district") {
      goal.delete(a.id);
      a.activeAction = null;
      return;
    }
    if (act.kind !== "gather") return;
    // A source alone: a free node in another district than the one it is in, as the game chose on 2026-12-17.
    const free = freeFor(a.id);
    const nodeId = act.nodeId ?? free.find((id) => spaceOf(id) !== a.position.spaceId) ?? free[0];
    if (!nodeId) return;
    const was = goal.get(a.id);
    if (was?.nodeId === nodeId && was.until) return; // Pressed again while at it: it carries on.
    const p = NODES.get(nodeId).position;
    const inside = p.spaceId === a.position.spaceId;
    goal.set(a.id, { nodeId, cross: inside ? 0 : 3, path: inside ? pathTo(a.position, p) : [], until: null });
    a.activeAction = { actionId: "g", kind: "gather", activity: "chop_wood", phase: "traveling", destination: p, engageTargetId: nodeId, startedAtMs: null, endsAtMs: null };
  };

  timer = setInterval(() => {
    for (const a of fake.state.agents.values()) {
      const log = trail.get(a.id);
      if (!log) continue;
      const g = goal.get(a.id);
      if (g && g.cross > 0) {
        // The long walk over: it comes out in the node's space.
        if (--g.cross === 0) {
          const p = NODES.get(g.nodeId).position;
          const entry = SPACES.get(p.spaceId).entry;
          a.position = { spaceId: p.spaceId, x: entry.x, y: entry.y };
          g.path = pathTo(a.position, p);
        }
      } else if (g && g.path.length) a.position = { spaceId: a.position.spaceId, ...g.path.shift() };
      else if (g && !g.until) {
        g.until = Date.now() + 2_000;
        taken.set(g.nodeId, a.id);
        a.activeAction = { ...a.activeAction, phase: "active", startedAtMs: Date.now(), endsAtMs: g.until };
      } else if (g && Date.now() >= g.until) {
        taken.delete(g.nodeId);
        goal.delete(a.id);
        a.activeAction = null;
        a.pulls = (a.pulls ?? 0) + 1;
      }
      if (log.at(-1) !== a.position.spaceId) log.push(a.position.spaceId);
    }
  }, 500);

  lite = await startLite({ gameUrl: fake.url, tokens: [KEY] });
  for (const id of Object.values(A)) {
    const r = await lite.post(`/api/control/${encodeURIComponent(id)}`, { op: "arm" });
    assert.equal(r.status, 200, r.text);
  }
});

after(async () => {
  clearInterval(timer);
  await lite?.stop();
  await fake?.close();
});

const post = async (id, body) => {
  const r = await lite.post(`/api/control/${encodeURIComponent(id)}`, body);
  assert.equal(r.status, 200, r.text);
  return r.json;
};
const switchOn = (id) => post(id, { op: "automation", automation: { chop: { enabled: true, target: IDS.tree } } });
const press = (id, over = {}) => post(id, { op: "action", action: { kind: "gather", sourceId: IDS.tree, ...over } });
const release = (id) => post(id, { op: "release" });
const sent = (id) =>
  fake.sent(id).map((s) => (s.action.kind === "gather" ? `gather ${s.action.nodeId ?? "(no node)"}` : s.action.kind === "travel_to_district" ? `travel ${s.action.districtId}` : s.action.kind));
const said = (id) => `sent ${sent(id).join(" | ")}; went ${trail.get(id).join(" > ")}`;
const worked = (id, n = 1, ms = 60_000) => eventually(() => (fake.agent(id).pulls ?? 0) >= n, ms, `${n} pull(s); ${said(id)}`);
const gathers = (id) => fake.sent(id, "gather").map((s) => s.action.nodeId ?? null);

describe("the forest chosen, and the tree named", { concurrency: true }, () => {
  test("switched on in Central: one trip, to the forest with free trees nearest where travel lands, and it stays", async () => {
    await switchOn(A.switched);
    await worked(A.switched, 2);
    assert.deepEqual(trail.get(A.switched), ["central", SECOND], said(A.switched));
    assert.equal(fake.sent(A.switched, "travel_to_district").length, 1, said(A.switched));
    await release(A.switched);
  });

  test("pressed by hand: travels to that forest, and names the tree nearest where it lands", async () => {
    const out = await press(A.hand);
    assert.equal(out.detail, "Off to Second Forest by district travel, then starting there.");
    await worked(A.hand);
    assert.deepEqual(trail.get(A.hand), ["central", SECOND], said(A.hand));
    assert.equal(gathers(A.hand)[0], "hand-near-1", said(A.hand));
    await release(A.hand);
  });

  test("from the Valley, next to Central, the same", async () => {
    await switchOn(A.valley);
    await worked(A.valley);
    assert.deepEqual(trail.get(A.valley), ["bison-valley", SECOND], said(A.valley));
    await release(A.valley);
  });

  test("a forest with nothing free is not gone to, first on the list or not", async () => {
    await switchOn(A.full);
    await worked(A.full);
    assert.deepEqual(trail.get(A.full), ["central", FOREST], said(A.full));
    await release(A.full);
  });

  test("two sent together from one tile take different trees", async () => {
    await Promise.all([press(A.one), press(A.two)]);
    await Promise.all([worked(A.one), worked(A.two)]);
    const [a, b] = [A.one, A.two].map((id) => gathers(id)[0]);
    assert.ok(a && b, `${said(A.one)}\n${said(A.two)}`);
    assert.notEqual(a, b);
    assert.deepEqual(new Set([a, b]), new Set(["pair-1", "pair-2"]));
    await Promise.all([release(A.one), release(A.two)]);
  });

  test("in the forest already: the nearest tree is named, at once, whatever comes first on the list", async () => {
    await press(A.here);
    await worked(A.here);
    assert.deepEqual(sent(A.here), ["gather here-2"], said(A.here));
    assert.deepEqual(trail.get(A.here), [SECOND]);
    await release(A.here);
  });

  test("pressed again while walking to its tree, and while at it: not moved to another", async () => {
    await press(A.again);
    await eventually(() => fake.agent(A.again).activeAction?.phase === "traveling", 10_000, "on its way");
    await wait(2_000);
    assert.equal(fake.agent(A.again).activeAction?.phase, "traveling", "still on its way");
    await press(A.again);
    await eventually(() => fake.agent(A.again).activeAction?.phase === "active", 30_000, `at it; ${said(A.again)}`);
    await press(A.again);
    const named = gathers(A.again);
    assert.equal(named.length, 3, said(A.again));
    assert.equal(named[0], "again-2", said(A.again));
    assert.deepEqual(new Set(named), new Set(["again-2"]), said(A.again));
    await release(A.again);
  });

  test("a tree named by hand is sent as named", async () => {
    await press(A.named, { nodeId: "named-2" });
    await eventually(() => gathers(A.named).length > 0, 10_000, "the gather");
    assert.deepEqual(gathers(A.named), ["named-2"]);
    await release(A.named);
  });
});
