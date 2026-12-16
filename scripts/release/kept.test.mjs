// Tests for kept.mjs and manifest.mjs's newestIn: which kept manifest a rollback puts back.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { keptManifestsFor } from "./kept.mjs";
import { newestIn } from "./manifest.mjs";

const sha = (c) => c.repeat(64);
const win = (v) => ({ version: v, releasedAt: "2026-11-28T00:00:00Z", files: [{ kind: "nsis", file: `Midnight-City-Controller-Lite-Setup-${v}.exe`, size: 10, sha256: sha("a") }] });
const lin = (v) => ({
  version: v,
  releasedAt: "2026-11-28T00:00:00Z",
  files: [
    { kind: "deb", file: `Midnight-City-Controller-Lite-${v}-amd64.deb`, size: 10, sha256: sha("b") },
    { kind: "appimage", file: `Midnight-City-Controller-Lite-${v}-x86_64.AppImage`, size: 10, sha256: sha("c") },
  ],
});
/** A manifest 2 with the Windows release `w` at its top level and Linux `l` (or none). */
const v2 = (w, l) => ({
  version: w,
  file: `Midnight-City-Controller-Lite-Setup-${w}.exe`,
  size: 10,
  sha256: sha("a"),
  releasedAt: "2026-11-28T00:00:00Z",
  manifest: 2,
  platforms: { "windows-x64": win(w), ...(l ? { "linux-x64": lin(l) } : {}) },
});
const v1 = (w) => ({ version: w, file: `Midnight-City-Controller-Lite-Setup-${w}.exe`, size: 10, sha256: sha("a"), releasedAt: "2026-11-27T00:00:00Z" });

test("newestIn finds a Linux-only release under platforms, below an older Windows top level", () => {
  assert.equal(newestIn(v2("0.1.2", "0.1.3")), "0.1.3");
  assert.equal(newestIn(v2("0.1.4", "0.1.3")), "0.1.4");
  assert.equal(newestIn(v1("0.1.1")), "0.1.1");
  assert.equal(newestIn(v2("0.1.9", "0.1.10")), "0.1.10");
  assert.equal(newestIn(null), null);
  assert.equal(newestIn({ version: "nonsense" }), null);
});

// A history: 0.1.1 by hand (v1); 0.1.2 for both; 0.1.3 Linux only; 0.1.4 Windows only, with a remerge;
// then 0.1.9 and 0.1.10, which sort the wrong way as text.
const root = mkdtempSync(join(tmpdir(), "lite-kept-"));
const put = (folder, name, value) => {
  mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, folder, name), typeof value === "string" ? value : JSON.stringify(value));
};
put("0.1.2", "PUBLISHED.json", {});
put("0.1.2", "published-latest.json", v2("0.1.2", "0.1.2"));
put("0.1.2", "previous-latest.json", v1("0.1.1"));
put("0.1.2", "previous-latest.raw.json", v1("0.1.1"));
put("0.1.3", "PUBLISHED.json", {});
put("0.1.3", "published-latest.json", v2("0.1.2", "0.1.3"));
put("0.1.3", "previous-latest.json", v2("0.1.2", "0.1.2"));
put("0.1.3", "previous-latest.raw.json", v2("0.1.2", "0.1.2"));
put("0.1.4", "PUBLISHED.json", {});
put("0.1.4", "published-latest.json", v2("0.1.4", "0.1.3"));
put("0.1.4", "previous-latest.json", v2("0.1.2", "0.1.3"));
put("0.1.4", "previous-latest.raw.json", v2("0.1.2", "0.1.3"));
put("0.1.4", "previous-latest.remerge-200.json", v2("0.1.2", "0.1.3"));
put("0.1.4", "previous-latest.remerge-100.raw.json", v2("0.1.2", "0.1.3"));
put("0.1.4", "latest.before-remerge-100.json", v2("0.1.4", "0.1.3"));
put("0.1.9", "previous-latest.json", v2("0.1.8", "0.1.8"));
put("0.1.10", "previous-latest.json", v2("0.1.8", "0.1.8"));
put("0.1.10", "previous-latest.raw.json", "not json");
put("test", "previous-latest.json", v2("0.1.8", "0.1.8"));
test.after(() => rmSync(root, { recursive: true, force: true }));

const rel = (paths) => paths.map((p) => p.slice(root.length + 1).replace(/\\/g, "/"));

test("a Linux-only release is found by its own published manifest, older Windows top level and all", () => {
  assert.deepEqual(rel(keptManifestsFor(root, "0.1.3")), [
    "0.1.3/published-latest.json",
    "0.1.4/previous-latest.raw.json",
    "0.1.4/previous-latest.remerge-100.raw.json",
    "0.1.4/previous-latest.json",
    "0.1.4/previous-latest.remerge-200.json",
  ]);
});

test("a release the pipeline did not publish is found by what the next one kept, the bucket's copy first", () => {
  assert.deepEqual(rel(keptManifestsFor(root, "0.1.1")), ["0.1.2/previous-latest.raw.json", "0.1.2/previous-latest.json"]);
});

test("its own manifest comes before the copies later releases kept", () => {
  assert.deepEqual(rel(keptManifestsFor(root, "0.1.2")), ["0.1.2/published-latest.json", "0.1.3/previous-latest.raw.json", "0.1.3/previous-latest.json"]);
});

test("release folders go by version, not as text, and only real version folders count", () => {
  assert.deepEqual(rel(keptManifestsFor(root, "0.1.8")), ["0.1.9/previous-latest.json", "0.1.10/previous-latest.json"]);
});

test("nothing kept, nothing found", () => {
  assert.deepEqual(keptManifestsFor(root, "0.0.9"), []);
  assert.deepEqual(keptManifestsFor(join(root, "missing"), "0.1.1"), []);
});
