// npm run release:publish -- --confirm <version> [--dir <release folder>] [--remerge]
//
// Puts a built and checked release on the download page. Only ever run with
// the owner's yes for this release: --confirm must name the version.
//
// Before anything is uploaded it checks that:
// - release:check passed for exactly these files (CHECKS.json), and the files
//   are still the ones checked (hashed again); the release scripts here are
//   the release commit's own;
// - the download site can serve every kind of file in the release — its
//   responses carry SITE_MARKER — so a 404 really means "not there yet";
// - the live manifest is still the one the check merged this release into.
//
// Then, in this order, so no reader ever points at a file that is not there:
// 1. the manifest is kept as it is now, both as the site serves it
//    (previous-latest.json) and as the bucket holds it (previous-latest.raw.json);
// 2. each new file is uploaded — refused if its name is already published —
//    and read back through the site: size, ETag equal to its MD5 (a whole,
//    single-part upload) and a ranged request;
// 3. latest.json goes up last, and what the site serves is compared, entry
//    by entry, with what was uploaded; the download page must show it.
// It ends by keeping the manifest it uploaded (published-latest.json, which
// release:rollback puts back), writing PUBLISHED.json and tagging the commit
// v<version> (locally).
//
// Progress is kept in PUBLISHING.json as it goes: each file's name before its
// upload starts, and again once it has been read back. Run again after an
// interruption, it carries on: a file of this publish's that is already
// served whole is not uploaded again, only read back; a manifest already up
// is confirmed, not replaced. If the live manifest changed in between (a
// rollback, a site update), it stops and says what changed; with --remerge
// it then merges this release into the manifest live now, checked by the
// same rules again.
import { copyFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { RELEASES, ROOT, agreedVersion, fail, git, hashFile, readJson, run, scriptsDifferFrom, step, writeJson } from "./common.mjs";
import { buildManifest, manifestProblems, namesIn, newestIn } from "./manifest.mjs";
import { SITE_MARKER, downloadPage, headFile, liveManifest, rangeCheck, saveBucketManifest, siteForm, siteRules, uploadToBucket } from "./site.mjs";
import { newer } from "../../desktop/helpers.cjs";

const args = process.argv.slice(2);
const confirmAt = args.indexOf("--confirm");
const confirmed = confirmAt >= 0 ? args[confirmAt + 1] : null;
const dirAt = args.indexOf("--dir");
const remerge = args.includes("--remerge");
const version = confirmed ?? agreedVersion();
const dir = dirAt >= 0 ? args[dirAt + 1] : join(RELEASES, version);
const why = (err) => (err instanceof Error ? err.message : String(err));

if (!confirmed) fail(`Publishing needs the owner's yes for this release: npm run release:publish -- --confirm ${version}`);
if (!existsSync(join(dir, "BUILD-INFO.json"))) fail(`No build of ${version} in ${dir}.`);
const build = readJson(join(dir, "BUILD-INFO.json"));
if (build.version !== confirmed) fail(`The build in ${dir} is ${build.version}, not ${confirmed}.`);
if (build.test) fail("A --test build is never published.");
if (existsSync(join(dir, "PUBLISHED.json"))) fail(`${version} is already published (${join(dir, "PUBLISHED.json")}).`);
const differ = scriptsDifferFrom(build.commit);
if (differ.length) fail(`The release scripts here differ from ${version}'s commit ${build.commit.slice(0, 12)}:\n  ${differ.join("\n  ")}\nPublish it with its own: set those changes aside first.`);

const progressFile = join(dir, "PUBLISHING.json");
const resuming = existsSync(progressFile);
const progress = resuming ? readJson(progressFile) : { version, startedAt: new Date().toISOString(), attempted: [], uploaded: [], manifestUploaded: false };
progress.attempted ??= [];
const save = () => writeJson(progressFile, progress);

step(resuming ? `Carrying on with the publish begun ${progress.startedAt}` : "The checks");
if (!existsSync(join(dir, "CHECKS.json"))) fail("release:check has not passed for this build. Run it first.");
const checks = readJson(join(dir, "CHECKS.json"));
if (!checks.passed) fail("release:check did not pass for this build.");
let manifest = readJson(join(dir, "latest.json"));
/** @type {{ kind: string, file: string, path: string, size: number, sha256: string, md5: string }[]} */
const uploads = checks.files;
console.log(`  passed ${checks.checkedAt}: ${uploads.map((f) => f.file).join(", ")}`);
for (const f of uploads) {
  const [sha256, md5] = [await hashFile(f.path, "sha256"), await hashFile(f.path, "md5")];
  if (sha256 !== f.sha256 || md5 !== f.md5) fail(`${f.file} has changed since it was checked. Run release:check again.`);
}
console.log("  every file is still the one checked");

step("The download site");
const fields = (m) => JSON.stringify({ version: m?.version, file: m?.file, size: m?.size, sha256: m?.sha256, platforms: m?.platforms });

/** What differs between two manifests, a line per entry. */
function describeChange(before, after) {
  const lines = [];
  if (before?.version !== after?.version) lines.push(`top level (Windows): ${before?.version ?? "none"} → ${after?.version ?? "none"}`);
  for (const key of new Set([...Object.keys(before?.platforms ?? {}), ...Object.keys(after?.platforms ?? {})])) {
    const [a, b] = [before?.platforms?.[key], after?.platforms?.[key]];
    if (JSON.stringify(a) !== JSON.stringify(b)) lines.push(`${key}: ${a?.version ?? "none"} → ${b?.version ?? "none"}${a?.version === b?.version ? " (same version, other fields)" : ""}`);
  }
  return lines.length ? lines : ["other fields (notes, dates)"];
}

/** This release merged into `live` again, checked by the same rules as release:check. */
async function mergeAgain(live) {
  const own = build.platforms.map((p) => manifest.platforms?.[p]);
  if (own.some((e) => !e)) fail("latest.json beside the release does not list every system of this release.");
  // Never over a newer release that went up meanwhile.
  for (const p of build.platforms) {
    const there = live?.platforms?.[p]?.version ?? (p === "windows-x64" ? live?.version : undefined);
    if (there === version) fail(`The live manifest already lists ${p} ${version}, in a form other than this release's: look at what the site serves before going on.`);
    if (there && !newer(version, there)) fail(`The live manifest now has ${p} ${there}, which ${version} is not above. Merging would take it back; this release is overtaken.`);
  }
  const next = buildManifest({
    version,
    notes: manifest.version === version ? manifest.notes : undefined,
    releasedAt: own[0].releasedAt,
    files: uploads.map(({ kind, file, size, sha256 }) => ({ kind, file, size, sha256 })),
    platforms: build.platforms,
    live,
  });
  const site = await siteRules(next);
  const dropped = Object.keys(next.platforms).filter((p) => !site.kept.includes(p));
  // A system the earlier merge listed and this one does not: the served manifest left it out (a file the site could
  // not find, or not find then), and merging would drop it for good.
  const lost = Object.keys(manifest.platforms ?? {}).filter((p) => !next.platforms[p]);
  const problems = [
    ...manifestProblems(next),
    ...(site.ok ? [] : site.problems),
    ...dropped.map((p) => `the site would drop ${p}`),
    ...lost.map((p) => `${p} would go: the manifest live now does not list it (look at the site before going on)`),
  ];
  if (problems.length) fail(`Merged into the manifest live now, this release would not pass:\n  ${problems.join("\n  ")}`);
  // The manifest this publish now replaces, kept as the first one was (rollback looks for both) — and it must be
  // the whole of the bucket's, as at the start: a file the site leaves out would be lost to the merge.
  const stamp = Date.now();
  const raw = saveBucketManifest(join(dir, `previous-latest.remerge-${stamp}.raw.json`));
  if (!raw.ok) fail(`Couldn't keep a copy of the bucket's latest.json before merging again, so nothing changed:\n  ${raw.why}`);
  if (!raw.json || fields(await siteForm(raw.json)) !== fields(live)) {
    fail(`The bucket's latest.json (kept as previous-latest.remerge-${stamp}.raw.json) is not what the site serves: the site is leaving\nsomething out. Nothing changed; put that right, then run release:publish again with --remerge.`);
  }
  writeJson(join(dir, `previous-latest.remerge-${stamp}.json`), live);
  const kept = join(dir, `latest.before-remerge-${stamp}.json`);
  copyFileSync(join(dir, "latest.json"), kept);
  writeJson(join(dir, "latest.json"), next);
  progress.liveAtMerge = live;
  progress.rawKept = `previous-latest.remerge-${stamp}.raw.json`;
  save();
  console.log(`  merged again into the manifest live now (the earlier merge is kept as ${kept}):`);
  for (const [p, e] of Object.entries(next.platforms)) console.log(`    ${p}: ${e.version}`);
  return next;
}

const live = await liveManifest();
/** The manifest this release replaces: the one it was merged into last. */
const replaced = () => progress.liveAtMerge ?? checks.liveAtCheck;
// What the site will serve from latest.json, the form every comparison uses.
let expected = await siteForm(manifest);
if (!expected) fail("The download site's rules would serve nothing from the latest.json beside the release. Run release:check again.");
let manifestIsUp = fields(live) === fields(expected);
if (!manifestIsUp && JSON.stringify(live) !== JSON.stringify(replaced())) {
  const what = describeChange(replaced(), live).join("\n  ");
  if (!resuming) fail(`The live manifest has changed since release:check merged this release into it:\n  ${what}\nRun release:check again.`);
  if (!remerge) {
    fail(
      `The live manifest has changed since this release was merged into it:\n  ${what}\n` +
        "This publish is part-way (PUBLISHING.json), so release:check will not run on it again. To merge this\n" +
        `release into the manifest live now, checked by the same rules again:\n  npm run release:publish -- --confirm ${version} --remerge`,
    );
  }
  manifest = await mergeAgain(live);
  expected = await siteForm(manifest);
  manifestIsUp = false;
}
const published = manifestIsUp ? new Set() : namesIn(live);
/** Read back whole before: nothing left to do. */
const doneBefore = new Set();
/** Uploaded before but never read back, and served whole now: read back only. */
const upNotReadBack = new Set();
for (const f of uploads) {
  if (published.has(f.file)) fail(`${f.file} is already published. A name is never reused; bump the version.`);
  const head = await headFile(f.file);
  if (!head.marker) {
    fail(`The download site does not mark its answer for ${f.file} (no ${SITE_MARKER} header): it cannot serve this kind of file yet. Deploy the download page's update first.`);
  }
  if (head.status === 200) {
    // Only this publish's own upload may already be there.
    const ours = resuming && (progress.uploaded.includes(f.file) || progress.attempted.includes(f.file));
    if (!ours) fail(`${f.file} already answers 200 on the site. A name is never reused.`);
    const whole = head.size === f.size && head.etag === f.md5;
    if (whole) (progress.uploaded.includes(f.file) ? doneBefore : upNotReadBack).add(f.file);
    else if (progress.uploaded.includes(f.file)) fail(`${f.file} was read back whole before, and is served now as ${head.size} bytes with ETag ${head.etag}. Something has changed it; look before going on.`);
    // Otherwise an upload of this publish's that was cut short, or is not the file: uploaded again.
  } else if (head.status !== 404) {
    fail(`${f.file} answers ${head.status} on the site; expected 404 (not there yet).`);
  }
}
console.log(
  `  the site can serve all ${uploads.length} files${doneBefore.size + upNotReadBack.size ? `; ${doneBefore.size + upNotReadBack.size} already up from before` : ", and none of their names is taken"}`,
);

if (!resuming) {
  writeJson(join(dir, "previous-latest.json"), live);
  const raw = saveBucketManifest(join(dir, "previous-latest.raw.json"));
  if (!raw.ok) fail(`Couldn't keep a copy of the bucket's latest.json before replacing it, so nothing was uploaded:\n  ${raw.why}`);
  console.log(`  kept the manifest as it is: as served (previous-latest.json) and as the bucket holds it (previous-latest.raw.json${raw.json ? "" : ", which is not JSON"})`);
  // The release was merged into what the site serves. If that is not the whole of the bucket's manifest — the site
  // leaves out a file it cannot find, or the wrong size, or not find just then — the merge carries the gap forward
  // and the next manifest loses that file for good. Stopped here, before anything is uploaded (no PUBLISHING.json yet).
  if (!raw.json || fields(await siteForm(raw.json)) !== fields(live)) {
    fail(
      "The bucket's latest.json is not what the site serves (kept beside the release as previous-latest.raw.json and\n" +
        "previous-latest.json): the site is leaving something out, a file it cannot find or of the wrong size. Nothing was\n" +
        "uploaded. Find out why and put it right, then run release:check and release:publish again.",
    );
  }
  progress.rawKept = "previous-latest.raw.json";
  save();
}

step("Upload the files");
const contentTypes = { nsis: "application/octet-stream", deb: "application/octet-stream", appimage: "application/octet-stream" };
for (const f of uploads) {
  console.log(`\n  ${f.file} (${(f.size / 1048576).toFixed(1)} MB)`);
  if (doneBefore.has(f.file)) {
    console.log("  ✓ already up and read back (from before)");
    continue;
  }
  if (upNotReadBack.has(f.file)) {
    console.log("  already up, whole (from before): reading it back");
  } else {
    if (!progress.attempted.includes(f.file)) {
      progress.attempted.push(f.file);
      save();
    }
    try {
      uploadToBucket(f.file, f.path, contentTypes[f.kind]);
    } catch (err) {
      fail(`The upload of ${f.file} failed: ${why(err)}\nRun release:publish again; it carries on from here.`);
    }
  }
  let readBack;
  try {
    readBack = { head: await headFile(f.file), range: await rangeCheck(f.file) };
  } catch (err) {
    fail(`${f.file} is uploaded, but reading it back failed: ${why(err)}\nRun release:publish again to read it back and carry on.`);
  }
  const { head, range } = readBack;
  if (head.status !== 200) fail(`${f.file} answers ${head.status} after its upload. Run release:publish again to look again (or upload it again).`);
  if (head.size !== f.size) fail(`${f.file} is served as ${head.size} bytes, not ${f.size}. Run release:publish again to upload it again.`);
  if (head.etag !== f.md5) fail(`${f.file}'s ETag is ${head.etag}, not its MD5 ${f.md5}: the upload is not the file. Run release:publish again to upload it again.`);
  if (range.status !== 206 || range.contentRange !== `bytes 0-0/${f.size}` || range.bytes !== 1) {
    fail(`${f.file}: a ranged request got ${range.status} ${range.contentRange} (${range.bytes} bytes).`);
  }
  progress.uploaded.push(f.file);
  save();
  console.log(`  ✓ served whole: ${f.size} bytes, MD5 ${f.md5}, ranges work`);
}

step("Upload the manifest");
if (manifestIsUp) console.log("  already up (from before)");
else {
  // The bucket's own copy, kept before the first upload (or again at a remerge): a system it lists that this
  // manifest does not would go for good — the site served this release a manifest with that system left out (a file
  // it could not find, or not find then) when the release was merged into it.
  let rawForm = null;
  try {
    rawForm = await siteForm(readJson(join(dir, progress.rawKept ?? "previous-latest.raw.json")));
  } catch {
    // Not JSON, or not kept: nothing to hold this against.
  }
  // A system this release does not cover goes up exactly as the bucket has it, every file included.
  const lost = Object.keys(rawForm?.platforms ?? {}).filter(
    (p) => !expected.platforms?.[p] || (!build.platforms.includes(p) && JSON.stringify(expected.platforms[p]) !== JSON.stringify(rawForm.platforms[p])),
  );
  if (lost.length) {
    fail(
      `The bucket's latest.json lists ${lost.join(", ")} in full, and this release's manifest would drop ${lost.length > 1 ? "them" : "it"} or a file of ${lost.length > 1 ? "theirs" : "its"}: the site left something out when\n` +
        "the release was merged. Find out why (a file missing or the wrong size) before the manifest goes up. The files are\n" +
        "up and nothing points at them yet; run release:publish again once the site serves the whole manifest (--remerge if it asks).",
    );
  }
  try {
    uploadToBucket("latest.json", join(dir, "latest.json"), "application/json");
  } catch (err) {
    fail(`The manifest's upload failed: ${why(err)}\nThe files are up and nothing points at them yet. Run release:publish again to carry on.`);
  }
}
progress.manifestUploaded = true;
save();
const served = await liveManifest({ allowNone: true });
if (fields(served) !== fields(expected)) {
  writeJson(join(dir, "served-latest.json"), served);
  fail(
    `The site serves a manifest different from the one uploaded (saved as served-latest.json beside the release).\n` +
      `The files are up; nothing points at anything missing. Compare the two, then fix the site or roll back:\n` +
      `  npm run release:rollback -- ${newestIn(replaced()) ?? "<version>"} --confirm`,
  );
}
const page = await downloadPage();
const missing = uploads.map((f) => f.file).filter((name) => !page.text.includes(name));
if (page.status !== 200 || !page.text.includes(version) || missing.length) {
  console.warn(`\n  !! The download page (HTTP ${page.status}) does not show ${missing.length ? missing.join(", ") : version} yet. The manifest is live; check the page.`);
}

step("Record");
copyFileSync(join(dir, "latest.json"), join(dir, "published-latest.json"));
writeJson(join(dir, "PUBLISHED.json"), { version, publishedAt: new Date().toISOString(), commit: build.commit, files: uploads.map(({ kind, file, size, sha256 }) => ({ kind, file, size, sha256 })) });
rmSync(progressFile, { force: true });
const tag = `v${version}`;
if (git(["tag", "--list", tag])) console.log(`  ${tag} is already tagged`);
else run("git", ["-C", ROOT, "tag", "-a", tag, build.commit, "-m", `Controller Lite ${version}`, "-m", readFileSync(join(dir, "SHA256SUMS"), "utf8")]);
console.log(`\nPublished ${version}: ${uploads.length} files and the manifest. Tagged ${tag} at ${build.commit.slice(0, 12)} (local).`);
