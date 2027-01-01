// A stand-in for Midnight City, for testing Lite end to end.
//
// A plain HTTP server (Node built-ins only) answering the routes Lite's server
// calls, from one small game state a test can read and change directly. Lite's
// real server is pointed at it through MCITY_OBSERVER_URL (tests/game/lite.mjs),
// so every action Lite would send to the game lands here instead, where a test
// can see it. Nothing here ever reaches the real game.
//
// What it models, and no more:
// - keys that claim agents, control leases, and the session token on actions;
// - each agent's context, progression, inventory, needs, areas, navigation,
//   nearby agents, live events and recent events, in the shapes of
//   src/lib/mcity/types.ts;
// - actions taking effect at once (so Lite's confirmation lands on its first
//   look), refused with an `action_failed` event when an agent is locked in a
//   live event, or when a test says the next one of a kind is refused;
// - the game letting go of agents, as on 2026-12-15 (dropAll, open), one session
//   alone (lose), and an agent another controller holds (takenBy);
// - the leaderboards, with whoever a test puts on them (state.boards);
// - the static world: a small made-up one (world.mjs).
//
// It has no websocket: Lite's live feed then falls back to the bootstrap read,
// which is enough for every route the tests drive.
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

import { makeWorld } from "./world.mjs";

const STATIC = makeWorld();
const WORLD = STATIC.staticWorld;
const CONTENT = WORLD.gameContent;
const ITEMS = new Map(CONTENT.items.map((i) => [i.id, i]));
/** What agents can eat, as the inventory read lists it since skill 2026-12-10: every item with a hunger restore, sorted. */
const FOOD_IDS = CONTENT.items.filter((i) => (i.consumable?.hungerRestore ?? 0) > 0).map((i) => i.id).sort();
const SOURCES = new Map(CONTENT.sources.map((s) => [s.id, s]));
const RECIPES = new Map(CONTENT.recipes.map((r) => [r.id, r]));

/** What a live event lock answers with, in the game's words. */
export const LOCKED_REASON = "A common action has no effect during a live event.";

/** Ids from the made-up world that tests and the default state lean on. */
export const IDS = {
  food: CONTENT.items.find((i) => (i.consumable?.hungerRestore ?? 0) > 0 && !/mushroom/.test(i.id)).id,
  heal: CONTENT.items.find((i) => (i.consumable?.healthRestore ?? 0) > 0 && !(i.consumable?.hungerRestore > 0)).id,
  tree: "tree_stand",
  log: "log",
  terminal: "crypto_terminal",
  planks: "saw_planks",
  plank: "plank",
  quest: CONTENT.quests.find((q) => q.requiredLevel <= 1 && q.areaId).id,
};

function summary(a) {
  return {
    activeAction: a.activeAction,
    activeModule: a.activeModule,
    canStartConversation: true,
    id: a.id,
    isPerformingJob: a.isPerformingJob,
    name: a.name,
    position: { ...a.position },
    profession: a.profession,
    status: "active",
  };
}

function space(id) {
  const s = WORLD.spaces.find((x) => x.id === id) ?? WORLD.spaces[0];
  return { entry: s.entry ?? { spaceId: s.id, x: 1, y: 1 }, height: s.height, width: s.width, id: s.id, kind: s.kind, name: s.name };
}

/** An agent in a fresh state: in Central, carrying a little of everything the tests need. */
export function makeAgent(over = {}) {
  return {
    id: over.id ?? `user-agent-test-${randomUUID().slice(0, 8)}`,
    name: "Testy",
    profession: "lumberjack",
    position: { spaceId: "central", x: 40, y: 52 },
    isPerformingJob: false,
    activeAction: null,
    activeModule: null,
    health: 100,
    maxHealth: 100,
    hunger: 30,
    inventory: { crystal: 500, [IDS.food]: 10, [IDS.heal]: 3, [IDS.log]: 5 },
    equipped: {},
    completedQuestIds: [],
    skills: { woodcutting: 5, mining: 1, hacking: 1, fishing: 1, crafting: 3, farming: 1, scavenging: 1, energy: 1, agility: 1, infiltration: 1 },
    ...over,
  };
}

