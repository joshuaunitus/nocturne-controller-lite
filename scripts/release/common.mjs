// What every release step shares: where things are, the names a release's
// files have, and small helpers. Node built-ins only.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The project. */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
/**
 * Where releases are built and kept: beside the project, never inside it —
 * the build's trace takes the whole project folder — and at a path with no
 * user name in it, since a build's path ends up inside what it builds.
 */
export const RELEASES = process.env.LITE_RELEASE_ROOT ? resolve(process.env.LITE_RELEASE_ROOT) : resolve(ROOT, "..", "controller-lite-releases");
/** The download site's project, whose wrangler uploads (and whose manifest rules check.mjs borrows). */
export const SITE = process.env.LITE_DOWNLOADS_SITE ? resolve(process.env.LITE_DOWNLOADS_SITE) : resolve(ROOT, "..", "directory");

export const DOWNLOAD_PAGE = "https://midnightcity.directory/download";
export const FILES_URL = `${DOWNLOAD_PAGE}/controller-lite`;
export const MANIFEST_URL = `${FILES_URL}/latest.json`;
export const BUCKET = "midnightcity-downloads";
export const PREFIX = "controller-lite";

export const IDENTITY = JSON.parse(readFileSync(join(ROOT, "desktop", "identity.json"), "utf8"));
export const PRODUCT = IDENTITY.product;
export const PLATFORMS = ["windows-x64", "linux-x64"];

export const IMAGES = JSON.parse(readFileSync(join(ROOT, "scripts", "release", "images.json"), "utf8"));

/** A release's files, by kind. Names never repeat across versions: browsers keep an installer for a year. */
export function fileNames(version) {
  return {
    nsis: `${IDENTITY.filePrefix}-Setup-${version}.exe`,
    deb: `${IDENTITY.filePrefix}-${version}-amd64.deb`,
    appimage: `${IDENTITY.filePrefix}-${version}-x86_64.AppImage`,
  };
}

/** Which platform each kind of file is for. */
export const KIND_PLATFORM = { nsis: "windows-x64", deb: "linux-x64", appimage: "linux-x64" };

export const PLAIN_VERSION = /^\d+\.\d+\.\d+$/;

export function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

export function step(message) {
  console.log(`\n== ${message}`);
}

/** Runs a program, its output shown; throws if it fails. No shell: arguments go as they are. */
export function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} — exit ${r.status}`);
}

export function capture(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts }).trim();
}

export function git(args, opts = {}) {
  return capture("git", ["-C", ROOT, ...args], opts);
}

/**
 * npm, run by this Node: npm.cmd on Windows cannot be started without a
 * shell, and a shell would have to be trusted with every argument.
 */
export function npmCommand() {
  const beside = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  if (existsSync(beside)) return { cmd: process.execPath, pre: [beside] };
  if (process.platform !== "win32") return { cmd: "npm", pre: [] };
  fail(`Can't find npm beside this Node (${process.execPath}).`);
}

export function npm(args, opts = {}) {
  const { cmd, pre } = npmCommand();
  run(cmd, [...pre, ...args], opts);
}

export function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

export function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function hashFile(file, algorithm = "sha256") {
  return new Promise((done, reject) => {
    const hash = createHash(algorithm);
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => done(hash.digest("hex")))
      .on("error", reject);
  });
}

/**
 * The six places a release's version is written: both package.json files and,
 * in each lockfile, its own version and its root package's. A release is
 * built only when all six agree.
 */
export function versionFields(base = ROOT) {
  const root = readJson(join(base, "package.json"));
  const desktop = readJson(join(base, "desktop", "package.json"));
  const rootLock = readJson(join(base, "package-lock.json"));
  const desktopLock = readJson(join(base, "desktop", "package-lock.json"));
  return {
    "package.json": root.version,
    "desktop/package.json": desktop.version,
    "package-lock.json": rootLock.version,
    'package-lock.json packages[""]': rootLock.packages?.[""]?.version,
    "desktop/package-lock.json": desktopLock.version,
    'desktop/package-lock.json packages[""]': desktopLock.packages?.[""]?.version,
  };
}

/** The one version all six fields agree on, or a failure saying which disagree. */
export function agreedVersion(base = ROOT) {
  const fields = versionFields(base);
  const values = new Set(Object.values(fields));
  if (values.size !== 1) fail(`The version fields disagree:\n${Object.entries(fields).map(([k, v]) => `  ${k}: ${v}`).join("\n")}`);
  const [version] = values;
  if (!PLAIN_VERSION.test(version)) fail(`The version ${version} is not a plain x.y.z, which the apps' update check needs.`);
  return version;
}

/** The tree's changes as git status lists them (untracked files included); none when clean. Not trimmed: a status line starts with a space. */
export function dirtyFiles() {
  return execFileSync("git", ["-C", ROOT, "status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" }).split("\n").filter((l) => l.trim());
}

/**
 * The release scripts in the checkout (scripts/release, and the helpers they
 * import) that differ from `commit`'s — changed, staged or new; none when
 * they match. check and publish run from the checkout, so a release's gates
 * are its own commit's only while this is empty.
 */
export function scriptsDifferFrom(commit) {
  const paths = ["scripts/release", "desktop/helpers.cjs"];
  const changed = git(["diff", "--name-only", commit, "--", ...paths]).split("\n").filter(Boolean);
  const untracked = git(["ls-files", "--others", "--exclude-standard", "--", ...paths]).split("\n").filter(Boolean);
  return [...new Set([...changed, ...untracked])];
}

/** The paths changed since HEAD, untracked ones included, as git names them. */
export function changedPaths() {
  const tracked = git(["diff", "--name-only", "HEAD"]).split("\n").filter(Boolean);
  const untracked = git(["ls-files", "--others", "--exclude-standard"]).split("\n").filter(Boolean);
  return [...new Set([...tracked, ...untracked])];
}

/** Electron's fuse wire in a packed binary, as characters ("0" off, "1" on, "r" removed), found after its sentinel. */
export function readFuses(binary) {
  const buf = readFileSync(binary);
  const sentinel = Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX");
  const at = buf.indexOf(sentinel);
  if (at < 0) return null;
  const length = buf[at + sentinel.length + 1];
  const start = at + sentinel.length + 2;
  return { version: buf[at + sentinel.length], wire: buf.subarray(start, start + length).toString("latin1") };
}

/**
 * The fuses as electron-builder.config.cjs sets them, by their place on
 * Electron 45's wire: 0 run as node, 1 cookie encryption, 2 NODE_OPTIONS,
 * 3 inspect arguments, 4 embedded asar integrity (not set: off), 5 only load
 * from asar, 6 load browser process specific V8 snapshot (default off),
 * 7 file protocol extra privileges, 8 WebAssembly trap handlers (default on).
 */
export const EXPECTED_FUSES = "010001001";
