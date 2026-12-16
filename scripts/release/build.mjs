// npm run release:build [-- --test] [-- --only windows|linux] [-- --again]
//
// Builds every version of the desktop app from one commit, into
// <releases>/<version>/ (see RELEASES in common.mjs):
//
//   source.tar         `git archive` of the commit, LF line endings: what everything is built from
//   linux/             from the pinned builder container: the staged server (stage/), the .deb and
//                      the AppImage (packages/), and linux-facts.json for the checks
//   windows/           the NSIS installer, packed on this PC around that same staged server,
//                      and windows-facts.json
//   BUILD-INFO.json    the commit, versions, image digest and tools
//
// One server for every system: Next builds it once, on Linux, from the archive,
// and the Windows installer carries that same stage, checked by its content
// hash after the move. Nothing from this checkout's own folders — .env, .data,
// node_modules, old installers — can reach a build: the archive has only what
// is committed, and the container sees only the archive.
//
// --test builds what is in the working tree now (committed or not) into
// <releases>/test/<time>/, for trying the pipeline; it is never published.
// --only builds one system (a hotfix when the other's build is broken).
// --again replaces an unpublished build of the same version.
import { cpSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import {
  IMAGES,
  PLAIN_VERSION,
  RELEASES,
  ROOT,
  agreedVersion,
  capture,
  dirtyFiles,
  fail,
  fileNames,
  git,
  hashFile,
  npm,
  readFuses,
  readJson,
  run,
  step,
  writeJson,
} from "./common.mjs";
import { liveManifest } from "./site.mjs";
import { walkTree } from "./stage-tree.mjs";
import { newer } from "../../desktop/helpers.cjs";

const args = process.argv.slice(2);
const test = args.includes("--test");
const again = args.includes("--again");
const onlyAt = args.indexOf("--only");
const only = onlyAt >= 0 ? args[onlyAt + 1] : null;
if (only && only !== "windows" && only !== "linux") fail("--only takes windows or linux.");
const wantLinux = only !== "windows";
const wantWindows = only !== "linux";
if (wantWindows && process.platform !== "win32") fail("The Windows installer is packed on Windows. Use --only linux here.");

// ---------- What to build ----------
const head = git(["rev-parse", "HEAD"]);
let treeish = head;
let label;
let version;
if (test) {
  // The working tree as it is, through a throwaway index: neither the real
  // index nor any file is touched.
  const index = join(RELEASES, "test", ".index");
  mkdirSync(join(RELEASES, "test"), { recursive: true });
  rmSync(index, { force: true });
  const env = { ...process.env, GIT_INDEX_FILE: index };
  git(["read-tree", "HEAD"], { env });
  git(["add", "-A"], { env });
  treeish = git(["write-tree"], { env });
  rmSync(index, { force: true });
  version = agreedVersion();
  label = `test/${new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-")}`;
} else {
  const dirty = dirtyFiles();
  if (dirty.length) fail(`A release is built from committed code only, and the tree has changes:\n  ${dirty.slice(0, 15).join("\n  ")}\nCommit them or set them aside first (or build a --test).`);
  version = agreedVersion();
  // A release is built from its own "Release x.y.z" commit, made by
  // release:bump on main — never from whatever happens to be checked out.
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
  if (branch !== "main") fail(`Releases are built on main; this is ${branch}.`);
  const subject = git(["log", "-1", "--format=%s"]);
  if (subject !== `Release ${version}`) {
    fail(`A release is built from its "Release ${version}" commit (npm run release:bump), and HEAD is "${subject}".`);
  }
  const tags = git(["tag", "--list", "v*"]).split("\n").map((t) => t.replace(/^v/, "")).filter((t) => PLAIN_VERSION.test(t));
  for (const t of tags) if (!newer(version, t)) fail(`${version} is not above the release tag v${t}.`);
  const live = await liveManifest();
  const liveVersions = [live?.version, ...Object.values(live?.platforms ?? {}).map((p) => p?.version)].filter((v) => typeof v === "string" && PLAIN_VERSION.test(v));
  for (const v of liveVersions) if (!newer(version, v)) fail(`${version} is not above ${v}, which is live on the download page.`);
  label = version;
}

const out = join(RELEASES, label);
if (existsSync(join(out, "PUBLISHED.json"))) fail(`${version} is published (${join(out, "PUBLISHED.json")}). A published release is never rebuilt: bump the version.`);
if (existsSync(join(out, "PUBLISHING.json"))) fail(`${version} was being published (${join(out, "PUBLISHING.json")}); finish it with release:publish, never by rebuilding.`);
if (existsSync(out)) {
  if (!again && !test) fail(`${out} exists from an earlier build. Pass --again to replace it.`);
  rmSync(out, { recursive: true, force: true });
}
mkdirSync(out, { recursive: true });
const names = fileNames(version);
console.log(`Building ${version} from ${test ? `the working tree (tree ${treeish.slice(0, 12)}, on ${head.slice(0, 12)})` : `commit ${head.slice(0, 12)}`}`);
console.log(`  into ${out}`);

// ---------- The source ----------
step("Export");
const sourceTar = join(out, "source.tar");
// LF line endings as committed, and files 0644 / folders 0755 (git's own default umask, 0002, would make everything group-writable).
run("git", ["-C", ROOT, "-c", "core.autocrlf=false", "-c", "tar.umask=0022", "archive", "--format=tar", "-o", sourceTar, treeish]);
console.log(`  source.tar: ${statSync(sourceTar).size} bytes`);

const commit = test ? `${head}+working-tree` : head;
const info = {
  version,
  commit,
  test,
  builtAt: new Date().toISOString(),
  host: { platform: `${process.platform}-${process.arch}`, node: process.versions.node },
  images: { builder: IMAGES.builder },
  tools: { electron: readJson(join(ROOT, "desktop", "package.json")).devDependencies.electron, electronBuilder: readJson(join(ROOT, "desktop", "package.json")).devDependencies["electron-builder"] },
  platforms: [],
};

// ---------- Linux, in the builder container ----------
const linuxOut = join(out, "linux");
if (wantLinux || wantWindows) {
  // The Windows installer needs the stage the Linux build makes.
  step("Linux build (container)");
  const container = `lite-build-${process.pid}`;
  const script = "tar -xOf /tmp/source.tar scripts/release/linux-build.sh > /tmp/linux-build.sh && exec bash /tmp/linux-build.sh";
  // --only windows: the server stage alone, so a broken Linux packaging step cannot hold up a Windows fix.
  const stageOnly = wantLinux ? [] : ["-e", "LITE_STAGE_ONLY=1"];
  run("docker", ["create", "--name", container, "-v", "lite-build-cache:/root/.cache", "-e", `LITE_BUILD_COMMIT=${commit}`, ...stageOnly, IMAGES.builder, "bash", "-c", script]);
  try {
    run("docker", ["cp", sourceTar, `${container}:/tmp/source.tar`]);
    run("docker", ["start", "--attach", container]);
    run("docker", ["cp", `${container}:/work/out`, linuxOut]);
  } finally {
    try {
      capture("docker", ["rm", "--force", container]);
    } catch {
      // Already gone.
    }
  }
  const stageInfo = readJson(join(linuxOut, "stage", "stage-info.json"));
  info.stage = stageInfo;
  const moved = walkTree(join(linuxOut, "stage", "server"));
  if (moved.contentHash !== stageInfo.contentHash || moved.files !== stageInfo.files) {
    fail(`The stage changed on its way out of the container: ${moved.files} files, ${moved.contentHash.slice(0, 16)}…, against ${stageInfo.files}, ${stageInfo.contentHash.slice(0, 16)}….`);
  }
  console.log(`  stage: ${stageInfo.files} files, content ${stageInfo.contentHash.slice(0, 16)}…, checked after the move`);
  if (wantLinux) {
    for (const kind of ["deb", "appimage"]) {
      if (!existsSync(join(linuxOut, "packages", names[kind]))) fail(`The Linux build made no ${names[kind]}.`);
    }
    info.platforms.push("linux-x64");
  }
}

// ---------- Windows, on this PC ----------
if (wantWindows) {
  step("Windows build (this PC)");
  // A short, neutral path: it is recorded inside what is built.
  const work = join(RELEASES, "build", label.replace("/", "-"), "windows");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  run(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", sourceTar, "-C", work]);
  if (agreedVersion(work) !== version) fail("The exported source's version is not the one being built.");

  // The Linux-built server, checked again in its new place.
  const stageDir = join(work, "desktop", ".stage");
  cpSync(join(linuxOut, "stage"), stageDir, { recursive: true });
  const here = walkTree(join(stageDir, "server"));
  if (here.contentHash !== info.stage.contentHash) fail("The stage copied for Windows differs from the one the Linux build made.");

  npm(["ci", "--prefix", "desktop", "--no-audit", "--no-fund"], { cwd: work });
  // The Electron really installed (package.json names a specifier), for the checks' run on its Node.
  info.tools.electronInstalled = readJson(join(work, "desktop", "node_modules", "electron", "package.json")).version;
  run(process.execPath, [join(work, "desktop", "node_modules", "electron-builder", "cli.js"), "--win", "nsis", "--x64", "--publish", "never", "--config", "electron-builder.config.cjs"], {
    cwd: join(work, "desktop"),
  });
  const installer = join(work, "desktop", "dist", names.nsis);
  if (!existsSync(installer)) fail(`The Windows build made no ${names.nsis}.`);
  const winOut = join(out, "windows");
  mkdirSync(winOut, { recursive: true });
  cpSync(installer, join(winOut, names.nsis));

  // Facts for the checks, from the unpacked app the installer was made of.
  const unpacked = join(work, "desktop", "dist", "win-unpacked");
  const asar = createRequire(join(work, "desktop", "package.json"))("@electron/asar");
  const resources = join(unpacked, "resources");
  const pkg = JSON.parse(asar.extractFile(join(resources, "app.asar"), "package.json").toString("utf8"));
  const server = walkTree(join(resources, "server"), { skip: (rel) => rel === ".next/cache" || rel.startsWith(".next/cache/") });
  writeJson(join(winOut, "windows-facts.json"), {
    version,
    installer: { file: names.nsis, size: statSync(installer).size, sha256: await hashFile(installer) },
    app: {
      appVersion: pkg.version,
      fuses: readFuses(join(unpacked, `${readJson(join(work, "desktop", "identity.json")).diskName}.exe`)),
      server: { files: server.files, contentHash: server.contentHash, programs: server.programs, links: server.links },
    },
  });
  info.platforms.push("windows-x64");
  info.windowsWork = work;
  // The unpacked app stays for the checks' smoke test; the rest of the work folder is not needed.
  rmSync(join(work, "node_modules"), { recursive: true, force: true });
  rmSync(join(work, "desktop", "node_modules"), { recursive: true, force: true });
}

writeJson(join(out, "BUILD-INFO.json"), info);
step(`Built ${version} for ${info.platforms.join(" and ")}`);
for (const p of info.platforms) {
  const files = p === "windows-x64" ? [join(out, "windows", names.nsis)] : [join(linuxOut, "packages", names.deb), join(linuxOut, "packages", names.appimage)];
  for (const f of files) console.log(`  ${f.split(/[\\/]/).pop()}  ${(statSync(f).size / 1048576).toFixed(1)} MB`);
}
console.log(`\nNext: npm run release:check${test ? ` -- --dir "${out}"` : ""}`);
