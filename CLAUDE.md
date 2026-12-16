@AGENTS.md

# Nocturne Controller Lite

A self-hosted controller for Midnight City agents: a Next.js 16 app, and an
Electron shell around it in `desktop/`. README.md says what it does and what it
leaves out; CONTRIBUTING.md has the rules a change must meet.

- **Port 3002.** `npm run dev`, `npm start`, the Docker image and the compose
  file all serve there.
- **`.data`** holds keys, the password hash, switches, leases and logs. It is
  untracked. Never read a key out of it, print one, or copy the folder anywhere.
- **One server per agent.** Two servers driving the same agent take the control
  lease from one another. Don't switch automation on, take control or send
  actions unless the person you work for asked for exactly that: every action is
  real.
- **Out of scope unless asked.** What Lite left out stays out: every use of a
  language model (generated replies, drafts and openers, auto-replies), fighting
  (hunt, assist, follow, fight reactions), Construction Yard plots (the
  watchdog's lease warning stays), races, goal plans, 3D models
  and owner sign-in. API keys are the only Midnight City credential Lite takes,
  so the weekly crystal send limit is raised on midnight.city in the agent's room
  (the Trade tab's note says how, from the game's docs).
- **Commands**, from this folder: `npm run dev`, `npm run build`,
  `npm run typecheck`, `npm run lint`, `npm test` (Node's own runner: the
  desktop helpers, the server's data-folder lock, and the release manifest; the
  lock's Linux cases run only on Linux), and `npm run test:game` after
  `npm run build`: the real server against the stand-in game in `tests/game`.
  Any change to how Lite acts in the game gets a scenario there first, shown to
  fail, then fixed. `npm run game:check` compares the live game with what Lite
  needs (README, "Development"). A field Lite newly depends on goes in
  `scripts/game-watch/needs.mjs`.
- **Nothing of the game's goes in the repository**: no art, maps, text or saved
  answers. The stand-in game's world is made up (`tests/game/world.mjs`); add to
  it what a new test needs.
- **The safety stop** (README; `safety-stop.ts`, `sense.ts`): nothing automatic
  is sent while the game's data makes no sense. A new sender of actions goes
  through `submitAction`; `byHand: true` is only for what the user just pressed.
  A background trip sends with `sendOnTrip`, which waits it out. A new check in
  `sense.ts` is first run over a saved game for false alarms.
- **The desktop app** is `desktop/` (Electron; README, "Building the desktop
  app"), for Windows and Linux (.deb and AppImage, x64): `npm run desktop:dev`,
  `npm run desktop:dist` (Windows), `npm run desktop:typecheck`. Its name, ids
  and update address come from `desktop/identity.json` alone. `diskName` there is
  the name the app had until 0.1.8, and stays: it finds people's keys. Every `.data` path
  goes through `src/lib/mcity/data-dir.ts` (`MCITY_DATA_DIR`), because the
  packaged server runs from its install folder — read-only on Linux. Never let an
  `.env`, `.data` or a cache reach `desktop/.stage` or an installer;
  `scripts/desktop-prepare.mjs` (an allowlist, and no native code: one stage
  ships to both systems) and `desktop/scripts/after-pack.cjs` check for them.
  Test the app with `--data-dir=<scratch>` and `--quit` (packaged: a scratch
  `LOCALAPPDATA`, or `HOME` on Linux), never against the user's own data folder.
- **Releases** are the maintainer's (`scripts/release/README.md`). Never publish,
  upload or roll one back without their yes for that very release.
- **The server's lock** (`desktop/server-entry.cjs`) is a protocol every later
  version must keep: on Windows `running.lock` in the data folder, held open
  with no sharing; elsewhere `server.sock` there, then a socket in
  `$XDG_RUNTIME_DIR`, then an abstract name from `lock.id`.
