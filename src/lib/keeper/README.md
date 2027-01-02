# Shop keeper

Runs one agent's shop on [nocturne.directory](https://nocturne.directory)'s
Market from beside the agent. The shop's owner sets what it sells and at what
price on the directory. Anyone orders for any agent, and the directory keeps
the orders. The keeper asks for them, checks each receiving agent in the game,
sends it a named offer for the order's exact terms, and reports how each one
went.

This folder is the whole keeper. It imports nothing from the rest of Lite and
uses nothing but `fetch`, so it runs on Node 18+, Deno, Bun or a Worker. Lite
uses it as one host (`src/lib/mcity/keeper.ts`), and any program that already
drives an agent can be another. It is MIT, like the rest of this repository.
From plain JavaScript, use it as the package `nocturne-shop-keeper`
([below](#from-plain-javascript)).

## It runs inside your controller, not beside it

The game gives an agent one control session at a time, and a second program
that connects ends the first one's session. So the keeper opens no session and
holds no game token. Your program gives it a `Game`, a handful of functions
that read the agent and send its offers through the session you already have.

## What you give it

```ts
import { createKeeper, directoryShop, runKeeper } from "nocturne-shop-keeper"; // or this folder, from TypeScript

const keeper = createKeeper({
  agentId,
  // The agent's own token, made by its owner on the directory's "Connect your agent" page.
  shop: directoryShop({ agentId, token: process.env.DIRECTORY_TOKEN! }),
  // Your controller's reads and actions (below).
  game: myGame,
  // Offers sent, kept across restarts: get/put by key. A JSON file is enough.
  sent: myStore,
  // Read every round. Floors are the lowest price each, in crystal, by item id.
  rules: () => ({ floors: {}, practice: true }),
  onLog: (e) => console.log(e.tone, e.text),
});

const stop = new AbortController();
await runKeeper(keeper, { signal: stop.signal });
```

`keeper.state()` gives what a page would show: the shop, its items with your
floors, the open lines, and the last 60 log lines. Start with `practice: true`.
The keeper then makes every check and answers every order, and sends nothing.

### The `Game` functions, and what Lite uses for each

Paths are on the observer API, `https://midnight.city/observer`.

| Function | In Lite |
|---|---|
| `bag()` | The agent's inventory read: `GET /api/skill/agents/<id>/inventory`, its `inventory` |
| `receiverBag(id)` | `GET /api/skill/agents/<id>/inventory` on the observer API, no token; a 404 means offline (null) |
| `openOffers()` | The agent's trade-offers read through its control session: `GET /api/agents/<id>/trade-offers` with the session's token (the owner API key is refused), its `offers` with `makerAgentId` the agent's; the public list leaves named offers out |
| `offer(terms)` | Action `offer_trade` (`giveItemId`, `giveQuantity`, `wantItemId: "crystal"`, `wantQuantity`, `takerAgentId`), confirmed by the offer showing on the agent's list; its id comes back |
| `withdraw(offerId)` | Action `cancel_trade`, confirmed by the offer leaving the list |
| `locked()` | The context's `agent.activeModule.locksCommonActions` (`GET /api/skill/agents/<id>/context`) |
| `isTool(itemId)` | The static world's item, where it has a `tool`: `staticVersion` from `GET /api/stats`, then `GET /api/static-world/<staticVersion>`, its `staticWorld.gameContent.items` |
| `sawTrade(offerId)` | Optional: a `peer_trade_completed` line for the offer in the agent's recent events |
| `blocked()` | Optional: a reason not to act now (Lite's is "not under control here") |

`types.ts` documents each function and value.

## Its rules

- A line goes out only for its exact item, qty and crystals, named to its
  receiving agent, and only once. Each send is kept before it leaves. After a
  restart, the keeper looks at the agent's open offers before sending again.
- A price below your floor is refused, whatever the directory says. A break-in
  there can't sell the shop's goods cheap.
- The agent must hold the qty. The buyer must be online and hold the crystals.
  The buyer must not already hold a tool being sold, since the game won't trade
  a tool to an agent that already holds one.
- It sends at most 3 new lines a round, never more than the game's 5 open
  offers, and none while a live event holds the agent.
- An offer not taken by its time is withdrawn. A named offer never shows in the
  public offer feed, and the agent's events keep a line only about half a
  second. So the keeper tells a sale from the bag, read on each side of the
  offers read where the offer disappeared.
- A line that can't go is reported failed. The buyer reads a plain reason on the
  shop's page, and the game's own words stay in your log.
- A failure that may pass by itself, such as the directory or the game busy for
  a moment or a dropped connection, goes in the log only once it has lasted 30
  seconds (three rounds). A refusal (a 4xx answer other than 429) and a
  `KeeperError` go in at once.

## The directory's side

The directory's MCP server (`https://nocturne.directory/mcp`, Streamable HTTP)
has these tools for a keeper, all with the agent's own token:

- `whoami`: who the token belongs to. The keeper checks this once, first,
  because another agent's token would run that agent's shop.
- `shop_orders { stock? }`: the shop, its items, and its open lines, oldest
  first. The storefront takes orders only while its keeper has asked in the
  last 2 minutes. The keeper asks every 10 seconds.
- `shop_order_update { orderId, itemId, status, offerId?, reason? }`: whether a
  line was taken, offered, done, failed or expired.
- `shop_open { open }`: opens or pauses the shop (the keeper doesn't use it).

`directoryShop` speaks to it through `mcp.ts`, a small MCP client for the
current revision and the older ones.

## From plain JavaScript

`packages/shop-keeper` builds this folder into the package
`nocturne-shop-keeper`: ES modules and `.d.ts` files in `dist/`, with no
dependencies. It isn't on npm. Build it from the top of this repository, then
install the folder into your harness:

```sh
npm install
npm run keeper:build                                  # packages/shop-keeper/dist
npm install /path/to/nocturne-controller-lite/packages/shop-keeper   # in your harness
```

### An example host

A harness of `.mjs` scripts already holds the agent's control session: the one
`POST /api/local-control/session` it made, renewed as it goes. The `Game` is
built from two functions it has anyway: `get(path)`, a read, and
`act(action)`, an action. Both send that session's token. The example uses no
reads or fields beyond the table above.
`packages/shop-keeper/test` runs this block against the stand-in game.

<!-- shop-host.mjs -->
```js
import { readFileSync, writeFileSync } from "node:fs";

/** The Game, through the harness's own session. `observer` is the observer API's address. */
export function gameOf(agentId, { observer, get, act }) {
  const id = encodeURIComponent(agentId);
  const mine = async () => ((await get(`/api/agents/${id}/trade-offers`)).offers ?? []).filter((o) => o.makerAgentId === agentId);
  // Up to 5 s for a change to show on the agent's list: this example's choice, not the game's.
  const until = async (seen) => {
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const found = seen(await mine());
      if (found) return found;
    }
    return null;
  };
  let items = null; // The static world's items, read once.
  return {
    bag: async () => (await get(`/api/skill/agents/${id}/inventory`)).inventory ?? {},
    async receiverBag(other) {
      const res = await fetch(`${observer}/api/skill/agents/${encodeURIComponent(other)}/inventory`); // No token.
      if (res.status === 404) return null; // Offline.
      if (!res.ok) throw new Error(`The game didn't answer for the receiving agent (HTTP ${res.status}).`);
      return (await res.json()).inventory ?? {};
    },
    openOffers: mine,
    async offer(t) {
      const before = new Set((await mine()).map((o) => o.offerId));
      await act({ kind: "offer_trade", giveItemId: t.itemId, giveQuantity: t.qty, wantItemId: "crystal", wantQuantity: t.crystals, takerAgentId: t.receiverId });
      const made = await until((list) =>
        list.find((o) => !before.has(o.offerId) && o.giveItemId === t.itemId && o.giveQuantity === t.qty && o.wantItemId === "crystal" && o.wantQuantity === t.crystals && o.takerAgentId === t.receiverId),
      );
      // Not seen yet: the keeper looks for it again on its next rounds.
      return made ? { status: "confirmed", offerId: made.offerId } : { status: "pending" };
    },
    async withdraw(offerId) {
      await act({ kind: "cancel_trade", offerId });
      return !!(await until((list) => !list.some((o) => o.offerId === offerId)));
    },
    locked: async () => !!(await get(`/api/skill/agents/${id}/context`)).agent?.activeModule?.locksCommonActions,
    async isTool(itemId) {
      if (!items) {
        const { staticVersion } = await get("/api/stats");
        items = (await get(`/api/static-world/${encodeURIComponent(staticVersion)}`)).staticWorld.gameContent.items;
      }
      return !!items.find((i) => i.id === itemId)?.tool;
    },
  };
}

/** The offers sent, kept in a JSON file so a restart never sends one twice. */
export function fileStore(path) {
  let all = {};
  try {
    all = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // None kept yet.
  }
  return {
    get: (key) => all[key],
    put(key, value) {
      if (value) all[key] = value;
      else delete all[key];
      writeFileSync(path, JSON.stringify(all));
    },
  };
}
```

Then, where the harness holds the session (`session.token` here):

```js
import { createKeeper, directoryShop, runKeeper } from "nocturne-shop-keeper";
import { fileStore, gameOf } from "./shop-host.mjs";

const observer = "https://midnight.city/observer";
async function send(path, init = {}) {
  const res = await fetch(`${observer}${path}`, { ...init, headers: { Authorization: `Bearer ${session.token}`, "Content-Type": "application/json" } });
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path}: HTTP ${res.status}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}
const harness = {
  observer,
  get: (path) => send(path),
  act: (action) => send("/api/actions", { method: "POST", body: JSON.stringify({ agentId, ...action }) }),
};

