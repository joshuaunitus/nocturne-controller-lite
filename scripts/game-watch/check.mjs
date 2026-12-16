// Looks at the live game, and says whether Lite still understands it.
//
//   npm run game:check               compare with what is known
//   npm run game:check -- --accept   and take today's game as the known one
//   npm run game:check -- --save     and keep a full copy, whatever it says
//
// It only reads what anyone can read: no key, no action. A full copy is kept by
// itself whenever something changed.
//
// Ends with 0 nothing changed · 2 something is new · 3 Lite would break ·
// 4 the game could not be reached · 1 the check itself failed.
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { RELEASES } from "../release/common.mjs";
import { breaks, changes, inBrief } from "./compare.mjs";
import { GAME, Unreachable, createReader, readGame } from "./game.mjs";
import { tryLite } from "./lite-live.mjs";
import { saveAnswers } from "./saved.mjs";

const args = new Set(process.argv.slice(2));
for (const a of args) if (!["--accept", "--save", "--no-lite"].includes(a)) throw new Error(`Unknown option ${a}`);
const ROOT = process.env.GAME_WATCH_DIR ? resolve(process.env.GAME_WATCH_DIR) : join(RELEASES, "game-snapshots");
const KNOWN = join(ROOT, "known.json");
mkdirSync(join(ROOT, "checks"), { recursive: true });

const stamp = new Date().toISOString().slice(0, 16).replace("T", "-").replace(":", "");
const lines = [];
const say = (s = "") => {
  lines.push(s);
  console.log(s);
};
const end = (code) => {
  writeFileSync(join(ROOT, "checks", `${stamp}.txt`), `${lines.join("\n")}\n`);
  process.exitCode = code;
};

try {
  say(`Game check, ${new Date().toISOString()}, ${GAME}`);
  const reader = createReader();
  const look = await readGame(reader, { more: args.has("--accept") ? 25 : 0 });
  const known = existsSync(KNOWN) ? JSON.parse(readFileSync(KNOWN, "utf8")) : null;

  const broken = breaks(look);
  let lite = null;
  if (!args.has("--no-lite") && look.agents.length) {
    const on = look.shared.bootstrap.dynamicWorld.agents.find((a) => look.agents.some((s) => s.id === a.id) && !String(a.position?.spaceId).startsWith("agent-room:"));
    try {
      lite = await tryLite(on?.id ?? look.agents[0].id);
      broken.push(...lite.problems);
    } catch (err) {
      broken.push(`Lite's server: ${err.message}`);
    }
  }
  const fresh = known ? changes(known, look) : [];

  if (broken.length) {
    say(`\nLITE WOULD BREAK (${broken.length}):`);
    for (const b of broken) say(`- ${b}`);
  }
  if (fresh.length) {
    say(`\nNEW (${fresh.length}):`);
    for (const f of fresh) say(`- ${f}`);
  }
  if (!broken.length) say(`\nLite${lite?.version ? ` ${lite.version}` : ""} still understands the game.${fresh.length || !known ? "" : " Nothing changed."}`);
  if (!known) say("Nothing was known before: run with --accept to take today's game as the known one.");

  if (args.has("--save") || broken.length || fresh.length) {
    const dir = join(ROOT, stamp);
    // The maps as the game draws them: not read by Lite, so only for a full copy.
    for (const s of look.shared["static-world"]?.staticWorld?.spaces ?? []) {
      const d = s.basemap?.district;
      if (!d) continue;
      for (const name of [`map-${d}`, `map-${d}-district`]) {
        const r = await reader.read(`/assets/${name}.json`).catch(() => null);
        if (r?.type.includes("json")) break;
        reader.kept.delete(`/assets/${name}.json`);
      }
    }
    saveAnswers(dir, reader.kept);
    say(`\nA full copy is in ${dir}`);
  }
  if (args.has("--accept")) {
    writeFileSync(KNOWN, `${JSON.stringify(inBrief(look, known), null, 1)}\n`);
    say("Today's game is now the known one.");
  }
  end(broken.length ? 3 : fresh.length ? 2 : 0);
} catch (err) {
  const away = err instanceof Unreachable;
  say(away ? `\nThe game could not be reached: ${err.message}` : `\nThe check failed: ${err.stack ?? err}`);
  end(away ? 4 : 1);
}
