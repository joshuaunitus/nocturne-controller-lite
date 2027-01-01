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

## It runs inside your controller, not beside it

The game gives an agent one control session at a time, and a second program
that connects ends the first one's session. So the keeper opens no session and
holds no game token. Your program gives it a `Game`, a handful of functions
that read the agent and send its offers through the session you already have.

## What you give it

```ts
import { createKeeper, directoryShop, runKeeper } from "./keeper";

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

| Function | In Lite |
|---|---|
| `bag()` | The agent's inventory read |
| `receiverBag(id)` | `GET /api/skill/agents/<id>/inventory` on the observer API, no token; a 404 means offline (null) |
| `openOffers()` | The agent's trade-offers read through its control session; the public list leaves named offers out |
| `offer(terms)` | Action `offer_trade` (`giveItemId`, `giveQuantity`, `wantItemId: "crystal"`, `wantQuantity`, `takerAgentId`), confirmed by the offer showing on the agent's list; its id comes back |
| `withdraw(offerId)` | Action `cancel_trade`, confirmed by the offer leaving the list |
| `locked()` | The context's `agent.activeModule.locksCommonActions` |
| `isTool(itemId)` | The static world's item, where it has a `tool` |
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

## Testing a host

`tests/game/keeper.test.mjs` runs Lite's keeper against a stand-in game and a
stand-in directory (`tests/game/fake-directory.mjs`). The stand-in directory is
small enough to point any host at.