export async function createFakeGame({ port = 0 } = {}) {
  const started = Date.now();
  // Two ticks a second. The world is one thing for the whole of a tick, so whatever an action changes is seen from the
  // next: Lite rightly takes a second read of the same tick for the same news.
  let reached = 0;
  const tick = () => Math.max(reached, Math.floor((Date.now() - started) / 500));
  const nextTick = () => (reached = tick() + 1);
  const state = {
    /** API key -> the agent ids it claims. */
    keys: new Map(),
    agents: new Map(),
    /** session token -> { sessionId, agentId } */
    sessions: new Map(),
    /** False while the game gives nobody control: every claim is answered with an empty 409. */
    open: true,
    /** How often the game asks for a heartbeat. */
    heartbeatMs: 30_000,
    /** How long a claim takes to be answered. */
    claimMs: 0,
    /** Agents the game has taken out of the world: off its map and 404 to every read, until they are claimed. */
    outOfWorld: new Set(),
    /** agentId -> who else holds it. */
    takenBy: new Map(),
    /** Agents the city's own AI runs, on the map for anyone to see and nobody's to claim. */
    hosted: [],
    /** Every claim received: { agentId, atMs, granted }, `granted` null until it is answered. */
    claims: [],
    /** Actions turned away for want of a session, never taken: { agentId, action, token, atMs }. */
    turnedAway: [],
    /** agentId -> events, oldest first. */
    events: new Map(),
    /**
     * How long an event stays in recent-events. The real game's keep about half a second (measured 2026-12-17 on
     * busy agents: 0.25–0.7 s), so an action's refusal is gone unless it is looked for at once.
     */
    eventLifeMs: 500,
    /** How far the game's clock runs ahead of this PC's (behind, when negative): events carry the game's time. */
    gameClockAheadMs: 0,
    /** A claim granted ends every other session of that agent, as the real game does: two holders take it from one another. */
    newClaimEndsOld: false,
    /** kind -> ms: actions of that kind are taken at once, and answered only this much later (an answer lost on its way). */
    slowAnswer: new Map(),
    /**
     * Open trade offers between agents, in the skill's fields (2026-12-10). The real read's wrapper is not
     * documented; this stand-in sends `{ offers }`.
     */
    tradeOffers: [],
    /** Every POST /api/actions received: { agentId, action, token, atMs, refused }. */
    actions: [],
    /** Every request, for debugging: "METHOD path". */
    requests: [],
    /** kind -> reason: the next action of that kind is refused with it. */
    refuseNext: new Map(),
    /** kinds whose effect never lands (the game took it, nothing shows): Lite's "pending". */
    noEffect: new Set(),
    /** The agent ids a control lease was opened for, in order. */
    sessionsOpened: [],
    /** Live events, in the observer's shape (LiveEventRow). */
    liveEvents: [],
    /**
     * The leaderboards: { id, group, rows: [{ agentId, name, value, … }] }, each best first. `unranked`: why an agent
     * is not on one, by its id.
     */
    boards: [],
    /** Merchants, in the observer's shape. */
    merchants: [
      {
        entityType: "npc",
        kind: "merchant",
        name: "Test Merchant",
        offer: { acceptsItemId: IDS.log, acceptsQuantity: 1, paysItemId: "crystal", paysQuantity: 3, summary: "1 log for 3 crystal" },
        position: { spaceId: "central", x: 42, y: 52 },
        source: "test",
        trade: { batchMultiple: 1, itemId: IDS.log, merchantName: "Test Merchant", minQuantity: 1 },
      },
      // A buy, shaped as the game's are (merchants read 2026-12-01): the agent hands over crystal, `trade.itemId`
      // is crystal, and the quantity counts crystal — 58 for one fish.
      {
        entityType: "npc",
        kind: "merchant",
        name: "Test Grocer",
        offer: { acceptsItemId: "crystal", acceptsQuantity: 58, paysItemId: IDS.food, paysQuantity: 1, summary: "58 crystal for 1 food" },
        position: { spaceId: "central", x: 43, y: 52 },
        source: "test",
        trade: { batchMultiple: 58, itemId: "crystal", merchantName: "Test Grocer", minQuantity: 58 },
      },
    ],
  };

  // `shownAtMs` is this PC's time, for how long the event is kept; it is never sent.
  const event = (agentId, payload) => {
    const list = state.events.get(agentId) ?? [];
    const now = Date.now();
    list.push({ eventId: `ev-${randomUUID()}`, emittedAt: now + state.gameClockAheadMs, tick: tick(), payload: { agentId, ...payload }, shownAtMs: now });
    state.events.set(agentId, list.slice(-200));
  };
  /** An agent's events as recent-events gives them: those still kept, newest first. */
  const recentEvents = (agentId, limit) => {
    const now = Date.now();
    return (state.events.get(agentId) ?? [])
      .filter((e) => now - e.shownAtMs <= state.eventLifeMs)
      .slice(-limit)
      .reverse()
      .map(({ shownAtMs: _kept, ...e }) => e);
  };

  const fake = {
    state,
    url: "",
    /** Adds an agent, claimed by `key`. Returns it. */
    addAgent(key, over = {}) {
      const a = makeAgent(over);
      state.agents.set(a.id, a);
      state.keys.set(key, [...(state.keys.get(key) ?? []), a.id]);
      return a;
    },
    agent: (id) => state.agents.get(id),
    /**
     * The game lets go of every agent at once, as on 2026-12-15 at 17:02: every session gone, what each agent was
     * doing ended, and each claim answered with an empty 409 until `open`. `outOfWorld`: off the map as well, until
     * claimed again.
     */
    dropAll({ outOfWorld = true } = {}) {
      state.open = false;
      state.sessions.clear();
      for (const a of state.agents.values()) {
        a.isPerformingJob = false;
        a.activeAction = null;
        if (outOfWorld) state.outOfWorld.add(a.id);
      }
    },
    /** Claims are granted again. */
    open() {
      state.open = true;
    },
    /** One agent's session is gone, and nothing else: a new one is to be had. */
    lose(agentId) {
      for (const [token, s] of state.sessions) if (s.agentId === agentId) state.sessions.delete(token);
    },
    /** Another controller has the agent: in the world, our session ended, our claims refused, and the map shows it held. Null: it is free again. */
    takenBy(agentId, who = "another controller") {
      if (!who) return state.takenBy.delete(agentId);
      fake.lose(agentId);
      state.outOfWorld.delete(agentId);
      state.takenBy.set(agentId, who);
    },
    /** Whether Lite (or anything else here) holds a session for an agent. */
    held: (agentId) => [...state.sessions.values()].some((s) => s.agentId === agentId),
    /** An agent of the city's own, held by the city's AI: it says nothing of who controls the rest. */
    addHosted(over = {}) {
      const a = makeAgent(over);
      state.hosted.push(a);
      return a;
    },
    /** Locks (or with false, frees) an agent in a live event, as a rap battle does. */
    lock(agentId, on = true, allowedActions = ["vote"]) {
      state.agents.get(agentId).activeModule = on ? { id: "rap_battle", eventId: "event-A", allowedActions, locksCommonActions: true } : null;
    },
    /** The next action of `kind` is refused. `afterMs`: the refusal comes that much later, as one does during a walk. */
    refuseNext(kind, reason = "Not now.", { afterMs = 0 } = {}) {
      state.refuseNext.set(kind, { reason, afterMs });
    },
    /** A line in the agent's event log, as the game writes them. */
    event,
    /** Another agent acts in the world as its own controller would (an accept, say): applied as the game would, not counted as Lite's. */
    act(agentId, action) {
      nextTick();
      apply(state.agents.get(agentId), action);
    },
    /** The actions Lite sent for an agent, optionally of one kind. */
    sent(agentId, kind) {
      return state.actions.filter((a) => a.agentId === agentId && (!kind || a.action.kind === kind));
    },
    clearSent() {
      state.actions.length = 0;
    },
    /** A test's hook, called after every action the game receives: (agent, action, refusedWith). */
    onAction: null,
    /**
     * Changes an answer on its way out, as a game update would: (path, body) => the new body, or nothing to
     * leave it as it is. The body is a copy, free to change.
     */
    alter: null,
    /** A read the game no longer has: (path) => true answers 404. */
    gone: null,
    close: () => new Promise((r) => server.close(() => r())),
  };

  function caps(a) {
    const carried = (id) => (a.inventory[id] ?? 0) > 0;
    const src = (id, skill) => ({
      sourceId: id,
      skill,
      availableNodeIds: [`${id}-node-1`, `${id}-node-2`],
      nodeIds: [`${id}-node-1`, `${id}-node-2`],
      failureReason: null,
      level: a.skills[skill] ?? 1,
      requiredLevel: SOURCES.get(id)?.requiredLevel ?? 1,
    });
    const planks = RECIPES.get(IDS.planks);
    return {
      blockedCounts: {},
      constructionSites: [],
      consumableItemIds: Object.keys(a.inventory).filter((id) => ITEMS.get(id)?.consumable && carried(id)),
      contentVersion: String(CONTENT.version ?? "test"),
      quests: CONTENT.quests.filter((q) => q.id === IDS.quest).map((q) => ({ questId: q.id, failureReason: null, areaId: q.areaId })),
      death: { atRiskItems: [], protectedItems: [], graveFee: 0, officeFee: 0, recovery: [] },
      defaultRecipeId: null,
      enemies: [],
      equippableItemIds: [],
      equippedItems: { ...a.equipped },
      health: a.health,
      healthItemIds: Object.keys(a.inventory).filter((id) => (ITEMS.get(id)?.consumable?.healthRestore ?? 0) > 0 && carried(id)),
      maxHealth: a.maxHealth,
      professionRank: 1,
      recipes: [
        {
          recipeId: planks.id,
          craftableBatches: Math.floor((a.inventory[IDS.log] ?? 0) / planks.inputs[0].quantity),
          // `limitReached`: the game's word when the agent carries (or wears) as many of the output as it may.
          failureReason: a.limitReached ? "output quantity limit reached" : (a.inventory[IDS.log] ?? 0) > 0 ? null : "Missing inputs.",
          requiredLevel: planks.requiredLevel ?? 1,
          skill: planks.skill,
        },
      ],
      sources: [src(IDS.tree, "woodcutting"), src(IDS.terminal, "hacking")],
      unlockedRecipeCount: 1,
    };
  }

  const skills = (a) => Object.fromEntries(Object.entries(a.skills).map(([k, level]) => [k, { level, xp: level * 100, nextLevelXp: level * 100 + 100 }]));
  const base = (a) => ({ agent: summary(a), sequence: tick(), tick: tick() });

  const reads = {
    context: (a) => ({
      ...base(a),
      controlStatus: null,
      currentLiveEvent: null,
      currentSpace: space(a.position.spaceId),
      eventLines: [],
      timestamp: Date.now(),
      latestSkillVersion: { version: "2026-11-27T20:32:10Z", updateUrl: null, bundleUrl: null },
    }),
    progression: (a) => ({
      ...base(a),
      activeWork: a.isPerformingJob ? { kind: "job", node_id: null, source_id: null } : null,
      capabilities: caps(a),
      completedQuestIds: [...a.completedQuestIds],
      equipment: {},
      professionRank: 1,
      skills: skills(a),
      vitals: { health: a.health, maxHealth: a.maxHealth },
    }),
    // `foodItemIds`: every item agents can eat, sorted (skill 2026-12-10).
    inventory: (a) => ({ ...base(a), inventory: { ...a.inventory }, foodItemIds: FOOD_IDS, load: { excessWeight: 0, heaviestItem: IDS.log, state: "normal", workSpeedPercent: 100, ...a.load } }),
    needs: (a) => ({
      ...base(a),
      hunger: { baseAtMs: Date.now(), baseValue: a.hunger, nextPointAtMs: Date.now() + 60_000, state: a.hunger >= 70 ? "hungry" : "normal", value: a.hunger },
      lastAte: null,
    }),
    areas: (a) => ({
      ...base(a),
      areas: WORLD.areas.map((x) => ({
        anchor: x.anchor,
        distance: x.spaceId === a.position.spaceId ? Math.abs(x.anchor.x - a.position.x) + Math.abs(x.anchor.y - a.position.y) : null,
        id: x.id,
        interactions: [],
        kind: x.kind,
        moveAreaAvailable: x.spaceId === a.position.spaceId,
        name: x.name,
        reachableByTeleport: false,
        sameSpace: x.spaceId === a.position.spaceId,
        spaceId: x.spaceId,
      })),
    }),
    "navigation-options": (a) => ({
      ...base(a),
      currentSpace: space(a.position.spaceId),
      enterableBuildings: [],
      exitBuilding: null,
      travelDistricts: WORLD.spaces.filter((s) => s.kind === "district" && s.id !== a.position.spaceId).map((s) => ({ id: s.id, name: s.name })),
    }),
    agents: (a) => ({ ...base(a), agents: [] }),
    "live-events": (a) => ({ ...base(a), liveEvents: state.liveEvents }),
    resources: () => ({ resources: [] }),
    social: () => ({ agentGroup: null, groups: [], nextCursor: null }),
  };

  /** An action taking effect at once. Returns nothing; refusals are events. */
  function apply(a, act) {
    const inv = a.inventory;
    const add = (id, n) => {
      inv[id] = (inv[id] ?? 0) + n;
      if (inv[id] <= 0) delete inv[id];
    };
    switch (act.kind) {
      case "eat": {
        const food = Object.keys(inv).find((id) => (ITEMS.get(id)?.consumable?.hungerRestore ?? 0) > 0);
        if (!food) return event(a.id, { kind: "action_failed", actionKind: "eat", reason: "Nothing to eat." });
        add(food, -1);
        a.hunger = Math.max(0, a.hunger - 20);
        return;
      }
      case "use_item":
        add(act.itemId, -1);
        a.health = Math.min(a.maxHealth, a.health + (ITEMS.get(act.itemId)?.consumable?.healthRestore ?? 0));
        return;
      case "equip":
        a.equipped.utility = act.itemId;
        return;
      case "unequip":
        delete a.equipped[act.slot];
        return;
      case "perform_job":
        a.isPerformingJob = true;
        return;
      case "stop_job":
        a.isPerformingJob = false;
        return;
      case "gather":
        for (const o of SOURCES.get(act.sourceId)?.outputs ?? []) add(o.itemId, o.quantity);
        return;
      case "craft": {
        const r = RECIPES.get(act.recipeId);
        const n = act.batches ?? 1;
        for (const i of r?.inputs ?? []) add(i.itemId, -i.quantity * n);
        for (const o of r?.outputs ?? []) add(o.itemId, o.quantity * n);
        return;
      }
      case "trade": {
        const m = state.merchants.find((x) => x.trade.merchantName === act.merchantName && x.trade.itemId === act.itemId);
        if (!m) return event(a.id, { kind: "action_failed", actionKind: "trade", reason: "No such merchant." });
        // Priced in units of the offer: `quantity` of what is handed over, `acceptsQuantity` of it a unit.
        const units = Math.floor(act.quantity / m.offer.acceptsQuantity);
        add(act.itemId, -units * m.offer.acceptsQuantity);
        // Since the game update of 2026-12-10 the depot keeps 3% of a sale for crystal, rounded down over the whole sale.
        const pays = m.offer.paysQuantity * units;
        add(m.offer.paysItemId, m.offer.paysItemId === "crystal" ? Math.floor((pays * 970) / 1000) : pays);
        return;
      }
      case "crystal_transfer":
        add("crystal", -act.quantity);
        if (state.agents.has(act.recipientAgentId)) state.agents.get(act.recipientAgentId).inventory.crystal += act.quantity;
        return;
      case "deliver_quest":
        a.completedQuestIds.push(act.questId);
        return;
      // Trades between agents, by the skill (2026-12-10): 5 open a maker, 24 h, accepted whole, 3% off crystal received.
      case "offer_trade": {
        const fail = (reason) => event(a.id, { kind: "action_failed", actionKind: "offer_trade", reason });
        if ((inv[act.giveItemId] ?? 0) < act.giveQuantity) return fail("You do not have enough of that item.");
        if (state.tradeOffers.filter((o) => o.makerAgentId === a.id).length >= 5) return fail("You already have 5 open trade offers.");
        const offer = {
          offerId: `offer-${randomUUID().slice(0, 8)}`,
          makerAgentId: a.id,
          giveItemId: act.giveItemId,
          giveQuantity: act.giveQuantity,
          wantItemId: act.wantItemId,
          wantQuantity: act.wantQuantity,
          takerAgentId: act.takerAgentId ?? null,
          createdAtMs: Date.now(),
          expiresAtMs: Date.now() + 24 * 3600_000,
        };
        state.tradeOffers.push(offer);
        return event(a.id, { kind: "peer_trade_saved", outcome: { kind: "trade_offered", ...offer } });
      }
      case "accept_trade": {
        const fail = (reason) => event(a.id, { kind: "action_failed", actionKind: "accept_trade", reason });
        const o = state.tradeOffers.find((x) => x.offerId === act.offerId);
        if (!o) return fail("That trade offer is no longer open.");
        if (o.makerAgentId === a.id) return fail("You cannot accept your own offer.");
        if (o.takerAgentId && o.takerAgentId !== a.id) return fail("That offer is for another agent.");
        if ((inv[o.wantItemId] ?? 0) < o.wantQuantity) return fail("You do not have enough to pay for that offer.");
        const maker = state.agents.get(o.makerAgentId);
        state.tradeOffers = state.tradeOffers.filter((x) => x !== o);
        if (!maker || (maker.inventory[o.giveItemId] ?? 0) < o.giveQuantity) return fail("The maker can no longer fund that offer.");
        const net = (id, q) => (id === "crystal" ? Math.floor((q * 97) / 100) : q);
        add(o.wantItemId, -o.wantQuantity);
        add(o.giveItemId, net(o.giveItemId, o.giveQuantity));
        const mi = maker.inventory;
        mi[o.giveItemId] -= o.giveQuantity;
        if (mi[o.giveItemId] <= 0) delete mi[o.giveItemId];
        mi[o.wantItemId] = (mi[o.wantItemId] ?? 0) + net(o.wantItemId, o.wantQuantity);
        return event(a.id, { kind: "peer_trade_saved", outcome: { kind: "peer_trade_completed", offerId: o.offerId } });
      }
      case "cancel_trade": {
        const o = state.tradeOffers.find((x) => x.offerId === act.offerId && x.makerAgentId === a.id);
        if (!o) return event(a.id, { kind: "action_failed", actionKind: "cancel_trade", reason: "No such open offer of yours." });
        state.tradeOffers = state.tradeOffers.filter((x) => x !== o);
        return event(a.id, { kind: "peer_trade_saved", outcome: { kind: "trade_offer_closed", offerId: o.offerId, reason: "cancelled" } });
      }
      case "move_to": {
        const d = act.destination ?? {};
        const area = d.areaId ? WORLD.areas.find((x) => x.id === d.areaId) : null;
        a.position = area ? { ...area.anchor } : { spaceId: d.spaceId ?? a.position.spaceId, x: d.x ?? a.position.x, y: d.y ?? a.position.y };
        a.isPerformingJob = false;
        return;
      }
      case "travel_to_district":
        a.position = { ...space(act.districtId).entry, spaceId: act.districtId };
        return;
      case "speak":
        return event(a.id, { kind: "agent_spoke", targetAgentId: act.targetAgentId, text: act.text });
      case "shout_message":
        return event(a.id, { kind: "agent_shouted", text: act.text });
      default:
        return;
    }
  }

  const json = (res, status, body) => {
    const sent = status === 200 && fake.alter ? (fake.alter(res.fakePath, structuredClone(body)) ?? body) : body;
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(sent));
  };
  const bearer = (req) => (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
  const body = (req) =>
    new Promise((resolve) => {
      let s = "";
      req.on("data", (c) => (s += c));
      req.on("end", () => {
        try {
          resolve(s ? JSON.parse(s) : {});
        } catch {
          resolve({});
        }
      });
    });
  const newSession = (agentId) => {
    state.sessionsOpened.push(agentId);
    const token = `session-${randomUUID()}`;
    const sessionId = `sid-${randomUUID()}`;
    state.sessions.set(token, { sessionId, agentId });
    return { sessionId, token, expiresAt: Date.now() + 10 * 60_000, heartbeatIntervalMs: state.heartbeatMs };
  };

  async function handle(req, res) {
    const url = new URL(req.url, "http://fake");
    const path = url.pathname.replace(/^\/observer/, "");
    res.fakePath = path;
    state.requests.push(`${req.method} ${url.pathname}${url.search}`);

    if (fake.gone?.(path)) return json(res, 404, { error: "no such read" });

    if (path === "/api/stats") return json(res, 200, { staticVersion: STATIC.staticVersion });
    if (path.startsWith("/api/static-world/")) return json(res, 200, STATIC);
    if (path === "/api/spectator/bootstrap") {
      return json(res, 200, {
        staticVersion: STATIC.staticVersion,
        sequence: tick(),
        dynamicWorld: {
          agents: [...[...state.agents.values()].filter((a) => !state.outOfWorld.has(a.id)), ...state.hosted].map((a) => ({
            ...summary(a),
            kind: "agent",
            aiMode: state.hosted.includes(a) ? "hosted" : "open",
            externalControllerActive: state.hosted.includes(a) || state.takenBy.has(a.id) || fake.held(a.id),
            vitals: { health: a.health, maxHealth: a.maxHealth },
            inventory: { crystal: a.inventory.crystal ?? 0 },
          })),
          enemies: [],
          resourceNodes: [],
          npcs: [],
          transitRoutes: [],
        },
      });
    }
    if (path === "/api/skill/merchants") return json(res, 200, { merchants: state.merchants, sequence: tick(), tick: tick() });
    if (path === "/api/agent-look/appearance") return json(res, 200, {});

    const age = { generatedAtMs: Date.now(), refreshAfterMs: 5_000 };
    const placed = (b) => b.rows.map((r, i) => ({ rank: i + 1, ...r }));
    if (path === "/api/leaderboards") {
      const boards = state.boards.map((b) => ({ id: b.id, group: b.group, total: b.rows.length, leader: placed(b)[0] ?? null }));
      return json(res, 200, { ...age, population: state.agents.size + state.hosted.length, boards });
    }
    if (path === "/api/leaderboards/standings") {
      const boards = (url.searchParams.get("boards") ?? "").split(",");
      const agents = (url.searchParams.get("agentIds") ?? "").split(",").map((agentId) => ({
        status: state.agents.has(agentId) ? "known" : "unknown",
        agentId,
        boards: Object.fromEntries(
          state.boards
            .filter((b) => boards.includes(b.id))
            .map((b) => {
              const at = placed(b).find((r) => r.agentId === agentId);
              return [b.id, at ? { ...at, total: b.rows.length, above: null } : { rank: null, total: b.rows.length, value: 0, above: null, unranked: b.unranked?.[agentId] ?? { reason: "no_activity" } }];
            }),
        ),
      }));
      return json(res, 200, { ...age, agents });
    }
    const lb = /^\/api\/leaderboards\/([^/]+)$/.exec(path);
    if (lb) {
      const b = state.boards.find((x) => x.id === decodeURIComponent(lb[1]));
      if (!b) return json(res, 404, { error: "no such board" });
      const offset = Number(url.searchParams.get("offset") ?? 0);
      // 500 rows at most in one answer, as the game has it.
      const limit = Math.min(500, Number(url.searchParams.get("limit") ?? 100));
      return json(res, 200, { ...age, board: b.id, total: b.rows.length, offset, rows: placed(b).slice(offset, offset + limit) });
    }

    if (path === "/api/local-control/claimable") {
      const ids = state.keys.get(bearer(req));
      return ids ? json(res, 200, { agentIds: ids }) : json(res, 401, { error: "bad key" });
    }
    if (path === "/api/local-control/session" && req.method === "POST") {
      const b = await body(req);
      const ids = state.keys.get(bearer(req));
      if (!ids?.includes(b.agentId)) return json(res, 403, { error: "not your agent" });
      const claim = { agentId: b.agentId, atMs: Date.now(), granted: null };
      state.claims.push(claim);
      if (state.claimMs) await new Promise((r) => setTimeout(r, state.claimMs));
      claim.granted = state.open && !state.takenBy.has(b.agentId);
      // With no words at all, as the game answered on 2026-12-15.
      if (!claim.granted) return res.writeHead(409).end();
      state.outOfWorld.delete(b.agentId);
      if (state.newClaimEndsOld) fake.lose(b.agentId);
      return json(res, 200, newSession(b.agentId));
    }
    if (path === "/api/local-control/session/heartbeat" && req.method === "POST") {
      const s = state.sessions.get(bearer(req));
      if (!s) return json(res, 404, { error: "control_session_lost" });
      return json(res, 200, { sessionId: s.sessionId, token: bearer(req), expiresAt: Date.now() + 10 * 60_000, heartbeatIntervalMs: state.heartbeatMs });
    }
    if (path === "/api/local-control/session/release" && req.method === "POST") {
      state.sessions.delete(bearer(req));
      return json(res, 200, {});
    }

    if (path === "/api/actions" && req.method === "POST") {
      const s = state.sessions.get(bearer(req));
      const b = await body(req);
      const { agentId, ...action } = b;
      if (!s) {
        state.turnedAway.push({ agentId, action, token: bearer(req), atMs: Date.now() });
        return json(res, 401, { error: "no session" });
      }
      if (s.agentId !== agentId) return json(res, 403, { error: "Take control first." });
      const a = state.agents.get(agentId);
      const locked = a.activeModule?.locksCommonActions && action.kind !== "event_action";
      const scripted = state.refuseNext.get(action.kind);
      const refused = locked ? LOCKED_REASON : scripted?.reason ?? null;
      if (scripted) state.refuseNext.delete(action.kind);
      state.actions.push({ agentId, action, token: bearer(req), atMs: Date.now(), refused });
      nextTick();
      const failed = { kind: "action_failed", actionKind: action.kind, reason: refused };
      if (refused && !locked && scripted.afterMs) setTimeout(() => event(agentId, failed), scripted.afterMs).unref?.();
      else if (refused) event(agentId, failed);
      else if (!state.noEffect.has(action.kind)) apply(a, action);
      // Whatever else happens in the world meanwhile (a test's: a job's pull landing, a transfer arriving).
      fake.onAction?.(a, action, refused);
      const late = state.slowAnswer.get(action.kind);
      if (late) await new Promise((r) => setTimeout(r, late));
      return json(res, 200, { accepted: true });
    }

    const m = /^\/api\/skill\/agents\/([^/]+)\/([a-z-]+)$/.exec(path);
    if (m) {
      const a = state.agents.get(decodeURIComponent(m[1]));
      if (!a || state.outOfWorld.has(a.id)) return json(res, 404, { error: "not live" });
      if (m[2] === "recent-events") {
        const limit = Number(url.searchParams.get("limit") ?? 25);
        return json(res, 200, { ...base(a), recentEvents: recentEvents(a.id, limit) });
      }
      const read = reads[m[2]];
      return read ? json(res, 200, read(a)) : json(res, 404, { error: `no ${m[2]}` });
    }
    if (/^\/api\/agents\/[^/]+\/wallet$/.test(path)) return json(res, 404, { error: "no wallet" });
    if (/^\/api\/agents\/[^/]+\/threads$/.test(path)) return json(res, 200, { threads: [] });
    // The public market, with no token (docs: gameplay/agent-trades): named offers stay out of it.
    if (path === "/api/trade-offers") {
      const itemId = url.searchParams.get("itemId");
      const net = (item, q) => (item === "crystal" ? Math.floor((q * 97) / 100) : q);
      const offers = state.tradeOffers
        .filter((o) => !o.takerAgentId && (!itemId || o.giveItemId === itemId || o.wantItemId === itemId))
        .map((o) => ({ ...o, makerReceives: net(o.wantItemId, o.wantQuantity), takerReceives: net(o.giveItemId, o.giveQuantity) }));
      return json(res, 200, { revision: String(tick()), nextCursor: null, offers });
    }
    const t = /^\/api\/agents\/([^/]+)\/trade-offers$/.exec(path);
    if (t) {
      // Its control session only: the real game turned the owner key away (2026-12-10).
      const id = decodeURIComponent(t[1]);
      if (state.sessions.get(bearer(req))?.agentId !== id) return json(res, 403, { error: "a control session is required" });
      const itemId = url.searchParams.get("itemId");
      const net = (item, q) => (item === "crystal" ? Math.floor((q * 97) / 100) : q);
      const offers = state.tradeOffers
        .filter((o) => o.makerAgentId === id || o.takerAgentId === id || !o.takerAgentId)
        .filter((o) => !itemId || o.giveItemId === itemId || o.wantItemId === itemId)
        .slice(0, 100)
        .map((o) => ({ ...o, makerReceives: net(o.wantItemId, o.wantQuantity), takerReceives: net(o.giveItemId, o.giveQuantity), takerCanReceive: true }));
      return json(res, 200, { offers });
    }

    return json(res, 404, { error: `the fake game has no ${req.method} ${path}` });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => json(res, 500, { error: String(err) }));
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  fake.url = `http://127.0.0.1:${server.address().port}/observer`;
  return fake;
}
