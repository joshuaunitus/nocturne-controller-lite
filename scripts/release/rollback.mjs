// npm run release:rollback -- <version> --confirm
//
// Points the download page back at an earlier release: the manifest that was
// live while <version> was the newest release — the one it published itself,
// or one a later release kept as it replaced it — is put up again as
// latest.json. Only ever run with the owner's yes.
//
// It first checks that every file that manifest names is still served whole
// (size), so the page never points at something missing. It deletes nothing:
// the newer files stay in the bucket, unlisted. Apps already updated to the
// newer version stay on it — the update check only ever looks upward — so a
// fix for them ships as a version above the bad one.
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { PLAIN_VERSION, RELEASES, fail, readJson, step, writeJson } from "./common.mjs";
import { keptManifestsFor } from "./kept.mjs";
import { manifestProblems, newestIn } from "./manifest.mjs";
import { headFile, liveManifest, saveBucketManifest, siteForm, uploadToBucket } from "./site.mjs";

const args = process.argv.slice(2);
const target = args.find((a) => PLAIN_VERSION.test(a));
if (!target) fail("Usage: npm run release:rollback -- <version> --confirm");
if (!args.includes("--confirm")) fail(`Rolling back changes what everyone downloads; it needs the owner's yes: npm run release:rollback -- ${target} --confirm`);

const readable = (file) => {
  try {
    return readJson(file);
  } catch {
    return null;
  }
};
/** A kept manifest that can go up again: passing the pipeline's rules if it is a version 2, and served by the site at all. */
async function goesUp(m) {
  if (!m || typeof m !== "object") return false;
  if (m.manifest === 2 && manifestProblems(m).length) return false;
  return (await siteForm(m)) !== null;
}

step(`The manifest of ${target}`);
// Best first: the one <target> published, else those later releases kept as they replaced it (kept.mjs).
const candidates = keptManifestsFor(RELEASES, target);
if (!candidates.length) fail(`No manifest for ${target} is kept under ${RELEASES}.`);

let manifest = null;
let source = "";
for (const path of candidates) {
  const m = readable(path);
  if (!(await goesUp(m))) {
    console.log(`  skipped ${path}: it does not pass the site's rules`);
    continue;
  }
  step(`Its files are still there (${path})`);
  // The files the site will offer from it: what its rules keep, not every line written.
  const form = await siteForm(m);
  const files = [{ file: form.file, size: form.size }, ...Object.values(form.platforms ?? {}).flatMap((p) => p.files)].filter((f, i, all) => all.findIndex((g) => g.file === f.file) === i);
  let missing = null;
  for (const f of files) {
    const head = await headFile(f.file);
    if (head.status !== 200 || head.size !== f.size) {
      missing = `${f.file} answers ${head.status} with ${head.size} bytes (expected ${f.size})`;
      break;
    }
    console.log(`  ✓ ${f.file}`);
  }
  if (missing) {
    console.log(`  skipped: ${missing}`);
    continue;
  }
  manifest = m;
  source = path;
  break;
}
if (!manifest) fail(`No kept manifest of ${target} has all its files still served; not rolling back to a page that points at something missing.`);
console.log(`\n  rolling back to ${source}`);

step("Put it up");
// What it replaces, kept twice: as served, and exactly as the bucket holds it.
const before = await liveManifest({ allowNone: true });
mkdirSync(join(RELEASES, target), { recursive: true });
const stamp = `rolled-back-from-${newestIn(before) ?? "none"}-${Date.now()}`;
const saved = join(RELEASES, target, `${stamp}.json`);
writeJson(saved, before);
const raw = saveBucketManifest(join(RELEASES, target, `${stamp}.raw.json`));
if (!raw.ok && !raw.missing) fail(`Couldn't keep a copy of the bucket's latest.json before replacing it, so nothing was changed:\n  ${raw.why}`);
if (raw.missing) console.log("  the bucket has no latest.json now: nothing to keep");
uploadToBucket("latest.json", source, "application/json");
const now = await liveManifest({ allowNone: true });
const expected = await siteForm(manifest);
// Every entry, not just the top level (which a Linux-only rollback leaves as it was), as the site serves them.
const fields = (m) => JSON.stringify({ version: m?.version, file: m?.file, size: m?.size, sha256: m?.sha256, platforms: m?.platforms ?? null });
if (fields(now) !== fields(expected)) fail(`The site does not serve the manifest just put up (it lists ${newestIn(now) ?? "nothing"}). The replaced one is kept as ${saved}${raw.ok ? ` and ${stamp}.raw.json` : ""}.`);
console.log(`\nThe download page offers ${newestIn(manifest)} again (the manifest it replaced is kept as ${saved}${raw.ok ? ", and as the bucket held it beside that" : ""}).`);
