// What the release checks need to know about the Linux packages, read inside
// the builder container right after they are made (linux-build.sh):
//
//   node scripts/release/linux-facts.mjs <version> <dist folder> <out.json>
//
// It only reads and records — the checks (check.mjs) decide. For each
// package: its size and SHA-256; for the .deb its control fields, install
// scripts and file list with modes and owners, and the launcher it installs;
// for the AppImage, unpacked, its launcher entry and AppRun. For the app
// inside each: the version in its app.asar, the fuses on its binary, the
// libraries the binary needs, and the server it carries (file count and
// content hash, to compare with the stage).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { walkTree } from "./stage-tree.mjs";

const [, , version, distArg, outFile] = process.argv;
if (!version || !distArg || !outFile) {
  console.error("usage: linux-facts.mjs <version> <dist folder> <out.json>");
  process.exit(2);
}
// Absolute: some of the work below runs in other folders.
const dist = resolve(distArg);

const { product: PRODUCT, packageName: EXE, filePrefix } = JSON.parse(readFileSync(join(process.cwd(), "desktop", "identity.json"), "utf8"));
const deb = join(dist, `${filePrefix}-${version}-amd64.deb`);
const appImage = join(dist, `${filePrefix}-${version}-x86_64.AppImage`);
const requireDesktop = createRequire(join(process.cwd(), "desktop", "package.json"));
const asar = requireDesktop("@electron/asar");

const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** Electron's fuse wire, as characters: "0" off, "1" on, "r" removed. Found after its sentinel in the binary. */
function fuses(binary) {
  const buf = readFileSync(binary);
  const sentinel = Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX");
  const at = buf.indexOf(sentinel);
  if (at < 0) return null;
  const version = buf[at + sentinel.length];
  const length = buf[at + sentinel.length + 1];
  const start = at + sentinel.length + 2;
  return { version, wire: buf.subarray(start, start + length).toString("latin1") };
}

/** The app as packed in one unpacked tree (linux-unpacked, an extracted AppImage, an unpacked .deb's /opt folder). */
function appFacts(root) {
  const binary = join(root, EXE);
  const resources = join(root, "resources");
  const pkg = JSON.parse(asar.extractFile(join(resources, "app.asar"), "package.json").toString("utf8"));
  const server = walkTree(join(resources, "server"), { skip: (rel) => rel === ".next/cache" || rel.startsWith(".next/cache/") });
  let needed = [];
  try {
    needed = sh("readelf", ["-d", binary])
      .split("\n")
      .map((l) => /\(NEEDED\).*\[(.+)\]/.exec(l)?.[1])
      .filter(Boolean);
  } catch {
    needed = ["(readelf failed)"];
  }
  const mode = (p) => (existsSync(p) ? (statSync(p).mode & 0o7777).toString(8) : null);
  return {
    appVersion: pkg.version,
    desktopName: pkg.desktopName ?? null,
    binaryMode: mode(binary),
    chromeSandboxMode: mode(join(root, "chrome-sandbox")),
    fuses: fuses(binary),
    needed,
    server: { files: server.files, contentHash: server.contentHash, programs: server.programs, links: server.links },
    apparmorProfile: existsSync(join(resources, "apparmor-profile")) ? readFileSync(join(resources, "apparmor-profile"), "utf8") : null,
  };
}

const facts = { version, builtAt: new Date().toISOString(), os: readFileSync("/etc/os-release", "utf8").match(/^PRETTY_NAME="?([^"\n]*)/m)?.[1] ?? "?" };

// The unpacked app electron-builder packaged from.
facts.unpacked = appFacts(join(dist, "linux-unpacked"));

// ---- .deb ----
{
  const fields = {};
  for (const name of ["Package", "Version", "Architecture", "Maintainer", "Homepage", "Depends", "Recommends", "Section", "Priority", "Installed-Size", "Description"]) {
    try {
      fields[name] = sh("dpkg-deb", ["-f", deb, name]).trim();
    } catch {
      fields[name] = null;
    }
  }
  const listing = sh("dpkg-deb", ["-c", deb])
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const m = /^(\S+)\s+(\S+)\s+(\d+)\s+\S+\s+\S+\s+(.+?)(?: -> (.+))?$/.exec(l);
      return m ? { perms: m[1], owner: m[2], size: Number(m[3]), path: m[4].replace(/^\.\//, "/"), target: m[5] ?? null } : { raw: l };
    });
  const work = mkdtempSync(join(tmpdir(), "deb-"));
  sh("dpkg-deb", ["-e", deb, join(work, "control")]);
  sh("dpkg-deb", ["-x", deb, join(work, "root")]);
  const scripts = {};
  for (const name of readdirSync(join(work, "control"))) {
    if (["postinst", "postrm", "preinst", "prerm"].includes(name)) scripts[name] = readFileSync(join(work, "control", name), "utf8");
  }
  const appsDir = join(work, "root", "usr", "share", "applications");
  const launchers = existsSync(appsDir) ? Object.fromEntries(readdirSync(appsDir).map((n) => [n, readFileSync(join(appsDir, n), "utf8")])) : {};
  const icons = listing.filter((e) => e.path?.startsWith("/usr/share/icons/")).map((e) => e.path);
  facts.deb = {
    file: deb.split("/").pop(),
    size: statSync(deb).size,
    sha256: sha256(deb),
    fields,
    scripts,
    launchers,
    icons,
    entries: listing.length,
    keyEntries: listing.filter((e) => e.path && (/\/(midnight-city-controller-lite|chrome-sandbox|chrome_crashpad_handler)$/.test(e.path) || e.path.startsWith("/usr/bin/"))),
    owners: [...new Set(listing.map((e) => e.owner).filter(Boolean))],
    worldWritable: listing.filter((e) => e.perms && e.perms[8] === "w" && e.perms[0] !== "l").map((e) => e.path),
    groupWritable: listing.filter((e) => e.perms && e.perms[5] === "w" && e.perms[0] !== "l").map((e) => e.path),
    app: appFacts(join(work, "root", "opt", PRODUCT)),
  };
  rmSync(work, { recursive: true, force: true });
}

// ---- AppImage ----
{
  const work = mkdtempSync(join(tmpdir(), "appimage-"));
  sh("chmod", ["+x", appImage]);
  sh(appImage, ["--appimage-extract"], { cwd: work, stdio: ["ignore", "ignore", "pipe"] });
  const root = join(work, "squashfs-root");
  const desktopFiles = readdirSync(root).filter((n) => n.endsWith(".desktop"));
  facts.appImage = {
    file: appImage.split("/").pop(),
    size: statSync(appImage).size,
    sha256: sha256(appImage),
    launchers: Object.fromEntries(desktopFiles.map((n) => [n, readFileSync(join(root, n), "utf8")])),
    appRun: existsSync(join(root, "AppRun")) ? readFileSync(join(root, "AppRun"), "utf8") : null,
    runtimeHead: readFileSync(appImage).subarray(0, 16).toString("hex"),
    app: appFacts(root),
  };
  rmSync(work, { recursive: true, force: true });
}

writeFileSync(outFile, `${JSON.stringify(facts, null, 2)}\n`);
console.log(`facts written: ${outFile}`);
console.log(`  .deb      ${facts.deb.size} bytes, Depends: ${facts.deb.fields.Depends}`);
console.log(`  AppImage  ${facts.appImage.size} bytes`);
console.log(`  binary needs: ${facts.unpacked.needed.join(", ")}`);
