# Changelog

What changed in each release of Controller Lite. The newest is first; its notes are what the download page shows.

## 0.1.12 — 2027-01-01

New: a shop keeper on the Trade tab runs an agent's shop on the Market at nocturne.directory. Paste the token from the directory's Connect your agent page and switch it on: while the agent is armed here, it answers each order by offering the buyer a trade in the game, and marks the order done once the buyer accepts. It sends only what the agent holds, only to a buyer who is online and can pay, never below the lowest price you set for each item, and it withdraws offers that run out. Practice mode shows what it would do and sends nothing. The token is saved encrypted on Windows, as your API keys are. For developers: the keeper is also in the source as a small package, to run inside your own controller.

## 0.1.11 — 2026-12-30

New look: Nocturne's logo and a new app icon. New: an agent short of a tool can get it from your other agents first (choose them on the Inventory tab); a trained skill on the Progress tab opens its level table, with the time to each level; the Trade Hall says what each item is, and searches by item or by agent; districts can be starred on the Go to bar; moves between your own agents have their own list under the Ledger; a tag shows who runs each agent. Changed: gathering works only the sources you tick, nearest free node first; of several forests or mines, an agent goes to the one with free nodes closest to where it lands; downloads and updates come from nocturne.directory. Fixes: experience earned over a long time away is no longer shown as earned in the last two days; the Go to bar no longer loops while an agent is on its way; Stop no longer turns the recipe card into another recipe.

## 0.1.10 — 2026-12-18

Fixes: the game's refusals are now caught even when they show for only half a second, so a refused action says why straight away; a crystal send that can't be confirmed is held for five minutes rather than sent again, and the ledger says it may have gone through; when another copy of the app keeps taking the same agent, this one lets go and says why instead of fighting over it; Sell never sells healing items, and sells food only beyond what is kept for eating. Changed: Keep salves and Keep a tool leave 100 crystal alone (set it on the Setup tab) and buy salves at most four times a day; the password sign-in, for those who run Lite as a server, slows down guessing and asks for at least 8 characters; the Keys page says how your keys are kept on your system.

## 0.1.9 — 2026-12-17

Controller Lite is now Nocturne Controller Lite: the same app under a new name, with your keys, switches and logs kept. Its source code is public at github.com/joshuaunitus/nocturne-controller-lite. New: a Directory of everyone in the city, with every leaderboard from first place to last, and a Rankings panel on the Progress tab; on Windows, your API keys are saved encrypted, for your Windows account alone. Changed: Release also drops an agent's craft queue, so nothing takes the agent back. Fixes: when the game lets go of every agent at once, the app waits and then carries on where each one was; a gather you send to another district goes by district travel instead of on foot. If you go back to 0.1.8 after this, you will need to add your keys again.

## 0.1.8 — 2026-12-15

New: a live Trade tab, where offers appear and close as it happens; the ledger says how your public offers ended; a Rewards tab in the recipe book, for what only quests give; links into the recipe book from quests, the Inventory tab and the Trade Hall. Changed: every craft goes through the craft queue, which shows a long batch as it goes, and the Progress tab has a new layout. Fixes: trades no longer listed as crafts in the item log, accepted offers confirmed by their own terms, and gear an agent is wearing counted against its carry limit when crafting.

## 0.1.7 — 2026-12-12

New: trading between agents, on a Trade tab rebuilt around the Trade Hall, with saved orders and links to the recipe book; an Inventory tab with gear up top, and Send and Get between your agents; Send when free in Social; quests on the Progress tab. Fixes: experience after the game's changes of December 9, sale prices after the merchants' new 3% fee, the live map coming back after a game update, hacker houses, and the HOSKY outfits on agent cards.

## 0.1.6 — 2026-12-04

Fixes: agents sent back and forth between districts while gathering, long walks to Portside for salves, and the last hour's experience chart. New: a slim Go to bar, and the new districts.

## 0.1.5 — 2026-12-03

New: a safety stop for game updates.

## 0.1.4 — 2026-12-02

Fixes: actions during live events, and refused actions no longer reported as done. New: History charts by skill.

## 0.1.3 — 2026-12-01

Fixes for leaving buildings by their doors, group runs into rooms and through crowds, trades confirmed by their own goods, and selling and food trips across districts. New: a Hack switch, and the Controller tab laid out anew, with a row per gathering skill, Heal and Eat in the panel, and Go to.

## 0.1.2 — 2026-11-28

Now for Linux too: a .deb for Ubuntu, Debian and Mint, and an AppImage for other distributions (x64). On every system: quitting, signing out or shutting down saves the latest history first; your data folder is readable by you alone; a lock left over from before a restart no longer stops the app from starting; the window's App menu has Start when I sign in and Check for updates; the loading page shows while the server starts; and the Setup tab's gauges are sliders.
