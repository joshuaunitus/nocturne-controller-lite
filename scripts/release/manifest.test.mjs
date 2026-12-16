// Tests for manifest.mjs, with Node's own runner: `npm test` in the project.
import assert from "node:assert/strict";
import test from "node:test";

import { buildManifest, manifestProblems, namesIn, previousFile } from "./manifest.mjs";

const sha = (c) => c.repeat(64);
const v1 = { version: "0.1.1", file: "Midnight-City-Controller-Lite-Setup-0.1.1.exe", size: 118486657, sha256: sha("a"), releasedAt: "2026-11-27T20:45:29.209Z", notes: "Built for the 27 November skill." };
const files012 = [
  { kind: "nsis", file: "Midnight-City-Controller-Lite-Setup-0.1.2.exe", size: 118500000, sha256: sha("b") },
  { kind: "deb", file: "Midnight-City-Controller-Lite-0.1.2-amd64.deb", size: 80000000, sha256: sha("c") },
  { kind: "appimage", file: "Midnight-City-Controller-Lite-0.1.2-x86_64.AppImage", size: 120000000, sha256: sha("d") },
];
const at = "2026-11-28T10:00:00.000Z";

test("a full release over a version 1 manifest", () => {
  const m = buildManifest({ version: "0.1.2", notes: "Linux.", releasedAt: at, files: files012, platforms: ["windows-x64", "linux-x64"], live: v1 });
  assert.deepEqual(manifestProblems(m), []);
  // The top level is the Windows release, for the apps already installed.
  assert.equal(m.version, "0.1.2");
  assert.equal(m.file, "Midnight-City-Controller-Lite-Setup-0.1.2.exe");
  assert.equal(m.size, 118500000);
  assert.equal(m.notes, "Linux.");
  assert.equal(m.manifest, 2);
  assert.deepEqual(Object.keys(m.platforms), ["windows-x64", "linux-x64"]);
  assert.deepEqual(m.platforms["linux-x64"].files.map((f) => f.kind), ["deb", "appimage"]);
});

test("a Windows-only hotfix keeps the Linux release listed", () => {
  const live = buildManifest({ version: "0.1.2", notes: "Linux.", releasedAt: at, files: files012, platforms: ["windows-x64", "linux-x64"], live: v1 });
  const hotfix = [{ kind: "nsis", file: "Midnight-City-Controller-Lite-Setup-0.1.3.exe", size: 118600000, sha256: sha("e") }];
  const m = buildManifest({ version: "0.1.3", notes: "A Windows fix.", releasedAt: at, files: hotfix, platforms: ["windows-x64"], live });
  assert.deepEqual(manifestProblems(m), []);
  assert.equal(m.version, "0.1.3");
  assert.equal(m.platforms["linux-x64"].version, "0.1.2");
  assert.equal(m.notes, "A Windows fix.");
});

test("a Linux-only release keeps the Windows top level and its notes", () => {
  const live = buildManifest({ version: "0.1.2", notes: "Linux.", releasedAt: at, files: files012, platforms: ["windows-x64", "linux-x64"], live: v1 });
  const linux = files012.slice(1).map((f) => ({ ...f, file: f.file.replace("0.1.2", "0.1.3"), sha256: sha("f") }));
  const m = buildManifest({ version: "0.1.3", notes: "A Linux fix.", releasedAt: at, files: linux, platforms: ["linux-x64"], live });
  assert.deepEqual(manifestProblems(m), []);
  assert.equal(m.version, "0.1.2");
  assert.equal(m.notes, "Linux.");
  assert.equal(m.platforms["linux-x64"].version, "0.1.3");
});

test("a release with no Windows installer anywhere is refused", () => {
  assert.throws(() => buildManifest({ version: "0.1.2", notes: "x", releasedAt: at, files: files012.slice(1), platforms: ["linux-x64"], live: null }), /no Windows release/);
});

test("a platform with no files is refused", () => {
  assert.throws(() => buildManifest({ version: "0.1.2", notes: "x", releasedAt: at, files: files012.slice(0, 1), platforms: ["windows-x64", "linux-x64"], live: v1 }), /No files for linux-x64/);
});

test("manifestProblems finds what the site would refuse", () => {
  const good = buildManifest({ version: "0.1.2", notes: "Linux.", releasedAt: at, files: files012, platforms: ["windows-x64", "linux-x64"], live: v1 });
  const broken = structuredClone(good);
  broken.platforms["linux-x64"].files[1].file = "Midnight City.AppImage";
  broken.platforms["linux-x64"].files[0].sha256 = "nope";
  broken.size = 1;
  const problems = manifestProblems(broken);
  assert.ok(problems.some((p) => p.includes("bad file name")));
  assert.ok(problems.some((p) => p.includes("bad sha256")));
  assert.ok(problems.some((p) => p.includes("does not mirror")));
  assert.deepEqual(manifestProblems({ ...good, version: "0.1.2-beta.1" }).length > 0, true);
});

test("namesIn lists every published name", () => {
  const m = buildManifest({ version: "0.1.2", notes: "Linux.", releasedAt: at, files: files012, platforms: ["windows-x64", "linux-x64"], live: v1 });
  assert.deepEqual([...namesIn(m)].sort(), files012.map((f) => f.file).sort());
  assert.deepEqual([...namesIn(v1)], [v1.file]);
});

test("previousFile finds the last release of each kind", () => {
  assert.equal(previousFile(v1, "nsis").size, 118486657);
  assert.equal(previousFile(v1, "deb"), null);
  const m = buildManifest({ version: "0.1.2", notes: "Linux.", releasedAt: at, files: files012, platforms: ["windows-x64", "linux-x64"], live: v1 });
  assert.equal(previousFile(m, "appimage").size, 120000000);
});
