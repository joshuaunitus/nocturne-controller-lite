// The manifests release folders keep, and which of them can put an earlier
// release back (release:rollback). Reads only the release folders.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { PLAIN_VERSION } from "./common.mjs";
import { newestIn } from "./manifest.mjs";
import { newer } from "../../desktop/helpers.cjs";

/** A kept manifest file's name: what a publish saves before it replaces the live one, at its start or at a remerge. */
export const KEPT_NAME = /^previous-latest(\.remerge-\d+)?(\.raw)?\.json$/;

function readable(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Every kept manifest that was live while `target` was the newest release,
 * best first:
 * - <target>/published-latest.json, if this pipeline published the target —
 *   exactly what it put up (for a Linux-only release its top level is an
 *   older Windows release, which is right);
 * - then, from each release folder above the target, nearest first, the
 *   manifests it kept as it replaced the live one — the bucket's own copy
 *   (…raw.json) before the one the site served, the first replaced before any
 *   at a later remerge — whose newest version is the target.
 * @param {string} releases the release folders' root
 * @param {string} target x.y.z
 * @returns {string[]} paths
 */
export function keptManifestsFor(releases, target) {
  const found = [];
  const own = join(releases, target, "published-latest.json");
  if (existsSync(join(releases, target, "PUBLISHED.json")) && existsSync(own)) found.push(own);
  const folders = (existsSync(releases) ? readdirSync(releases) : [])
    .filter((n) => PLAIN_VERSION.test(n) && newer(n, target))
    .sort((a, b) => (newer(a, b) ? 1 : newer(b, a) ? -1 : 0));
  for (const name of folders) {
    const kept = readdirSync(join(releases, name)).filter((f) => KEPT_NAME.test(f));
    const raw = (f) => (f.endsWith(".raw.json") ? 0 : 1);
    const stamp = (f) => Number(/\.remerge-(\d+)/.exec(f)?.[1] ?? 0);
    kept.sort((a, b) => raw(a) - raw(b) || stamp(a) - stamp(b));
    for (const f of kept) {
      const path = join(releases, name, f);
      if (newestIn(readable(path)) === target) found.push(path);
    }
  }
  return found;
}