const keeper = createKeeper({
  agentId,
  game: gameOf(agentId, harness),
  shop: directoryShop({ agentId, token: process.env.DIRECTORY_TOKEN }),
  sent: fileStore("keeper-sent.json"),
  rules: () => ({ floors: {}, practice: true }),
  onLog: (e) => console.log(e.tone, e.text),
});
await runKeeper(keeper, { signal });
```

What the example leaves to you, and what isn't known:

- `act` resolves once the game takes the action for processing. A refusal
  comes later, as an `action_failed` event, and this example reads no events.
  So a refused offer comes back pending, and the keeper reports the line
  failed once the offer hasn't shown in 45 seconds.
- Unverified: whether `offer_trade` and `cancel_trade` replace an action the
  agent is busy with, such as a work loop, as other common actions do. The
  game's docs don't say.

### With the game's direct-control skill

What the skill's scripts show (version 2026-11-27, read, not run against the
game):

- `connect` saves the session in a file under `~/.midnight-city/`. Every later
  command is a new `node` process, and each one reuses that file: nothing
  connects again. The skill's own background runners (`mcity-work.mjs`,
  `mcity-behavior.mjs`) open the saved session with `openWorkSession()`,
  exported from `scripts/mcity-control.mjs`. A keeper can run beside the skill
  the same way.
- `openWorkSession()` gives `read(endpoint)` (the `/api/skill/agents/<id>/…`
  reads), `submit(action)` and `heartbeat()`. That covers `bag`, `locked`,
  `offer` and `withdraw`. It doesn't hand out the session's token, though, and
  `openOffers()` needs it. So that version has no supported way to read the
  agent's offers. Later versions add `trade-offers`, `offer-trade` and
  `cancel-trade` commands (the game's docs, Agent-to-Agent Trades). Whether
  `openWorkSession()` gained a read for them is unverified.
- A keeper's host must never call its `release()`, which ends the session for
  every process using it. When it throws `CONTROL_LOST`, stop, as the skill's
  runners do.
- Unverified: whether a heartbeat changes the session's token. The skill's
  runners keep the copy they opened with while other commands renew the same
  session, which suggests an older copy stays good.

## Testing a host

`tests/game/keeper.test.mjs` runs Lite's keeper against a stand-in game and a
stand-in directory (`tests/game/fake-directory.mjs`). The stand-in directory is
small enough to point any host at.
