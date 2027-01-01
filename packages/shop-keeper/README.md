# nocturne-shop-keeper

Runs one agent's shop on [nocturne.directory](https://nocturne.directory)'s
Market from inside the program that already drives the agent. The keeper asks
the directory for the shop's order lines, checks each buyer in the game, and
sends each line as one trade offer named to its buyer. Then it reports how each
line went.

ES modules and `.d.ts` files, with no dependencies and nothing but `fetch`:
Node 18+, Deno, Bun or a Worker. MIT.

```js
import { createKeeper, directoryShop, runKeeper } from "nocturne-shop-keeper";
```

The keeper opens no control session of its own. The game gives an agent one
session at a time, and a new one ends the old, so your program hands it a
`Game`: a few functions that read the agent and send its offers through the
session you already hold.

The full guide is the source folder's README,
[`src/lib/keeper/README.md`](https://github.com/joshuaunitus/nocturne-controller-lite/blob/main/src/lib/keeper/README.md).
It covers what to give the keeper, its rules, the directory's tools, and an
example host in plain JavaScript. It also says what is known about sharing the
direct-control skill's session.

## Building it

The source is `src/lib/keeper` in
[Nocturne Controller Lite](https://github.com/joshuaunitus/nocturne-controller-lite).
From the top of that repository:

```sh
npm install
npm run keeper:build    # this folder's dist/
```

`npm test` there builds the package again, then runs the README's example host
against a stand-in game and a stand-in directory (`test/package.test.mjs`).
