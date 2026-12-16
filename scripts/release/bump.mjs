// npm run release:bump -- <version> --notes "What changed, in a line or a few" [--trailer "Key: value"]… [--no-commit]
//
// Starts a release: sets the new version in all six places it is written
// (both package.json files, and in each lockfile its own version and its root
// package's), puts the notes at the top of CHANGELOG.md — the download page
// and the apps' update notice show them — checks that nothing else changed,
// runs typecheck, lint and tests, and commits "Release <version>" to main.
//
// It refuses to run on a branch other than main, in a tree with changes of any
// kind, or for a version not above both the one live on the download page and
// the last release tag — a published version is never reused.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

import { MANIFEST_URL, PLAIN_VERSION, ROOT, agreedVersion, capture, changedPaths, dirtyFiles, fail, git, npm, run, step } from "./common.mjs";
import { liveManifest } from "./site.mjs";
import { newer } from "../../desktop/helpers.cjs";

const args = process.argv.slice(2);
const version = args.find((a) => !a.startsWith("--") && PLAIN_VERSION.test(a));
const notesAt = args.indexOf("--notes");
const notes = notesAt >= 0 ? String(args[notesAt + 1] ?? "").trim() : "";
const trailers = args.flatMap((a, i) => (a === "--trailer" && args[i + 1] ? [args[i + 1]] : []));
const commit = !args.includes("--no-commit");

if (!version) fail('Usage: npm run release:bump -- <x.y.z> --notes "What changed"');
if (!notes) fail("Every release says what changed: --notes \"…\" (shown on the download page and in the update notice).");
if (notes.length > 1000) fail(`The notes are ${notes.length} characters; the download page takes at most 1,000.`);
// eslint-disable-next-line no-control-regex
if (/[\u0000-\u0008\u000b-\u001f]/.test(notes)) fail("The notes hold control characters.");

step("Where things stand");
const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
if (branch !== "main") fail(`Releases are made on main; this is ${branch}.`);
const dirty = dirtyFiles();
if (dirty.length) fail(`The tree has changes. A release starts from a clean main:\n  ${dirty.slice(0, 15).join("\n  ")}`);
const ident = git(["var", "GIT_AUTHOR_IDENT"]);
if (commit && !/@midnightcity\.directory>/.test(ident)) fail(`Releases are committed under the project's public address, never a personal one; git would use: ${ident.replace(/>.*/, ">")}`);

const current = agreedVersion();
if (!newer(version, current)) fail(`${version} is not above the version in the tree, ${current}.`);

const tags = git(["tag", "--list", "v*"]).split("\n").map((t) => t.replace(/^v/, "")).filter((t) => PLAIN_VERSION.test(t));
const lastTag = tags.reduce((max, t) => (!max || newer(t, max) ? t : max), "");
if (lastTag && !newer(version, lastTag)) fail(`${version} is not above the last release tag, v${lastTag}.`);

let live = null;
try {
  // A 404 stops the bump too: a release is published, so the site cannot read its manifest (site.mjs says more).
  live = await liveManifest();
} catch (err) {
  fail(`Couldn't read the live manifest (${MANIFEST_URL}): ${err instanceof Error ? err.message : err}`);
}
const liveVersions = [live?.version, ...Object.values(live?.platforms ?? {}).map((p) => p?.version)].filter((v) => typeof v === "string" && PLAIN_VERSION.test(v));
for (const v of liveVersions) if (!newer(version, v)) fail(`${version} is not above ${v}, which is live on the download page.`);
console.log(`  ${current} → ${version} (last tag ${lastTag ? `v${lastTag}` : "none"}, live ${liveVersions.join(", ") || "none"})`);

step("Version fields");
function setJson(file, edit) {
  const path = join(ROOT, file);
  const text = readFileSync(path, "utf8");
  const data = JSON.parse(text);
  edit(data);
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}
setJson("package.json", (d) => (d.version = version));
setJson("desktop/package.json", (d) => (d.version = version));
for (const lock of ["package-lock.json", "desktop/package-lock.json"]) {
  setJson(lock, (d) => {
    d.version = version;
    d.packages[""].version = version;
  });
}
if (agreedVersion() !== version) fail("The version fields did not all take the new version.");

step("CHANGELOG.md");
const changelog = join(ROOT, "CHANGELOG.md");
const header = "# Changelog\n\nWhat changed in each release of Controller Lite. The newest is first; its notes are what the download page shows.\n";
const before = existsSync(changelog) ? readFileSync(changelog, "utf8") : header;
if (before.includes(`## ${version} `)) fail(`CHANGELOG.md already has a ${version} section.`);
const today = new Date().toISOString().slice(0, 10);
const section = `## ${version} — ${today}\n\n${notes}\n`;
const at = before.indexOf("\n## ");
writeFileSync(changelog, at < 0 ? `${before.trimEnd()}\n\n${section}` : `${before.slice(0, at + 1)}${section}\n${before.slice(at + 1)}`);

step("Nothing else changed");
const expected = new Set(["package.json", "package-lock.json", "desktop/package.json", "desktop/package-lock.json", "CHANGELOG.md"]);
const unexpected = changedPaths().filter((f) => !expected.has(f));
if (unexpected.length) fail(`The bump changed files it should not have:\n  ${unexpected.join("\n  ")}`);
const numstat = git(["diff", "--numstat", "--", "package.json", "package-lock.json", "desktop/package.json", "desktop/package-lock.json"]);
for (const line of numstat.split("\n").filter(Boolean)) {
  const [added, removed, file] = line.split("\t");
  const most = file.endsWith("package-lock.json") ? 2 : 1;
  if (Number(added) > most || Number(removed) > most) fail(`${file} changed by +${added}/-${removed} lines; a version bump changes ${most}.`);
}

step("Typecheck, lint, tests");
npm(["run", "typecheck"], { cwd: ROOT });
npm(["run", "lint"], { cwd: ROOT });
npm(["test"], { cwd: ROOT });
npm(["run", "desktop:typecheck"], { cwd: ROOT });

if (!commit) {
  console.log(`\nVersion ${version} is set; nothing committed (--no-commit).`);
  process.exit(0);
}
step("Commit");
run("git", ["-C", ROOT, "add", "--", ...expected]);
// Trailers go together in the last paragraph, where git reads them.
run("git", ["-C", ROOT, "commit", "-m", `Release ${version}`, "-m", notes, ...(trailers.length ? ["-m", trailers.join("\n")] : [])]);
console.log(`\nCommitted ${capture("git", ["-C", ROOT, "rev-parse", "--short", "HEAD"])}: Release ${version}. Next: npm run release:build`);
