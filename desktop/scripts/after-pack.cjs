// @ts-check
"use strict";

/**
 * electron-builder's afterPack hook: puts the staged server into the packed
 * app, at resources/server (the app's resources folder on every system:
 * beside the binary on Windows and Linux, inside the bundle on macOS), and
 * checks it arrived whole.
 *
 * The stage (desktop/.stage, written by scripts/desktop-prepare.mjs in the
 * project) carries stage-info.json: the version it was built as and how many
 * files it holds. A copy with another count, or a stage built for another
 * version than the app being packed, stops the build — as does anything that
 * must never ship turning up in the copy.
 */

const fs = require("node:fs");
const path = require("node:path");

const stageRoot = path.join(__dirname, "..", ".stage");

/** Every file under dir, as paths relative to it. */
function filesIn(/** @type {string} */ dir) {
  /** @type {string[]} */
  const out = [];
  (function walk(d) {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else out.push(path.relative(dir, p));
    }
  })(dir);
  return out;
}

/** @param {import("electron-builder").AfterPackContext} context */
exports.default = async function afterPack(context) {
  const infoFile = path.join(stageRoot, "stage-info.json");
  if (!fs.existsSync(infoFile)) throw new Error("No staged server. Run `npm run desktop:stage` in the project folder first.");
  const info = JSON.parse(fs.readFileSync(infoFile, "utf8"));
  const version = context.packager.appInfo.version;
  if (info.version !== version) {
    throw new Error(`The staged server is version ${info.version}, the app ${version}. Stage it again (npm run desktop:stage).`);
  }

  const from = path.join(stageRoot, "server");
  const to = path.join(context.packager.getResourcesDir(context.appOutDir), "server");
  // Next's runtime cache never ships: a development run of the app serves
  // from the stage and caches what it fetched there (.next/cache).
  const runtimeCache = path.join(from, ".next", "cache");
  fs.rmSync(to, { recursive: true, force: true });
  fs.cpSync(from, to, { recursive: true, filter: (src) => src !== runtimeCache && !src.startsWith(runtimeCache + path.sep) });

  const copied = filesIn(to);
  if (copied.length !== info.files) {
    throw new Error(`Copied ${copied.length} server files, but the stage holds ${info.files}.`);
  }
  const forbidden = copied.filter((f) => /^\.env(\.|$)/.test(f) || f.split(path.sep)[0] === ".data");
  if (forbidden.length) throw new Error(`These must never ship: ${forbidden.join(", ")}`);
  console.log(`  • server copied into the app: ${copied.length} files`);
};
