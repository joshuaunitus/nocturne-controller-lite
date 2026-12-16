// Stages the built server for the desktop app: desktop/.stage/server.
//
// Run after `next build` (the root `desktop:*` scripts and the release
// pipeline do both). It takes the standalone server Next wrote to
// .next/standalone, adds the two folders Next leaves out of it on purpose —
// .next/static and public, which a CDN would serve elsewhere — keeps only what
// the server needs, and checks what is about to ship to other people's
// computers. One stage is packaged for every system (the release pipeline
// builds it once, on Linux, and packs that same server for Windows too), so:
//
// - Only the server. The instrumentation hook's trace takes the whole project
//   under Turbopack, deaf to the excludes in next.config.ts (see
//   scripts/standalone-without-data.mjs): src/, scripts/, the README and
//   CLAUDE.md, the Dockerfile — and desktop/, whose dist once carried every
//   installer built so far into the next one (the first build of 0.1.1: 425
//   MB, past what Wrangler uploads). The stage keeps .next, node_modules,
//   public, server.js, package.json and LICENSE at its top, and nothing else.
// - No env file. Next copies .env and .env.production into the standalone
//   folder when they exist at build time, and a developer's .env can hold
//   MCITY_API_TOKENS: wallet-grade keys that would reach every installer.
//   They are deleted here, loudly.
// - No .data. The postbuild step already removes the copy tracing makes; a
//   stage holding one would ship somebody's keys and logs, so it stops here.
// - No links. A symlink or a junction (Windows) points outside the folder and
//   does not survive being installed somewhere else.
// - No sharp. Next traces its image optimiser in, native binary and all, but
//   nothing here uses next/image; dropping it saves about ten megabytes.
// - No programs. Native code — a .node addon, a .dll, a Linux .so, an
//   installer — is right for one system at most, so any is refused, found by
//   its first bytes (ELF, PE, Mach-O) as well as by its name.
//
// It ends by writing desktop/.stage/stage-info.json: the version, the system
// and commit it was built from, the file count, which the packer checks again
// after copying, a hash of every file's content, which the release pipeline
// checks after moving the stage between systems, and the longest path, which
// must stay well clear of Windows' 260 characters once installed.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { walkTree } from "./release/stage-tree.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const standalone = join(root, ".next", "standalone");
const stage = join(root, "desktop", ".stage", "server");

/** What the server needs at its top; everything else the trace brought goes. */
const KEEP = new Set([".next", "node_modules", "public", "server.js", "package.json", "LICENSE"]);
/** A longer path inside the server, below an install folder, comes too near Windows' 260 characters. */
const MAX_PATH = 150;

function fail(message) {
  console.error(`\ndesktop-prepare: ${message}\n`);
  process.exit(1);
}

if (!existsSync(join(standalone, "server.js"))) {
  fail("no .next/standalone/server.js. Run `npm run build` first (next.config.ts has output: \"standalone\").");
}

// The app and the server it carries are one release: one version number.
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const appVersion = JSON.parse(readFileSync(join(root, "desktop", "package.json"), "utf8")).version;
if (appVersion !== version) {
  fail(`desktop/package.json says ${appVersion}, package.json ${version}. Give both the same version.`);
}

/** The commit this was built from: given by the release pipeline (an export has no .git), else asked of git. */
function commitOf() {
  if (process.env.LITE_BUILD_COMMIT) return process.env.LITE_BUILD_COMMIT;
  try {
    const run = (args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const head = run(["rev-parse", "HEAD"]);
    return run(["status", "--porcelain"]) ? `${head}+uncommitted` : head;
  } catch {
    return "unknown";
  }
}

// A clean stage every time, so nothing from an older build lingers.
rmSync(join(root, "desktop", ".stage"), { recursive: true, force: true });
cpSync(standalone, stage, { recursive: true, verbatimSymlinks: true });
cpSync(join(root, ".next", "static"), join(stage, ".next", "static"), { recursive: true });
if (existsSync(join(root, "public"))) cpSync(join(root, "public"), join(stage, "public"), { recursive: true });

// Env files: never shipped, and said so.
for (const name of readdirSync(stage)) {
  if (name === ".env" || name.startsWith(".env.")) {
    rmSync(join(stage, name), { force: true });
    console.warn(`\n  !! Removed ${name} from the staged server. Next copies it in from the project at build time,`);
    console.warn(`  !! and it must never ship: it can hold API tokens. Nothing in the app needs it.\n`);
  }
}

if (existsSync(join(stage, ".data"))) {
  fail("the staged server holds a .data folder. That is someone's keys and logs; it must never ship.");
}

// Only the server.
const dropped = [];
for (const name of readdirSync(stage)) {
  if (KEEP.has(name)) continue;
  rmSync(join(stage, name), { recursive: true, force: true });
  dropped.push(name);
}

// Next's runtime cache (fetched data) is not part of a build.
rmSync(join(stage, ".next", "cache"), { recursive: true, force: true });
// git's placeholder for an empty public/: nothing reads it, and the AppImage
// leaves it out, which would make its server differ from every other's.
rmSync(join(stage, "public", ".gitkeep"), { force: true });

// The image optimiser, unused here.
const pruned = [];
for (const dep of ["sharp", "@img", "@emnapi"]) {
  const at = join(stage, "node_modules", dep);
  if (existsSync(at)) {
    rmSync(at, { recursive: true, force: true });
    pruned.push(dep);
  }
}

const tree = walkTree(stage);
if (tree.links.length) {
  fail(`links in the staged server (symlinks or junctions), which do not survive installing:\n  ${tree.links.slice(0, 20).join("\n  ")}`);
}
if (tree.programs.length) {
  fail(
    `programs in the staged server — native code, or an installer riding along with the trace. The same server is\n` +
      `packaged for Windows and Linux, so nothing in it may be built for one system:\n  ${tree.programs.slice(0, 20).join("\n  ")}`,
  );
}
if (tree.longest.length > MAX_PATH) {
  fail(`a path inside the server is ${tree.longest.length} characters long (most ${MAX_PATH}), too near Windows' limit once installed:\n  ${tree.longest}`);
}
if (!existsSync(join(stage, ".next", "static")) || !statSync(join(stage, ".next", "static")).isDirectory()) fail("no .next/static in the stage.");

const info = {
  version,
  files: tree.files,
  bytes: tree.bytes,
  contentHash: tree.contentHash,
  longest: tree.longest,
  builtOn: `${process.platform}-${process.arch}`,
  node: process.versions.node,
  commit: commitOf(),
  stagedAt: new Date().toISOString(),
};
writeFileSync(join(root, "desktop", ".stage", "stage-info.json"), `${JSON.stringify(info, null, 2)}\n`);

console.log(`Staged the server for the desktop app: desktop/.stage/server`);
console.log(`  ${tree.files} files, ${(tree.bytes / 1048576).toFixed(1)} MB${pruned.length ? `, without ${pruned.join(", ")}` : ""}`);
if (dropped.length) console.log(`  left out what the trace brought along: ${dropped.join(", ")}`);
if (tree.wasm.length) console.log(`  WebAssembly (portable, kept): ${tree.wasm.join(", ")}`);
console.log(`  longest path inside it: ${tree.longest.length} characters (${tree.longest})`);
console.log(`  content ${tree.contentHash.slice(0, 16)}…, built on ${info.builtOn} from ${info.commit}`);
