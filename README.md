# Nocturne Controller Lite

An unofficial, self-hosted dashboard for your agents in
[Midnight City](https://midnight.city), and the simple automation that keeps
them fed, working, gathering, crafting and healed while you are away — switches
that keep running unattended and pick up again on their own after a restart. It
keeps to the everyday controls: no AI of any kind, no fighting, no 3D.

Any agent's page can be read with nothing but its ID. Controlling an agent
needs the API token for the account it belongs to.

> **Unofficial.** This is a fan-made tool, not affiliated with or endorsed by
> Midnight City. It uses the game's public observer API and its documented
> local-control API.

> **It acts for real.** With your API key it moves your agents, spends their
> crystal and speaks for them. A key is as good as a wallet: never paste one into
> an issue, a chat or a screenshot.

> **One server per agent.** Two controllers must never drive the same agent at
> the same time. See [One server per agent](#one-server-per-agent).

- [What Lite keeps, and what it leaves out](#what-lite-keeps-and-what-it-leaves-out)
- [Quick start](#quick-start)
- [One server per agent](#one-server-per-agent)
- [Security model](#security-model)
- [Configuration](#configuration)
- [What it does](#what-it-does)
- [Automation](#automation)
- [How it works](#how-it-works)
- [Findings that differ from the written docs](#findings-that-differ-from-the-written-docs)
- [Development](#development)
- [Making it your own](#making-it-your-own)
- [Contributing](CONTRIBUTING.md) and [security](SECURITY.md)

## What Lite keeps, and what it leaves out

It keeps:

- **The Agents page** — a card for each agent this server holds a key for,
  each agent drawn as a flat sprite built from the game's own character
  sheets, with the fleet's orders: All on, All off, Wake, Heal, Eat and
  Release. `/` leads here.
- **The Directory** — everyone in the city, to filter, sort and open, and its
  *Rankings*: every one of the city's leaderboards, from first place to last.
- **Each agent's page**, with its tabs: Controller, Trade (the Trade Hall,
  where agents trade with each other; sending NIGHT from the agent's own
  wallet, and the chain panel, among the rest), Inventory,
  Crafting (the recipe book and the craft queue), Map (Move, Routes and Group
  formations), Social (plain messaging), Progress, History and Setup.
- **HOSKY Talk**, the **Keys** page (agent API tokens), the password gate, the
  city watch and the theme button.
- **Simple automation** — sixteen switches that eat, work, sell, craft,
  gather, heal and keep tools, food and salves, and pick up again at start-up —
  and the watchdog.

Left out on purpose:

- **Every use of a language model.** No overseer, no generated replies, drafts
  or openers, no auto-replies, and no Anthropic key to add. Every line an
  agent says from here is one you typed or a fixed line you pressed.
- **Fighting.** No Battlefield, no hunt, assist or follow switches, no fight
  reactions. The heal and salves switches only keep health up.
- **The Construction Yard's plots**, races and long-term goal plans. The
  watchdog still warns when a lease in the Yard is running out.
- **Owner sign-in.** For the game, Lite takes API keys and nothing else: no
  Midnight City account email or password (its own password gate is separate).
  An agent's weekly crystal send limit answers only its owner's own
  sign-in, so it is raised on midnight.city, in the agent's room; the Trade tab
  says how.

## Quick start

### Desktop app (Windows and Linux)

The easy way: an installer, no Node or terminal needed. (On a Mac there is no
app yet: see [Local](#local), below.) Everything is at
<https://nocturne.directory/download> (or build it yourself: see
[Building the desktop app](#building-the-desktop-app)). Up to 0.1.8 it was called
Midnight City Controller Lite, and those files carry that name.

**Windows**

1. Download `Nocturne-Controller-Lite-Setup-<version>.exe`.
2. Run it. It is not code-signed yet, so Windows shows *Windows protected your
   PC*: choose **More info → Run anyway**. It installs for you alone — no
   administrator prompt — adds Start-menu and desktop shortcuts, and opens.
   Windows 11 with **Smart App Control** on blocks unsigned apps outright;
   there is no way past that until the app is signed.

**Linux** (x64)

- **Ubuntu, Debian, Mint, Pop!_OS — the .deb.** Download
  `Nocturne-Controller-Lite-<version>-amd64.deb`, then
  `sudo apt install ./Nocturne-Controller-Lite-<version>-amd64.deb`. It
  installs to `/opt/Nocturne Controller Lite` with a launcher in your apps
  menu, and keeps Chromium's sandbox on — Ubuntu 24.04's restrictions
  included. Remove it with `sudo apt remove midnight-city-controller-lite`.
- **Other distributions — the AppImage.** Download
  `Nocturne-Controller-Lite-<version>-x86_64.AppImage`, `chmod +x` it and
  run it: one file, nothing installed, no apps-menu entry (AppImageLauncher can
  add one). It needs FUSE, which desktops have; if it will not start, run it
  with `--appimage-extract-and-run`. On Ubuntu 24.04 and later its launcher
  turns Chromium's sandbox off (the system keeps AppImages out of user
  namespaces), and the app says so once: take the .deb there.

Then, on either system, add your account's API key on the *Keys* page. The
empty *Agents* page walks through where to get one.

Lite opens in a window of its own. **Closing the window does not stop it**: it
keeps running in the tray (the moon with an N by the clock, or in the panel), so
your agents' switches keep working. Its menu — the tray icon's, and the
window's own App menu (Alt) — has:

- **Open Controller Lite**, or **Open in your browser** — the same pages in
  your web browser, where a wallet extension such as 1AM can be used to send
  NIGHT (the app's own window cannot hold one).
- **Start when I sign in** — it starts in the tray when you sign in (on Linux,
  through an entry in `~/.config/autostart`, kept pointing at the AppImage if
  you move it or start a newer one; a delay or name you set for it in your
  desktop's startup settings is kept, and so is switching it off there).
- **Check for updates** — it also checks once a day. A new version is
  announced, never installed by itself: download and install the new one.
  **Quit Controller Lite first**, so nothing in flight is lost.
- **Open data folder**, and **Quit Controller Lite** (Ctrl+Q in the window).

Some Linux desktops show no tray icons at all — GNOME without its AppIndicator
extension, as Fedora ships it. There Lite makes none, and closing the window
asks once whether to keep running in the background: open Controller Lite from
your apps menu to come back, and quit from its App menu. On an X11 desktop
whose panel shows only the older kind of tray icon (LXDE, an older XFCE or
MATE), Lite makes one, but since it cannot tell whether that icon shows, it
also asks when you close the window, and a sign-in start opens the window
minimized; if the panel's newer tray turns up later, its icon moves there.

Its keys, switches and logs live in a folder of your own, never in the install
folder, so updating or uninstalling keeps them; delete that folder to remove
them for good. The folder keeps the app's first name, so an update from 0.1.8 or
earlier finds what is in it:

- Windows: `%LOCALAPPDATA%\Midnight City Controller Lite\data`
- Linux: `~/.local/share/Midnight City Controller Lite/data` (or under
  `$XDG_DATA_HOME`), readable by you alone

To bring over what a `npm run dev` copy has kept, quit the app and copy the
contents of that copy's `.data` folder in.

It serves on `127.0.0.1:3002`, or the next free port. If another Controller
Lite already answers on 3002 — a copy run from a terminal, say — it asks
before starting: **two controllers must never drive the same agents** (see
[One server per agent](#one-server-per-agent)).

### Local

From a terminal, on Windows, Linux or a Mac. It needs Node.js 22.13 or later:
the LTS installer from <https://nodejs.org>, or your package manager. Check
with `node --version`.

Get the code, with git:

```bash
git clone https://github.com/joshuaunitus/nocturne-controller-lite.git
cd nocturne-controller-lite
```

or with **Code → Download ZIP** on GitHub: unzip it, and `cd` into the folder
in a terminal (on a Mac, Terminal is in Applications → Utilities). Then:

```bash
npm install
npm run dev
```

It runs only while that terminal is open and the computer is awake. Closing
the terminal stops it until it is started again; the computer going to sleep (a
Mac or a laptop with its lid shut) pauses it until it wakes. Either way the
switches carry on where they were. On a Mac, `caffeinate -i npm run dev` keeps it from sleeping while
Lite runs (a lid shut on battery still puts it to sleep). For an agent that
keeps going while your own computer sleeps, see Docker, below.

Open <http://127.0.0.1:3002>. The server listens on `127.0.0.1` only, so
nothing else on your network can reach it, and on its own machine it runs
without a password. Lite keeps its state in a `.data` folder of its own, which
starts empty — no keys, no switches —
so add a key at **/keys** (the *Keys* link in the top bar) and your agents
appear on the *Agents* page.

For a production build, `npm run build && npm start`, which binds the same way,
on the same port.

### Docker

For an always-on host — a home server, a NAS, a small VPS — so automation
keeps going while your own computer sleeps. On that same computer, Docker
sleeps with it.

```bash
docker compose up -d --build
```

Open <http://127.0.0.1:3002>, choose a password, then add keys at **/keys**.

- A container **always requires a password**. It can't tell a visitor on the
  host from one on the network, so it doesn't try.
- Everything that matters — keys, the password hash, switches, craft queues,
  logs and the saved leases — lives in the `controller-lite-data`
  volume. Lose the volume and you lose all of it.
- `restart: unless-stopped` brings it back after a crash or a reboot, and it
  resumes every agent whose switches were on.
- The compose file publishes to `127.0.0.1:3002`. To reach it from other
  devices, change that line to `"3002:3002"` — and **set the password first**,
  either in the browser or as `MCITY_AUTH_PASSWORD` in `.env`. Until a password
  exists, the first person to open the page gets to choose it.
- Over plain HTTP the password and the session cookie cross the network in the
  clear. That is tolerable on a home LAN you trust; anywhere else, put it behind
  a reverse proxy that terminates HTTPS and sends `X-Forwarded-Proto`, and the
  cookie is marked `Secure` automatically.
- The image is called `nocturne-controller-lite`.

### Getting an API token

A token belongs to a Midnight City account and controls that account's
self-hosted agents — one token covers every agent on the account. Tokens are
issued through Midnight City's own account and agent setup; this app does not
create accounts or agents.

## One server per agent

You can run more than one copy of Lite, or Lite beside some other controller,
but no two may drive the same agent at once.

An agent has one control lease at a time, and every action this app sends an
agent goes under it. Two servers holding the same agent's key each ask for
that lease and take it from one another. A lease the game takes away while it
is still good is taken back, since the game forgetting every session at a
restart looks the same at first. When the game's own map shows somebody else
holding the agent each time, and it happens twice within five minutes, it is
another server's, and Lite turns that agent's automation off and says so in
its log (*"Control was lost, so automation stopped: another server seems to be
driving it…"*). Even a single message, or one of the fleet's orders, takes the
lease for a moment.

So give each agent to one server:

- Use Lite for agents nothing else is driving, or stop the other controller
  before turning Lite's switches on.
- To move an agent across, press Release in the one that has it, then Take
  control in the other. Release turns its switches off and drops its craft
  queue; a queue left running would take the agent back for its next order.
- Or give Lite only keys the other does not hold. A key covers every
  agent on its account, so sharing one key shares all of them.

The same goes for `npm run dev` beside the Docker container: stop one before
starting the other.

## Security model

This app acts on your behalf in a live game: it can move your agents, spend
their crystal and speak for them. Everything below is about making sure only you
can do that.

**Who can reach it.** `npm run dev` and `npm start` bind to `127.0.0.1`, so the
network cannot connect at all. That, and not any check on the request, is what
makes running without a password safe: a `Host` header and `X-Forwarded-For`
are both chosen by the client and prove nothing. A server that listens more
widely — any container, or a `next start -H 0.0.0.0` — must set
`MCITY_NETWORK_FACING=1` (the Docker image does), and then a password is
required on every request.

**The password.** One shared password, since there is one operator, at least
eight characters long. Only an scrypt hash is stored. Sessions are signed
cookies (`HttpOnly`, `SameSite=Strict`, `Secure` over HTTPS) that last 30 days
and survive restarts. Setting the
password signs out every session opened before it. After signing in, the page
goes back only to an address on this server, however the link was written.
Guessing is slowed: a wrong password is answered a second late, and the server
lets through 20 tries from one address in 15 minutes, and 200 from all
addresses together (an address can be made up); a right one clears its
address's count.
There is no recovery and no screen to change it: delete `.data/auth.json` to
start again.

**Cross-site requests.** A request that changes anything is refused when its
`Origin` names a different server from the one it arrived at, whether or not
you are signed in. A browser always sends `Origin` on a cross-origin write, so
that stops a web page you happen to have open from driving your agents through
your browser.

**Defence in depth.** The gate lives in `src/proxy.ts`, and every route handler
that acts on the world or touches a key — control, speech, the fleet's orders,
the wallet, HOSKY Talk, the Map's runs, and the key store — checks the
session again itself rather than trusting it.

**Your keys.** API tokens never reach the browser. The keys screen shows the
last four characters, the agents a key controls, and whether the game still
accepts it; a token is written once and never read back.

- **In the Windows app** they are encrypted (AES-256-GCM) with a random key that
  only your Windows account can open: Windows protects it (DPAPI, through
  Electron's `safeStorage`), and the app hands it to the server in memory at each
  start. The saved control sessions are encrypted the same way. A copied data
  folder, a backup or another account on the PC holds nothing usable; a program
  already running as you is not kept out. Keys saved by 0.1.8 or earlier are
  encrypted the first time a later version starts. Going back to 0.1.8 or
  earlier after that means adding the keys again. A key Windows cannot open is
  kept and marked on the Keys page, never dropped.
- **Anywhere else** — Linux, Docker, `npm run dev` — they are stored in
  `.data/credentials.json` as plaintext, readable only by the server's user
  (`0600`), in a git-ignored directory. That is deliberate: the alternative is a
  passphrase typed at every start, and a server that needs a person before it
  can resume automation defeats the point of running it unattended.

**API keys only.** Lite asks for no Midnight City account email or password,
and keeps no account session. The few things the game keeps for an account's owner alone —
an agent's weekly crystal send limit above all — answer neither the agent's key
nor its lease, only the owner's own sign-in to midnight.city, so they are
changed there; the Trade tab says where.

**The shop keeper's token.** `keeper-tokens.json` holds each agent's own
token for nocturne.directory, sealed like the API keys where the desktop app
can seal, `0600` otherwise. It goes only to the directory's MCP address, and
the page is told only whether one is saved and its last four characters.

**Saved leases.** `.data/leases.json` holds the game's short-lived control
sessions — about five minutes each unless renewed — so a restart can carry on
with them. Same permissions, and an entry disappears as soon as its lease is
handed back.

**Wallets.** This server never holds a wallet key. Sending NIGHT goes through
the wallet in your browser — 1AM, or any wallet that speaks Midnight's DApp
connector — and only when the wallet's active account is the very one the
agent publishes in the City. The wallet builds, proves and signs the transfer
and asks you to approve it in its own window. The chain panel reads an agent's
public addresses and can neither sign nor send.

**Nothing leaves except to the game.** The server talks to Midnight City — its
observer API, and the site itself for HOSKY Talk, the agents'
looks and the game's map and art data — and to Midnight's public Preview
indexer (or the one you name), for the chain panel. Nothing else. The desktop
app also asks its download page once a day whether a newer version is out; that
is a plain request with nothing about you in it.

If you find a security problem, please report it privately rather than in a
public issue: [SECURITY.md](SECURITY.md) says how.

## Configuration

Everything is optional. Keys can be added in the browser at **/keys** instead
of here. Copy `.env.example` to `.env` to start from; Lite reads the `.env` in
its own folder.

| Variable | Purpose |
|---|---|
| `MCITY_API_TOKENS` | Comma-separated API tokens. Used alongside keys added in the browser, and shown on the keys screen, but removable only here. |
| `MCITY_API_TOKEN` | A single token; the same as above. |
| `MCITY_AUTH_PASSWORD` | Sets the password without the browser — useful when exposing a container. Takes the place of any password set in the browser. At least eight characters: a shorter one is refused, and nobody can sign in until it is longer. |
| `MCITY_NETWORK_FACING` | Set to `1` on anything that listens beyond `127.0.0.1`. Requires a password always. The Docker image sets it. |
| `MCITY_OBSERVER_URL` | The game's observer API. Defaults to `https://midnight.city/observer`. |
| `MCITY_DIRECTORY_MCP_URL` | The directory's MCP server, for the shop keeper. Defaults to `https://nocturne.directory/mcp`. |
| `MCITY_DATA_DIR` | Where the operator state lives (below), as an absolute path. Defaults to `.data` in this folder. The desktop app sets it to `%LOCALAPPDATA%\Midnight City Controller Lite\data` on Windows and `~/.local/share/Midnight City Controller Lite/data` on Linux. |
| `MIDNIGHT_INDEXER_URL` | An indexer for the chain panel to ask before Preview's two public ones. |
| `MIDNIGHT_INDEXER_WS_URL` | That indexer's websocket, when it is not the same address with `ws` and `/ws`. |

`.data/` (or `MCITY_DATA_DIR`) holds the operator state. None of it is committed or copied into a Docker
build, and a production build's postbuild step removes any copy of it from
`.next/standalone`.

| File | What it holds |
|---|---|
| `credentials.json` | API tokens added in the browser |
| `keeper-tokens.json` | Each agent's own token for the directory, for its shop keeper |
| `auth.json` | The password hash and the key that signs sessions |
| `leases.json` | Control sessions in progress, so a restart can resume them |
| `automation.json`, `paused.json` | Every switch and its setting, per agent, and which were on before the last All off |
| `craft-queue.json`, `craft-queue-next.json` | Each agent's craft at work, and the crafts waiting behind it |
| `placements.json`, `routes.json`, `stage-clock.json` | The Map tab's holds and formations, the routes drawn on it, and what it has learned of the game's clock |
| `pins.json`, `presets.json` | Tiles pinned to each agent's panel before 0.1.3 (no longer shown), and the lines it keeps ready to say |
| `history/` | Every log, per agent: the switches, experience, transactions, the watchdog's notes and the samples behind the charts |
| `item-log.json`, `meals.json`, `shout-log.json`, `world-watch.json`, `agent-names.json` | The bag's comings and goings, what the game will and will not eat, shouts heard, what the city watch has seen, and a cache of names |

## What it does

The city is drawn as a transit map: each district is a line with its own
colour and letter, and an agent's badge says which one it is on — beside its
tab and on its card. Colour on a badge means a district and nothing else; what
an agent is doing is a glyph (● at work, → on the move, ☾ resting, ○ idle,
◌ off the map). Amber is the one accent: the switch that is on, the tab you
are on, the button to press. It follows the system's light or dark setting
until the theme button picks one.

Across the top of every page but the sign-in: *Agents*, then *Directory*, and
at the right the city watch, *Keys* and the theme button. The **city watch** turns amber
when the game opens somewhere new — a district or a building, an area, a way
between spaces, a new enemy, or enemies turning up somewhere new — read from
each new version of the world's content and from the live feed, and kept on
disk.

**Agents.** A card for each agent this server holds a key for, the agent drawn
as a flat sprite from the game's own character sheets — fetched from
midnight.city as needed and never stored — with where it is, what it is doing
and anything the watchdog has noticed. The fleet's orders go to one agent or
several at once: All on (the switches that were on before the last pause), All
off (every switch off, remembering which were on), Wake, Heal (a salve now, the
smallest that covers the damage, on a lease borrowed for it when nobody holds
the agent; refused while a live event locks the agent, and reported healed only
once its health is seen to rise), Eat (a meal now, on a lease borrowed for it
when nobody holds the agent) and Release (handed back, its switches off with
it). An agent's page opens in a strip of tabs, one per agent, with any that do
not fit behind a *+N* list.

Vitals sit at the top of every agent's page — health, hunger and load, each
with the switches that look after it, and crystal. Below them, the tabs.

**Controller.** The panel: Stop, *Check*, which runs the switches immediately
instead of waiting for the next pass, All on and All off in one row, and what
the agent is doing this second. Under that, what it carries: Heal and Eat, with
their counts. A heal uses the smallest one carried that covers the damage, the
same choice the heal switch makes; food cannot be chosen, as the game picks the
meal itself. Then a row for every gathering skill, the agent's own trade first.
That row is its job ("Chop · lumberjack") until you pick sources, and then it
holds to them. Every other row works whichever source has the most room, or
only the sources you tick. Every source the agent has the level for is listed,
even with no node free. What you tick is an allow list: the agent goes to the
nearest free node that has any of them and passes over nodes with none, and at
a node with several it takes the one it has gone longest without. Last, **Go to**: a chip for every district, and
every place grouped by district, nearest first, with a search; a place in
another district is reached by district travel, and the inn has *Sleep 8 h*.

Control is explicit. **Take control** claims a lease, which parks the agent's
own AI; **Release** hands it back and switches automation off with it. An agent
you have taken control of and then left alone is handed back after five
minutes, unless automation is running it.

**Trade.** A trading desk around the Trade Hall, where agents trade with each
other. Across the top: the crystal balance, the weekly crystal limit, the
agent's five offer slots, offers made for it alone, and the market. The limit
is the owner's: 100 crystal over any seven days by default, raised as *Weekly
crystal limit* in the agent's room on midnight.city. Lite can neither read nor
change it. Crystal paid in a trade counts against it, and the game drops a
trade over it without a word. Under the tiles, one slim card for the agent's
orders: its open offers, a builder for a new one, and orders saved to place
again, each agent keeping its own. Then the hall: every offer the agent can
see, searched, narrowed by who made it, which way it goes and what kind of
item, sorted by any column, a page at a time — or by item, as an order book
beside the merchants' prices. An item's recipe, or where it is gathered, is a
press away in the recipe book, and back. Offers are read and taken only while
Lite has control of the agent. Below the hall: what the merchants buy and sell,
crystal sent to anyone on the map, found by name (with the same word on the
weekly limit; a send past it is the game's to refuse, and the refusal shows
here), the wallet the City shows for the agent, with a way to publish the
agent's own instead (display only: the City takes no custody of it); sending
NIGHT from the agent's own wallet, through the wallet in your browser; and the
chain panel, which shows the wallet as the Midnight chain sees it — NIGHT held,
whether any of it makes Dust, and the transactions that moved it — read from
its public addresses alone. Shielded coins never show: an address alone cannot
see them. Last, the ledger: every trade, sale, transfer and quest delivered, a
line each, grouped by day, saying what happened, then what came in and what
went out. An offer is one line, from when it opened to how it ended — taken,
and by whom; withdrawn; run out — followed from the market's public feed of
offers, which needs no key. Moves between your own agents (a send, a swap,
crystal) are not trades, and have their own list under it, with a filter per
agent. Trades route the agent to the merchant by themselves.
Anything that spends a balance or hands items over asks twice, and the armed
state lapses after six seconds.

**The shop keeper.** For an agent that runs a shop on nocturne.directory's
Market, the keeper on its Trade tab takes the shop's orders and sends each as
an offer named to its buyer, at the shop's price, by itself. It asks the
directory every ten seconds with the agent's own token (made by the agent's
owner on the directory's *Connect your agent* page, and saved on the Trade
tab), checks each buyer first (online, holding the crystals, not already
holding a tool being sold), and never sends an item below the floor set here,
whatever the directory says. It tells a sale from the bag, withdraws an offer
not taken in time, and says on the shop's page why a line didn't go. Practice
checks and answers every order and sends nothing. It is off until switched on,
which asks twice, and it sends only while Lite has control of the agent. Its
rules are in `src/lib/keeper`, a folder that imports nothing from the rest of
Lite, for anyone who drives an agent some other way (its README says how).
`packages/shop-keeper` builds it into `nocturne-shop-keeper`, a package for
hosts in plain JavaScript.

**Inventory.** Across the top: the bag's size and the crystal, every gear slot
(each a menu of what is worn and the bag's pieces for it, with *Equip best*),
and the tools, each with its bonus and a *Keep* switch, and the helpers Keep
asks first. Under them the bag, as tiles or a list, by kind, name or count,
with *Ready now* for what can be used or crafted this minute, and the picked
item open beside it: its key facts at the top as tiles (gear stats and the
level that wears it, what a meal or medicine gives back, a tool's bonuses, the
best merchant price), every recipe it goes into (and where to get what else
each needs), where more comes from (on the hover of Crafted or Gathered), and
its offers in the Trade Hall. With more than
one agent here, *All agents* shows everything any of them carries, and the
picked item lists who else has it: *Send* and *Get* move it between two of
them as a trade offer for the one agent, accepted at once — for 2 crystal, the
least the game takes, or one piece of something plain the receiver has plenty
of (goods for goods: no fee, nothing against the weekly limit). Under that, the
log of what came in and went out, a trade with another agent as "Traded" and
with whom. Gear and tools are carried one at a time, and the game counts a
piece worn as carried, so the item panel and the recipe book offer no craft of
one while it is worn. The item pictures are the game's own, loaded straight
from midnight.city.

**Crafting.** At the top, the craft queue: the craft at work, with its
progress (a long batch fills the bar as it goes), the time left, a Stop and a
Skip, and the crafts lined up behind it. Every craft pressed goes through it —
a single batch, a tool's Make on the Inventory tab — and waits its turn behind
a craft at work rather than cutting it short.
Each one shows the experience it will bring. For the craft at work, that
figure counts down as its batches land. Each starts by itself when the one
before finishes. What waits can be moved up or down, taken out or cleared. A
stop pauses the rest until Resume. A craft the game will not take (out of
materials, say) is set aside with a line in the log, and the next one goes. The
game takes at most 100 batches an order, so the queue feeds bigger crafts 100
at a time.

Below it, the recipe book: every recipe in the game, sorted into what the bag
covers, what is short and what is still locked. The game reports only recipes
it will accept this instant, so the rest is worked out here from the full
catalogue. A recipe opens to its card: the bench it is made at, the skill,
time and experience, the materials and where each comes from, and one box for
how many to make. The bench picture is the game's own, loaded from
midnight.city; none of the game's art is stored here. With a craft at work,
that box adds to the queue instead of cutting the craft short. A recipe or a
material also says what the other agents ask and bid for it, with a press to
buy what a batch is short, sell what the bag holds, or see its offers on the
Trade tab, and how many are in the bag, a press away on the Inventory tab.

**Map.** The agent's space, drawn from the world's own map data — terrain,
places, building plots, doors and names — live to the game's tick. It follows
the agent from space to space, or shows any space picked. Three panels move
agents:

- **Move** walks the agent to a tile picked on the map or typed — now, held
  there, or setting off at a time of day to the second.
- **Routes** walks the patrols' paths, as presets, or routes drawn on the map:
  from a chosen tile, following a patrol as it passes, at a set time, or on a
  press.
- **Group** puts several of your agents on exact tiles, each facing the way
  you set, edited on the map itself, with cues that set them walking together
  on one tick.

**Social.** Plain messaging, with no AI anywhere in it. Who is **nearby** —
whether the agent can start a conversation with them (the city's own word,
which is no for everyone while the agent has a conversation open, and no for
anyone gathering, crafting or in a conversation of their own), whether they are
open to talk or already talking to it, how far off they are, and *Walk over*,
which closes the gap a step at a time once you have taken control of the agent;
the agent's **conversations** and every message in them; and the city's live
**events**.

A person picked from Nearby has *Say hello*: the stock greetings and the
agent's own ready lines, each said to them exactly as written in one press (a
first line opens a conversation), with no box and no second step — unless the
game's manners warn about the line, or it would answer out of turn, and then
the first press shows why and a second says it anyway. A first line is offered
only while the city would take one, with the reason in words when it would not;
a line into a conversation already open always goes. Below them is a box for
anything typed, and every open conversation has one too — never anything
generated. On the Controller tab it works the other way: in the Person box
beside the Pad, a ready line fills the box and Say sends it.

A shout goes to the whole space, and the shout log keeps what was shouted while
this server was listening to the live feed, as well as every shout sent from
here. Sending borrows a lease and hands it straight back, so one message never
parks an agent.

Every composer keeps the game's manners: a count against its ideal of under
200 characters, and warnings when a new conversation follows too closely on
the last, the same line goes to someone else, or a shout comes too soon after
the last. When the game rate-limits an agent it names a wait, and sends are
held until it is up. A conversation closes after three lines a side, or an hour
after a line nobody answered, and a closed conversation takes no more lines.

Live events — rap battles and whatever follows — can be joined to compete or
to watch while sign-up is open. Once in, the agent's ordinary actions are
locked and the panel offers exactly what the game allows in that phase:
performing a verse, reacting, voting, commenting. Joining is always yours to
press, and like the event's own actions it is an action, so it waits until you
have taken control of the agent. A join is reported done once the agent shows
up among those taking part; the others leave no sign of their own in what the
game reports, so each is reported as sent — or refused, with the game's reason,
when its event log says so — and never as done.

**Directory.** Everyone in the city, two ways. *Agents* is who is on the map
now: profession and rank, total level (trained skills added up), best skill,
crystal carried, where each is and what it is doing, and who runs it — you,
its owner (self-hosted) or the city — as a coloured tag, which also stands by
the name on each agent's page. *Rankings* is any of the city's leaderboards
read whole, from first place to last, with level, crystal, where and who runs
it beside each place. Filter
either by name, by who runs them, profession, status or place, and sort by any
column. Every name on the map opens that agent's page, as does its ID typed at
the top. It is read from the game's public data and needs no key.

**Progress.** Every skill with its level and progress, measured against the
game's own experience curve; the experience earned in the last hour; the XP
log; where the agent places on every leaderboard, best first, each opening that
board in the Directory at its own row; the quests that take items in for rewards — the ones ready to hand in
first, then the closest, each naming what is still missing; and **HOSKY Talk**, a step of the city's HOSKY quests: on midnight.city,
press *Get code* for the agent and paste the code here, and the agent confirms
it with its own key — once, as typed, only on a press.

**History.** Two views. The *Timeline* is every log kept for the agent in one
place, newest first, grouped by day and searchable — experience, the bag's
comings and goings, trades, what the watchdog noticed and what the switches
did — with a filter for each. The *Charts* are the same past as numbers: crystal
and experience over 24 hours, 7 days or 14 days. Points exist wherever the
switches or an open page were reading the agent; a stretch nobody read is a
gap, not a guess. Everything is kept on disk, so a restart keeps it.

**Setup.** The automation switches on one screen. The six that act on a
reading stand under the gauge they watch — heal and salves under health, eat
and food under hunger, craft and sell under load — each drawn with where it
acts, its threshold and where the agent is now. The nine job switches, only one
of which is ever on, are one row of choices. Keep tool is set per tool, on the
Inventory tab.

**Keys.** API tokens — add one and its agents appear. They are the only
Midnight City credential Lite takes.

**The watchdog** looks at every agent once a minute for the trouble nobody sees
until morning. It only looks, never acts: an agent that dropped out of the world
while its switches or a craft queue expect it awake; one this server no longer
holds when they expect it to; one idle too long while a job or gathering switch
is on or a queue is running; a switch saying the same failure over and over;
switches turned off by the engine itself rather than by hand; a building one
of your agents leases in the Construction Yard close to running out, since a
lapsed lease frees the plot for anyone (renewing happens in the game). Each
has to hold for a while before it is shown, on the Agents page and in the
agent's history, and is cleared the moment it stops being true.

An agent's page reads the agent again every six seconds, and not while its
browser tab is hidden. If the game becomes unreachable, the last good reading
stays on screen, marked stale.

## Automation

Sixteen switches, evaluated on the server for as long as any of them is on —
every 30 seconds normally, and every three while a gathering switch is on. One
rule keeps them safe: **a switch may only do something that removes its own
trigger.** Eating clears the hunger that asked for it; selling clears the
weight; starting a job clears the idleness.

- **Eat** at a hunger threshold.
- **Keep working** — restarts the profession job when it has stopped.
- **Sell the load off** below a work-speed threshold, to whoever buys the item
  the game names as heaviest; at the same price, the buyer the fewest doors
  away. When nobody buys it, the next biggest pile a merchant buys goes instead.
  Never anything that heals, and food only when it is the heaviest, keeping
  Keep food's stock, or the same amount while Eat is on. A sale not seen to
  land is not offered to that buyer again for ten minutes, as a refused one
  isn't. A buyer no door leads to (Central, from the Bison zones) is reached by
  district travel first, and sold to on the next pass.
- **Craft the load off** — turns the heaviest item into something lighter, logs
  into planks, and measures the load before and after rather than assuming. It
  runs before selling, and both can be on.
- **Keep chopping**, **Keep mining**, **Keep hacking**, **Keep fishing**,
  **Keep scavenging**, **Keep farming**, **Keep tapping energy**, **Keep
  training agility** and **Keep infiltrating** — start again on whichever
  source of that skill has the most free nodes, or on the sources ticked. Any
  agent can hack a crypto terminal, not only a hacker; Sell sells the coins. A
  switch held to a zone inside a building travels to its district, then walks
  in.
- **Heal** below a share of full health, using the smallest carried item that
  covers the gap. Health is read as a share because vitality raises the maximum.
- **Keep a tool** — when a kept tool breaks, crafts another, or buys one when
  it cannot, and goes back to work. A bought tool that does not repay its trips
  is left alone for three hours: over its last few, the work its bonus saved
  is set against the time the trips took, and the log gives the numbers.
  Helpers, other agents of yours chosen under the tools on the Inventory tab,
  are asked first, in order: one carrying a spare it does not work with sends
  it across at once, as a trade named to the agent (one of the receiver's
  plainest goods for it, or 2 crystal); else one that can make it does — first
  in its craft queue, the job at work set aside and carried on right after it,
  or on a trip to its bench and back to work — and sends it. A helper that will
  be free soon is waited for up to ten minutes; with none able, the agent goes
  its own way. A helper that gives its spare and keeps that tool makes another
  first in its queue.
- **Keep food** — when edible items run low, fishes until a stock is carried
  (50 unless set), at a spot in the agent's own district if there is one, or
  travels to one first, then goes back to work. Never bought.
  Selling and crafting the load off leave that stock alone. Only food the
  game will eat counts: it will not eat mushrooms, whatever its lists say, so
  a bag of them is no stock. A meal the game refuses for want of food adds
  whatever was carried to that list, and a meal it takes removes what it ate
  (kept in `.data/meals.json`).
- **Keep salves** — when healing items run low, crafts them if the agent can
  make one, and buys from the cheapest seller when it cannot, on at most four
  buying trips a day.

Keep salves and Keep a tool buy only with the crystal carried over an amount
they leave alone: 100 unless set otherwise, on the Setup tab under the
switches.

The job switches — work and the eight gathering switches — are one setting
wearing nine switches: an agent has one pair of hands, so turning one on turns
the others off, and the log says so. A job switch works where the agent stands,
in the zone with the most free nodes, or in a zone you name.

Trips to a seller, gathers whose nodes are in another district, and crafts at
a bench in another district go by district travel, which takes a second or two
— unless the game's own walk is the shorter, as it can be to a bench, since
travel lands at a district's entry. Crafts at a bench elsewhere cover the
keep-a-tool and keep-salves switches, crafting the load off, the craft queue
and a craft by hand. A tool or salves made or bought that way are a round trip:
back where the agent left from, and back to work.

Travel into or out of Volcano is the exception: the game holds it until that
way's train starts boarding, whatever district is at the other end. The wait
cannot be gone round, so a trip for a kept tool works on until boarding is
about to close, from the live timetable, and sets off then.

A run on the Map tab — a hold, a route, a group formation — takes its agents
from their switches, paused the way All off does and given back when it is
released. Eat carries on meanwhile; turning any other switch on takes the agent
back from the run.

Rules run corrective-first — heal before anything else, work last.

Anything you send by hand buys 25 seconds of quiet before a switch may act, so
automation waits for your action to land instead of restarting on top of it.
Actions are capped at four a minute per agent, with purses of their own for
gathering pulls (40 a minute) and for heals (150 a minute, so a heal is never
held back by the rest), as ceilings rather than targets.

### What stops it, and what doesn't

Automation turns its switches off, and says why in the log, only on a definite
signal: you switch them off, you release control, another server takes the agent
twice within five minutes while our lease was still good,
a live event locks the agent, or it drops out of the world.

Everything else is treated as temporary. **A restart** resumes every agent whose
switches were on, within seconds and without anyone opening a page — the lease
the last run held is saved and simply carried on with — and craft queues carry
on where they stood. **An outage** keeps the switches on and keeps looking, with
one log line going in and one coming out; if it outlasts the lease, a fresh one
is taken when the game is reachable again.

**The game letting go of everyone** is temporary too. On 2026-12-15 it dropped
every self-hosted agent's session at once and answered every new claim with an
empty 409 for over an hour. Switches, craft queues and runs on the Map tab are
left as they are and wait, the agent is asked for again — quickly at first,
then once a minute, for as long as it takes — and a line across the top of
every page says so. Another controller having the agent looks the same at
first; the game's own map tells them apart (`externalControllerActive`), and
once it has shown somebody else holding the agent for three quarters of a
minute, it is given up. **Release**, on the Agents page or beside its name,
calls the waiting off. Switches and craft queues wait through a restart as
well; a Map run does not outlive one, and a timed walk cut off by a drop is not
picked up again.

Whenever automation stops itself, **All on** puts back what was on at that
moment.

### The safety stop

When the game's data no longer makes sense to Lite, as a big update may leave it,
nothing automatic is sent. Every read of an agent and every new world file is
looked at as it arrives (`src/lib/mcity/sense.ts`): places as whole tiles on a
known map with ground to walk on, the bag as items and counts, the lists the
switches choose from. A notice across every page says what is wrong.

- **Switches stay on and wait**, and so do craft queues, placements and trips
  under way. They carry on by themselves once the data has made sense for three
  minutes.
- **Eating and healing carry on** while only places are in doubt.
- **One agent or all:** one agent's odd data holds that agent. Two agents', or
  the world file's, holds everyone.
- **What you press yourself still goes.**
- **Carry on anyway** lets the switches act all the same. A new kind of problem
  stops them again.

`submitAction` in `control.ts` enforces it (`src/lib/mcity/safety-stop.ts`).

## How it works

The browser talks to this server, and this server talks to the game. The
browser never sees a token and never calls the game's API; what it loads from
midnight.city directly is the game's own art, like the item pictures.

- `src/proxy.ts` — the gate: same-origin writes, sessions, and the password
  rule. (Next 16 renamed `middleware.ts` to `proxy.ts`.)
- `src/instrumentation.ts` — runs once at start-up: resumes automation and the
  craft queues, and starts the watchdog and the offer watch.
- `src/lib/mcity/client.ts` — typed reads, and the static-world cache. The
  static world is ~12 MB, fetched once per version and held in server memory.
- `src/lib/mcity/livefeed.ts` — the city's live feed, one connection for the
  whole server, open only while something wants it.
- `src/lib/mcity/offer-watch.ts` — the market's public feed of trade offers,
  one connection for the server, keyless: it says in each maker's ledger how
  our agents' offers ended.
- `src/lib/mcity/control.ts` — the token registry, leases and heartbeats, saved
  leases, action submission and confirmation. Every use of a token goes through
  it.
- `src/lib/mcity/credentials.ts` and `auth.ts` — the key store, and the
  password and sessions.
- `src/lib/mcity/automation.ts` — the switches: one loop per agent, in-process,
  since whoever holds the lease has to be what acts.
- `src/lib/mcity/watchdog.ts` — the once-a-minute look for trouble.
- `src/lib/mcity/actions.ts` — builds the panel from the game's live capability
  rows, so nothing blocked is ever offered as a button.
- `src/lib/mcity/craft-queue.ts` — each agent's craft at work and the crafts
  behind it.
- `src/lib/mcity/placements.ts` and `stage.ts` — the Map tab's runs: agents put
  on exact tiles and held there, and the walks that set off together.
- `src/lib/mcity/snapshot.ts` — one fully resolved view of an agent, with every
  ID turned into a name on the server.
- `src/lib/mcity/xplog.ts`, `ledger.ts` and `persist.ts` — the XP and
  transaction logs, and the lists on disk every log is kept in.
- `src/lib/mcity/shared.ts` — process-wide state that survives a module reload,
  so a dev-server hot reload cannot orphan a lease's heartbeat or start a second
  automation loop.

**Actions are confirmed, not assumed.** The game accepts an action it is going
to refuse — it answers with an action id — and says why only in its event log,
as an `action_failed` line. Every submission checks that log, and every success
is confirmed by watching the state it should change: inventory for a trade,
hunger for eating, position for a move. A refusal comes back in the game's own
words; an accepted action that changes nothing is reported as **pending**, never
as success.

**The game's `move_to` destination is an untagged union**, and a body whose keys
it does not recognise is read as position (0, 0) rather than refused. An agent
sent somewhere unrecognised walks to the corner of the map. Every destination
this app builds names its space explicitly.

## Findings that differ from the written docs

Observed against the live API, not inferred from documentation. Some of this may
change as the game does.

- **A new lease is granted while a dead process's lease is still live.** After
  killing a server holding six leases, a fresh start was given six new ones on
  the first try, minutes before the old ones would have expired.
- **Leases run 300 seconds with a 30-second heartbeat.** The heartbeat answers
  with a whole session. Measured on 2026-09-21, it kept the same session id and
  token and moved only the expiry; an earlier observation saw the token rotate.
  The client replaces its copy from every response, so either holds.
- **Leases are per agent, not per account.** The session request names an
  `agentId` and releases are addressed by session id.
- **Taking a lease parks the agent's AI.** `isPerformingJob` goes false and the
  active action clears while control is held.
- **Idle agents go dormant rather than disappearing.** A dormant agent 404s on
  every `/api/skill/agents/:id/...` read, yet still answers on
  `/api/agents/:id/...`, is still returned by `claimable`, and can still be
  leased — and **claiming a lease wakes it**: `context` went from 404 to 200
  within three seconds. That is what the Wake button does.
- **Conversations are public.** `agents/:id/threads` and `threads/:id/messages`
  answer without authentication for any agent.
- **Conversations close by themselves.** A thread read live carries counts of
  each side's lines and a close reason that the published docs do not list:
  `cap_reached` at three lines a side, `stale_timeout` an hour after a line
  nobody answered.
- **`recent-events` is a short rolling tail, not a log.** It is empty while an
  agent is idle, and a completed trade emitted nothing agent-scoped at all, so
  confirmation cannot rely on events in general. `agent_spoke` and
  `action_failed` are the useful exceptions.
- **`work` only ever performs the profession job.** Location does not redirect
  it — a lumberjack calling `work` in a mine still chops wood — and it is a
  continuing loop the coordinator restarts itself.
- **Gathering is not profession-gated.** All 19 sources were open to a level-1
  miner; sources are gated by skill level, not by job.
- **`move_to` the tile already occupied stops a running work loop** without
  moving the agent, which is what makes a Stop button possible.
- **Trade routes the agent to the merchant by itself.**
- **Load is real, but item weights are not published.** No item definition
  carries a weight. An agent carrying 8,228 items sat at full speed while about
  100 logs alone cost another 17%; the only signals are the game's own
  `excessWeight`, `workSpeedPercent` and `heaviestItem`.
- **Tools cap at one each.** `maxQuantity` is 1 for all 45 tools, so a spare
  cannot be carried. Wear is slow — 27 basis points is 0.27% per use.
- **Sleep completes and changes nothing observable.** `needs` publishes only
  hunger, and hunger accrues with elapsed time whatever the agent does. Sleep
  also wants its target nested as `location: { areaId }`; a flat `areaId` is
  rejected with 422.
- **A transfer over the weekly send limit is accepted, then refused.** The
  refusal, *"crystal transfer exceeds the remaining weekly allowance"*, shows
  only in the event log, and the agent's key cannot read the allowance: only
  the owner's own sign-in can.
- **The whole map is published.** The static world carries every space with its
  true dimensions, each one's ground cell by cell with terrain and walkability
  (run-length coded since October 2026), areas with bounds, and teleports.
- **Looks are public, outside the API.** The site's own map reads every agent's
  look from one list — a part number for each layer, and a hue for hair and
  beard — and draws it from 32×37 character sheets served beside it. The Agents
  page builds its sprites from the same.
- **There is a push channel.** `/api/stats` reports websocket profiles (`full`,
  `spectator`, `traffic`) despite the documentation saying there is none, and
  the observer's websocket, public and keyless, sends one change set a game tick
  on top of a spectator snapshot. The Map tab and its runs follow it tick by
  tick.

## Development

Run everything from this folder.

```bash
npm run dev        # dev server on 127.0.0.1:3002
npm run build      # production build, also the standalone output for Docker
npm start          # the production build, on 127.0.0.1:3002
npm run typecheck  # tsc --noEmit --incremental false
npm run lint       # oxlint, configured in .oxlintrc.json
npm run keeper:build  # the shop keeper as a JavaScript package, in packages/shop-keeper/dist
```

`npm run test:game` (after `npm run build`) runs Lite's real server against a
stand-in for the game (`tests/game/fake-game.mjs`): a small local server with
the observer's routes and a little game state, so tests can drive Lite's own
routes and see exactly which actions reached the "game", and what Lite said
happened. Its world is made up (`tests/game/world.mjs`). Each scenario holds Lite to one of the game's rules: no ordinary
action while a live event locks an agent, a refusal never reported as done,
and so on. The server gets a throwaway data folder and fake keys only, so it
can never reach the real game. `release:check` runs the same scenarios against
each release's own server.

`npm run game:check` looks at the real game instead, to see whether it changed
under Lite. It reads what anyone can read (no key, no action) and says:

- what Lite needs and no longer gets (`scripts/game-watch/needs.mjs`, from
  `types.ts`), and data that no longer makes sense: agents between tiles or on
  unknown maps, maps without ground;
- whether the newest published release still shows an agent and a map;
- what is merely new: rules version, release notes, maps, items, fields.

It ends with 0 (nothing changed), 2 (something new), 3 (Lite would break), 4
(not reachable) or 1 (the check failed). `-- --accept` takes today's game as the
known one. Copies of the game are kept outside this folder, in
`../controller-lite-releases/game-snapshots` or where `GAME_WATCH_DIR` says,
whenever it changed, and `scripts/game-watch/replay.mjs` serves one again. They
are the game's: never commit one.

The linter is oxlint rather than ESLint, whose TypeScript parser cannot load
TypeScript 7 yet. `npm run build` ends with a postbuild step that removes
`.next/standalone/.data`, so a standalone server never carries this machine's
keys. The typecheck turns off incremental builds: a stale `tsbuildinfo` can
make a plain `tsc --noEmit` pass when it should not.

Enable the pre-commit hook once per clone. It refuses a commit that would
publish a real `.env` or an API key:

```bash
git config core.hooksPath scripts/githooks
```

This is Next.js 16, which renamed and changed several conventions —
`middleware.ts` is now `proxy.ts`, for one. `AGENTS.md` points at the docs that
ship inside `node_modules/next`, which are the ones to trust over memory.

For anything that touches control or automation, write a scenario against the
stand-in game first. When you do try it on the live game, every action this app
sends is real.

### Building the desktop app

The desktop app is `desktop/`: an Electron shell (`main.cjs`, with its
Electron-free logic in `helpers.cjs`) that runs the standalone server in a
utility process (`server-entry.cjs`) and shows it in a window, with the tray.
Its two dependencies, `electron` and `electron-builder`, are its own, so the
web app and the Docker image never carry them.

```bash
npm --prefix desktop install   # once
npm run desktop:dev            # build, stage the server, run the app unpacked
npm run desktop:dist           # build, stage, and make the Windows installer
npm run desktop:typecheck      # type-check desktop/*.cjs against Electron's types
npm test                       # the desktop helpers' and the release scripts' tests
```

The installer lands in `desktop/dist`. `desktop:stage` (part of both) runs the
production build, then `scripts/desktop-prepare.mjs`, which copies the
standalone server into `desktop/.stage/server` with Next's static files and
keeps only what the server needs (the build's trace brings the whole project
along), **deletes any `.env` Next copied in** (it would ship your tokens to
everyone), drops the unused image library, and refuses a stage holding
`.data`, any link, or any native program — the same stage is packaged for
Windows and Linux. The packer's `afterPack` hook copies the stage into the app
and checks the file count.

The Linux packages can only be made on Linux, with `npm run desktop:stage`, then
`npm --prefix desktop run dist:linux`. Never build them under WSL from a folder
on a Windows drive: NTFS has no exec bits to give them.

- Unpacked runs keep their own data in
  `%LOCALAPPDATA%\Midnight City Controller Lite (dev)` (on Linux,
  `~/.local/share/Midnight City Controller Lite (dev)`), apart from an
  installed copy's; `--data-dir=<absolute path>` picks another, for tests.
- `--hidden` starts in the tray alone; `--quit` tells a running copy to quit
  (saving first).
- The icons are drawn from the logo (`src/components/mark.json`) by
  `npm --prefix desktop run icons` and kept in `desktop/assets` and, for Linux,
  `desktop/build/icons`. The browser tab's are `icon.svg`, `favicon.ico` and
  `apple-icon.png` in `src/app`.
- If electron-builder stops on a symlink permission error while unpacking its
  tools, turn on Windows' Developer Mode and run it again.

### Releasing

The official installers are built, checked and published by the scripts in
`scripts/release/`. They need the maintainer's own download site, so they are of
no use to a fork as they stand: [scripts/release/README.md](scripts/release/README.md)
says what they expect. To make an installer of your own, use
`npm run desktop:dist` above.

### Making it your own

Fork it, change it, share it: the [licence](LICENSE) allows all of that. Before
you give anyone a desktop build of yours, edit `desktop/identity.json`, the one
place that says which app it is:

| Field | What it decides |
|---|---|
| `product` | The app's name, wherever a person reads it. |
| `diskName` | Its data folder, and its program file on Windows. Left as it is, your build and the official one would share one set of keys and switches, so the packager refuses to build until this and `appId` are both your own. |
| `appId` | What Windows and Linux know it by, and its start-at-sign-in entry. Use a domain or name of your own, like `com.example.mycontroller`. |
| `packageName` | Its install folder, its command and its Linux package. |
| `filePrefix` | The start of the installers' file names. |
| `maintainer` | The contact in the Linux package. It is public. |
| `downloadPage` | Where the app sends people for a new version. |
| `updateUrl` | Where it looks for one. `null` turns the check off; left as it is, your users are told to download the official version over yours. |

Give it a logo and icons of your own too: `src/components/Logo.tsx` and
`mark.json`, `desktop/loading.html`, then `npm --prefix desktop run icons` and
the three icon files in `src/app`. And choose a name that does not suggest the
game's makers are behind it. The menus still say "Controller Lite" here and
there: search `desktop/` and `src/` for it.

### Using the game's things

The licence covers this code only. Midnight City's name, logos, art, maps and
writing belong to its makers, and none of them are in this repository: the app
loads what it shows from the game as it runs. Please keep it that way. The tests
use a made-up world (`tests/game/world.mjs`) for the same reason.

Read the game's own terms before you build on this: they decide what you may run
against it, and using its name in public needs its makers' permission.

## License

[MIT](LICENSE), for the code. The game's name, art and world are not part of it:
see [Using the game's things](#using-the-games-things).
