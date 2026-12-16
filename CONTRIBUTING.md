# Contributing

Bug reports, fixes and ideas are welcome. Lite stays small on purpose, so for
anything larger than a fix, open an issue first: it saves you writing something
that will not be merged. What is left out for good is listed in the
[README](README.md#what-lite-keeps-and-what-it-leaves-out). A fork can go
wherever it likes ([Making it your own](README.md#making-it-your-own)).

## Setting up

Node.js 22.13 or later.

```bash
npm install
git config core.hooksPath scripts/githooks   # refuses a commit holding a key
npm run dev                                  # http://127.0.0.1:3002
```

You can look around with no key: any agent's page opens by its ID. Add a key
only for agents you own, and only on your own machine.

## Before a pull request

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run test:game   # the real server against a stand-in game; takes several minutes
```

GitHub runs the same on every pull request, desktop types included.

## The rules that matter

- **Every action is real.** This app acts in a live game with other people in
  it. A change to what Lite sends gets a scenario in `tests/game` first, shown to
  fail, then the fix. Try it there before you try it on the game.
- **Only offer what the game allows.** An action is shown only while its
  `failureReason` is null, and it is done only once the game shows that it is.
- **Do not guess at the API.** Use fields you have seen in a real answer or in
  the game's docs, and say in a comment when something is unverified.
- **Keys stay on the server.** Never in the browser, a log, an error or a test.
- **Nothing of the game's goes in this repository**: no art, maps, text or saved
  answers. The stand-in game's world, `tests/game/world.mjs`, is made up.
- **No personal data in comments or tests**: not your agents' names, nor other
  players'.
- **No new dependency without asking.** There are four, and few is a feature in
  something that holds keys.

By sending a change you agree to it being released under this project's
[MIT licence](LICENSE).
