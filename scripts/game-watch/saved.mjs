// A saved game: every answer of one run, in one file, and the world's map
// files beside it. replay.mjs serves one again.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

const FILE = "answers.json.gz";

export function saveAnswers(dir, kept) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, FILE), gzipSync(JSON.stringify(Object.fromEntries(kept))));
}

export function loadAnswers(dir) {
  if (!existsSync(join(dir, FILE))) throw new Error(`No saved game in ${dir}.`);
  return new Map(Object.entries(JSON.parse(gunzipSync(readFileSync(join(dir, FILE))).toString("utf8"))));
}
