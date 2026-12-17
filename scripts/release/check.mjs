// npm run release:check [-- --dir <release folder>] [-- --skip-linux-tests] [-- --skip-windows-run]
//
// Every gate a build must pass before it can be published. Any failure stops
// the release; CHECKS.json records what was checked, and release:publish
// refuses a build without a passing one. Nothing here can act in the game:
// every server it starts has an empty data folder — no keys. The smoke tests'
// servers have the observer address pointed at a closed port on this PC, and
// the Linux tests run in containers cut off from the network. The packed
// Windows app cannot be redirected (the app ignores inherited MCITY_*
// settings, on purpose), so like any installed copy with no keys it may read
// the game's public observer — read only.
//
//  1. Names and sizes — exactly the files expected; each under 250 MiB
//     (Wrangler's limit is 300) and at most 25% bigger than the same kind of
//     file in the release now live (the build that carried an old installer
//     inside it was nearly three times the size).
//  2. Contents — the version inside every package; the same server, by content
//     hash, in every package as in the stage; no programs or links in it;
//     nothing that must never ship (env files, .data, the pre-commit hook's
//     secret patterns).
//  3. Packages — the .deb's fields, owners, modes, launcher, icons and install
//     scripts; the AppImage's launcher entry (no --no-sandbox); the fuses on
//     every binary.
//  4. The server, started as the installed app starts it — on this PC's Node
//     and on Electron's own (ELECTRON_RUN_AS_NODE on the stock electron.exe):
//     /api/health, /agents, a script it serves, /api/roster.
// 4b. The same server against a stand-in game (tests/game, from the release's
//     source): each of the game's rules those scenarios check.
//  5. The packed Windows app, started with a scratch profile — only while
//     nothing answers on 3002, where the installed copy runs.
//  6. Linux, in throwaway containers (linux-tests.mjs).
//  7. SHA256SUMS, MD5SUMS (an upload's ETag is its MD5), and latest.json:
//     this release merged into the live manifest, checked by the site's rules.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EXPECTED_FUSES, IDENTITY, KIND_PLATFORM, RELEASES, ROOT, agreedVersion, capture, fail, fileNames, hashFile, readJson, scriptsDifferFrom, step, writeJson } from "./common.mjs";
import { buildManifest, manifestProblems, namesIn, previousFile } from "./manifest.mjs";
import { liveManifest, siteRules } from "./site.mjs";
import { walkTree } from "./stage-tree.mjs";

const args = process.argv.slice(2);
const dirAt = args.indexOf("--dir");
/** --latest-test: the newest --test build, for trying changes to the pipeline. */
function latestTest() {
  const tests = join(RELEASES, "test");
  const builds = existsSync(tests) ? readdirSync(tests).filter((n) => /^\d{8}-\d{6}$/.test(n)).sort() : [];
  if (!builds.length) fail(`No test builds in ${tests}.`);
  return join(tests, builds[builds.length - 1]);
}
const dir = dirAt >= 0 ? args[dirAt + 1] : args.includes("--latest-test") ? latestTest() : join(RELEASES, agreedVersion());
const skipLinuxTests = args.includes("--skip-linux-tests");
const skipWindowsRun = args.includes("--skip-windows-run");

if (!existsSync(join(dir, "BUILD-INFO.json"))) fail(`No build in ${dir}. Run npm run release:build first.`);
if (existsSync(join(dir, "PUBLISHED.json")) || existsSync(join(dir, "PUBLISHING.json"))) {
  fail(`${dir} is published, or being published: its checks and its manifest are final.`);
}
// A run that stops part-way must not leave an earlier pass standing.
rmSync(join(dir, "CHECKS.json"), { force: true });
const build = readJson(join(dir, "BUILD-INFO.json"));
const version = build.version;
const names = fileNames(version);
const MiB = 1024 * 1024;
// A release is checked by its own commit's gates: these scripts run from the
// checkout, so a change to them since (a gate loosened while debugging, say)
// would otherwise apply to it.
if (!build.test) {
  const differ = scriptsDifferFrom(build.commit);
  if (differ.length) fail(`The release scripts here differ from ${version}'s commit ${build.commit.slice(0, 12)}:\n  ${differ.join("\n  ")}\nCheck it with its own: set those changes aside first.`);
}

/** @type {{ gate: string, ok: boolean, detail: string }[]} */
const results = [];
function gate(name, ok, detail = "") {
  results.push({ gate: name, ok: !!ok, detail });
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  return !!ok;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log(`Checking ${version} (${build.platforms.join(", ")}) in ${dir}${build.test ? " — a test build, never published" : ""}`);
const live = await liveManifest({ allowNone: !!build.test });

// ---------- 1. Names and sizes ----------
step("1. Names and sizes");
/** @type {{ kind: string, file: string, path: string, size: number, sha256?: string, md5?: string }[]} */
const files = [];
if (build.platforms.includes("windows-x64")) files.push({ kind: "nsis", file: names.nsis, path: join(dir, "windows", names.nsis), size: 0 });
if (build.platforms.includes("linux-x64")) {
  files.push({ kind: "deb", file: names.deb, path: join(dir, "linux", "packages", names.deb), size: 0 });
  files.push({ kind: "appimage", file: names.appimage, path: join(dir, "linux", "packages", names.appimage), size: 0 });
}
const taken = namesIn(live);
for (const f of files) {
  if (!gate(`${f.file} is there`, existsSync(f.path))) continue;
  f.size = statSync(f.path).size;
  gate(`${f.file} is under 250 MiB`, f.size < 250 * MiB, `${(f.size / MiB).toFixed(1)} MiB`);
  const prev = previousFile(live, f.kind);
  if (prev?.size) gate(`${f.file} is at most 25% bigger than ${prev.file}`, f.size <= prev.size * 1.25, `${(f.size / MiB).toFixed(1)} vs ${(prev.size / MiB).toFixed(1)} MiB`);
  else console.log(`       (no earlier ${f.kind} to compare its size with)`);
  // A test build keeps the version in the tree, which may well be the one live.
  if (!build.test) gate(`${f.file} is a name never published`, !taken.has(f.file));
  f.sha256 = await hashFile(f.path, "sha256");
  f.md5 = await hashFile(f.path, "md5");
}

// ---------- 2. Contents ----------
step("2. Contents");
const stageInfo = build.stage;
const stageDir = join(dir, "linux", "stage", "server");
gate("the stage is this version", stageInfo?.version === version, stageInfo?.version);
const stage = walkTree(stageDir);
gate("the stage is the one the build recorded", stage.contentHash === stageInfo?.contentHash && stage.files === stageInfo?.files, `${stage.files} files, ${stage.contentHash.slice(0, 16)}…`);
gate("no programs or links in the server", !stage.programs.length && !stage.links.length, [...stage.programs, ...stage.links].slice(0, 5).join(", "));

// Never shipped: env files, the data folder's files, secrets.
const forbiddenName = (rel) => /(^|\/)\.env(\.|$)/.test(rel) || /(^|\/)\.data(\/|$)/.test(rel) || /(^|\/)(credentials|auth|leases)\.json$/.test(rel);
gate("no env file or data-folder file in the server", !stage.paths.some(forbiddenName), stage.paths.filter(forbiddenName).slice(0, 5).join(", "));
const secretAssign = /(MCITY_API_TOKENS?|MCITY_AUTH_PASSWORD|ANTHROPIC_API_KEY)\s*=\s*["'`]?([^\s"'`;,)]{6,})/g;
const placeholder = /token-one|your-|example|placeholder|\.\.\.|<[^>]+>|xxx+|process\.env|readEnv|getenv/;
// Every file but images, fonts and the like — prerendered .rsc, .meta and .body files included.
const binary = /\.(png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|wasm|node)$/i;
const secrets = [];
for (const rel of stage.paths) {
  if (binary.test(rel) || statSync(join(stageDir, rel)).size > 8 * MiB) continue;
  const text = readFileSync(join(stageDir, rel), "utf8");
  if (/sk-ant-[A-Za-z0-9_-]{8,}/.test(text)) secrets.push(`${rel}: an Anthropic key`);
  for (const m of text.matchAll(secretAssign)) if (!placeholder.test(m[0])) secrets.push(`${rel}: ${m[1]}=…`);
}
gate("no secret in the server's files", !secrets.length, secrets.slice(0, 5).join("; "));

const packaged = [];
const win = build.platforms.includes("windows-x64") ? readJson(join(dir, "windows", "windows-facts.json")) : null;
const lin = build.platforms.includes("linux-x64") ? readJson(join(dir, "linux", "linux-facts.json")) : null;
if (win) packaged.push(["Windows installer", win.app]);
if (lin) packaged.push(["linux-unpacked", lin.unpacked], [".deb", lin.deb.app], ["AppImage", lin.appImage.app]);
for (const [where, app] of packaged) {
  gate(`${where}: app version ${version}`, app.appVersion === version, app.appVersion);
  gate(`${where}: the stage's server, unchanged`, app.server.contentHash === stageInfo.contentHash && app.server.files === stageInfo.files, `${app.server.files} files, ${app.server.contentHash.slice(0, 16)}…`);
  gate(`${where}: fuses as configured`, app.fuses?.wire === EXPECTED_FUSES, app.fuses?.wire);
}

// ---------- 3. Packages ----------
if (lin) {
  step("3. The .deb and the AppImage");
  const f = lin.deb.fields;
  gate(".deb Package", f.Package === "midnight-city-controller-lite", f.Package);
  gate(".deb Version", f.Version === version, f.Version);
  gate(".deb Architecture", f.Architecture === "amd64", f.Architecture);
  gate(".deb Maintainer is the public project address", f.Maintainer === "Nocturne Controller Lite <josh@midnightcity.directory>", f.Maintainer);
  gate(".deb Homepage", f.Homepage === "https://midnightcity.directory/download", f.Homepage);
  gate(".deb Section", f.Section === "games", f.Section);
  const depends = f.Depends ?? "";
  for (const need of ["libgtk-3-0", "libnss3", "libnotify4", "xdg-utils", "libasound2t64 | libasound2", "libgbm1"]) gate(`.deb depends on ${need}`, depends.split(/,\s*/).includes(need), "");
  gate(".deb recommends nothing", !f.Recommends, f.Recommends ?? "");
  // dpkg-deb lists owners by name or by number, as the package recorded them.
  gate(".deb files belong to root", lin.deb.owners.every((o) => o === "root/root" || o === "0/0"), lin.deb.owners.join(", "));
  gate(".deb has nothing writable by everyone", !lin.deb.worldWritable.length, lin.deb.worldWritable.slice(0, 5).join(", "));
  gate(".deb has nothing writable by its group", !(lin.deb.groupWritable ?? []).length, `${(lin.deb.groupWritable ?? []).length} files, e.g. ${(lin.deb.groupWritable ?? []).slice(0, 3).join(", ")}`);
  const binary = lin.deb.keyEntries.find((e) => e.path === "/opt/Nocturne Controller Lite/midnight-city-controller-lite");
  gate(".deb binary in /opt, 0755", binary?.perms === "-rwxr-xr-x", binary?.perms);
  gate(".deb carries chrome-sandbox", lin.deb.keyEntries.some((e) => e.path?.endsWith("/chrome-sandbox")));
  gate(".deb postinst tests the sandbox as an ordinary user", /userns_for_users/.test(lin.deb.scripts.postinst ?? ""));
  gate(".deb keeps 0.1.8's path leading to the program after an update", /compare-versions "\$2" le 0\.1\.8/.test(lin.deb.scripts.postinst ?? "") && /rm -f "\$FORMER_HOME"/.test(lin.deb.scripts.postrm ?? ""));
  gate(".deb postinst installs the AppArmor profile", /apparmor_parser/.test(lin.deb.scripts.postinst ?? ""));
  gate(".deb AppArmor profile for the /opt binary", /userns,/.test(lin.deb.app.apparmorProfile ?? "") && /\/opt\/Nocturne Controller Lite\/midnight-city-controller-lite/.test(lin.deb.app.apparmorProfile ?? ""));
  const launcherName = "directory.midnightcity.controllerlite.desktop";
  const launcher = lin.deb.launchers[launcherName] ?? "";
  gate(`.deb installs ${launcherName}`, !!launcher, Object.keys(lin.deb.launchers).join(", "));
  gate(".deb launcher's StartupWMClass matches the window", /^StartupWMClass=directory\.midnightcity\.controllerlite$/m.test(launcher));
  gate(".deb launcher starts the /opt binary, sandboxed", /^Exec="\/opt\/Nocturne Controller Lite\/midnight-city-controller-lite" %U$/m.test(launcher), launcher.match(/^Exec=.*$/m)?.[0]);
  gate(".deb launcher icon and category", /^Icon=midnight-city-controller-lite$/m.test(launcher) && /^Categories=.*Game/m.test(launcher));
  for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) {
    gate(`.deb icon ${size}x${size}`, lin.deb.icons.includes(`/usr/share/icons/hicolor/${size}x${size}/apps/midnight-city-controller-lite.png`));
  }
  const aiLauncher = Object.values(lin.appImage.launchers)[0] ?? "";
  gate("AppImage launcher entry without --no-sandbox", !!aiLauncher && !/--no-sandbox/.test(aiLauncher), aiLauncher.match(/^Exec=.*$/m)?.[0]);
  gate("AppImage has its AppRun", !!lin.appImage.appRun);
  gate("AppImage desktopName", lin.appImage.app.desktopName === launcherName, lin.appImage.app.desktopName);
}

// ---------- 4. The server on both Nodes ----------
step("4. The server, on this PC's Node and on Electron's");
const winUnpacked = join(build.windowsWork ?? "", "desktop", "dist", "win-unpacked");
const entry = join(winUnpacked, "resources", "app.asar.unpacked", "server-entry.cjs");
const serverJs = join(winUnpacked, "resources", "server", "server.js");
const stockElectron = join(ROOT, "desktop", "node_modules", "electron", "dist", "electron.exe");
const scratch = join(tmpdir(), `lite-check-${process.pid}`);

function cleanEnv(extra) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    const K = k.toUpperCase();
    if (K === "HOSTNAME" || K === "PORT" || K === "NODE_ENV" || K === "NODE_OPTIONS" || K.startsWith("MCITY_") || K.startsWith("ELECTRON_") || K.startsWith("__NEXT")) continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}

async function serverSmoke(label, cmd, port, extraEnv) {
  const data = join(scratch, `smoke-${port}`);
  mkdirSync(data, { recursive: true });
  // Only this run's server may answer (another check running at once would share the port).
  const taken = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) }).then(
    () => true,
    () => false,
  );
  if (!gate(`${label}: port ${port} is free for it`, !taken, taken ? "something already answers there" : "")) return;
  const child = spawn(cmd, [entry, serverJs], {
    env: cleanEnv({ HOSTNAME: "127.0.0.1", PORT: String(port), NODE_ENV: "production", MCITY_DATA_DIR: data, NEXT_TELEMETRY_DISABLED: "1", MCITY_OBSERVER_URL: "http://127.0.0.1:9", ...extraEnv }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (c) => (out += c));
  child.stderr.on("data", (c) => (out += c));
  const base = `http://127.0.0.1:${port}`;
  const get = async (p) => {
    try {
      const res = await fetch(base + p, { signal: AbortSignal.timeout(15_000) });
      return { status: res.status, type: res.headers.get("content-type") ?? "", text: await res.text() };
    } catch (err) {
      return { status: 0, type: "", text: String(err) };
    }
  };
  let up = false;
  for (let i = 0; i < 120 && !up; i++) {
    const h = await get("/api/health");
    up = h.status === 200 && /"ok"\s*:\s*true/.test(h.text);
    if (!up) await sleep(500);
  }
  gate(`${label}: /api/health`, up, up ? "" : out.slice(-300));
  if (up) {
    const agents = await get("/agents");
    gate(`${label}: /agents`, agents.status === 200 && agents.type.includes("text/html"), `${agents.status}`);
    const chunk = agents.text.match(/\/_next\/static\/[^"']+\.js/)?.[0];
    const js = chunk ? await get(chunk) : { status: 0, type: "" };
    gate(`${label}: a script it serves`, js.status === 200 && /javascript/.test(js.type), chunk ?? "no script found");
    const roster = await get("/api/roster");
    gate(`${label}: /api/roster`, roster.status === 200 && /"skill"/.test(roster.text), `${roster.status}`);
    gate(`${label}: no write into the install folder`, !/EROFS|EACCES|Failed to update prerender cache/.test(out), out.match(/.*(EROFS|EACCES|Failed to update prerender cache).*/)?.[0] ?? "");
    gate(`${label}: the server answering is the one started`, child.exitCode === null && child.signalCode === null, `exit ${child.exitCode ?? child.signalCode}`);
  }
  child.kill();
  await sleep(500);
}

if (win) {
  if (!existsSync(entry) || !existsSync(serverJs)) gate("the unpacked Windows app is there for the smoke test", false, winUnpacked);
  else {
    await serverSmoke(`Node ${process.versions.node}`, process.execPath, 3995);
    // The checkout's own Electron (the build's copy is not kept), so it must be the release's.
    const stockVersion = existsSync(stockElectron) ? readJson(join(ROOT, "desktop", "node_modules", "electron", "package.json")).version : null;
    const releaseElectron = build.tools?.electronInstalled ?? build.tools?.electron;
    if (!stockVersion) gate("the stock electron.exe for the Node 24 run", false, stockElectron);
    else if (gate("the checkout's Electron is the release's, for its Node run", stockVersion === releaseElectron, `${stockVersion} here, ${releaseElectron} in the release (npm ci in desktop/ if they differ)`)) {
      await serverSmoke("Electron's Node", stockElectron, 3996, { ELECTRON_RUN_AS_NODE: "1" });
    }
  }
}

// ---------- 4b. Against a stand-in game ----------
// The release's own server, driven through its own routes against the fake game in tests/game — what it sends,
// and what it says happened, for each of the game's rules those tests hold it to. Taken from the release's source
// archive, as the Linux tests are, so a release is held to its own commit's scenarios.
step("4b. The server against a stand-in game");
{
  const stageServer = join(dir, "linux", "stage", "server", "server.js");
  const scenarios = join(scratch, "game-tests");
  mkdirSync(scenarios, { recursive: true });
  let ran = null;
  try {
    capture(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", join(dir, "source.tar"), "-C", scenarios, "tests/game"]);
    const files = readdirSync(join(scenarios, "tests", "game")).filter((f) => f.endsWith(".test.mjs"));
    ran = await new Promise((done) => {
      const child = spawn(process.execPath, ["--test", "--test-concurrency=1", "--test-reporter=tap", ...files.map((f) => join(scenarios, "tests", "game", f))], {
        cwd: scenarios,
        env: cleanEnv({ LITE_TEST_SERVER: stageServer }),
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      child.stdout.on("data", (c) => (out += c));
      child.stderr.on("data", (c) => (out += c));
      child.on("close", (code) => done({ code, out }));
    });
  } catch (err) {
    gate("the stand-in game's scenarios can be run", false, err instanceof Error ? err.message : String(err));
  }
  if (ran) {
    // One gate per scenario (the indented TAP lines are the tests; the flush ones their groups).
    const lines = ran.out.split(/\r?\n/).map((l) => /^\s+(ok|not ok) \d+ - (.+)$/.exec(l)).filter(Boolean);
    for (const [, verdict, name] of lines) gate(`game: ${name}`, verdict === "ok", verdict === "ok" ? "" : "its output ends the last gate of this section");
    gate("the stand-in game's scenarios all ran", ran.code === 0 && lines.length > 0, ran.code === 0 ? `${lines.length} scenarios` : ran.out.slice(-1500));
  }
}

// ---------- 5. The packed Windows app ----------
let windowsRun = "not built";
if (win) {
  step("5. The packed Windows app (scratch profile)");
  const busy = await fetch("http://127.0.0.1:3002/api/health", { signal: AbortSignal.timeout(1500) }).then(
    () => true,
    () => false,
  );
  // It would find that copy on 3002 and stop to ask; the installed copy is never touched.
  const skipped = skipWindowsRun ? "--skip-windows-run" : busy ? "a Controller Lite answers on 3002 (the installed copy, most likely): quit it and check again" : "";
  if (skipped) {
    windowsRun = `skipped: ${skipped}`;
    // A release is published only once its installer's app has been seen to run.
    if (build.test) console.log(`       skipped: ${skipped}`);
    else gate("the packed Windows app ran", false, skipped);
  } else {
    windowsRun = "ran";
    const local = join(scratch, "localappdata");
    const base = join(local, IDENTITY.diskName);
    mkdirSync(join(base, "app"), { recursive: true });
    // A spare port, and no first-close note: the run must not reach anything of the installed copy's.
    writeFileSync(join(base, "app", "desktop.json"), JSON.stringify({ port: 3018, trayNoteShown: true }));
    // A key as 0.1.8 and before saved it, in plain text (no real key: the game refuses it), to be sealed by Windows.
    const plainKey = "not-a-real-key-saved-in-plain-text";
    const keyFile = join(base, "data", "credentials.json");
    mkdirSync(join(base, "data"), { recursive: true });
    writeFileSync(keyFile, JSON.stringify([{ id: "check", token: plainKey, label: "Check", addedAtMs: 1 }]));
    const exe = join(winUnpacked, `${IDENTITY.diskName}.exe`);
    const env = cleanEnv({ LOCALAPPDATA: local });
    const app = spawn(exe, ["--remote-debugging-port=9338"], { env, stdio: "ignore" });
    const exited = new Promise((r) => app.once("exit", (code) => r(code)));
    let page = null;
    for (let i = 0; i < 120 && !page; i++) {
      try {
        const list = await (await fetch("http://127.0.0.1:9338/json/list", { signal: AbortSignal.timeout(2000) })).json();
        page = list.find((t) => t.type === "page" && /127\.0\.0\.1:3018\/agents/.test(t.url)) ?? null;
      } catch {}
      if (!page) await sleep(500);
    }
    gate("the packed app shows /agents on its own port", !!page, page?.url ?? "");
    // Windows' encryption is there for good only once Electron has saved its own key, some ten seconds into a first run.
    let sealed = false;
    for (let i = 0; i < 90 && !sealed; i++) {
      const text = existsSync(keyFile) ? readFileSync(keyFile, "utf8") : "";
      sealed = /"sealed": "v1:/.test(text) && !text.includes(plainKey);
      if (!sealed) await sleep(500);
    }
    gate("a key saved in plain text is sealed for this Windows account", sealed);
    spawn(exe, ["--quit"], { env, stdio: "ignore" });
    const code = await Promise.race([exited, sleep(20_000).then(() => "timeout")]);
    gate("--quit stops it", code !== "timeout", `exit ${code}`);
    if (code === "timeout") app.kill();
    const log = existsSync(join(base, "data", "logs", "desktop.log")) ? readFileSync(join(base, "data", "logs", "desktop.log"), "utf8") : "";
    gate("its server stopped when asked", /server exited \(code 0\)/.test(log) && !/did not stop when asked/.test(log));
  }
}

// ---------- 6. Linux ----------
if (lin && !skipLinuxTests) {
  step("6. Linux, in containers");
  const { linuxTests } = await import("./linux-tests.mjs");
  for (const r of await linuxTests({ dir, version, names })) gate(r.gate, r.ok, r.detail);
} else if (lin) {
  console.log("\n       Linux tests skipped (--skip-linux-tests): this build cannot be published.");
}

// ---------- 7. Sums and the manifest ----------
step("7. Sums and the manifest");
writeFileSync(join(dir, "SHA256SUMS"), files.map((f) => `${f.sha256}  ${f.file}\n`).join(""));
writeFileSync(join(dir, "MD5SUMS"), files.map((f) => `${f.md5}  ${f.file}\n`).join(""));
// The notes as the release's own commit has them (its source archive), not as the checkout may have them since.
let changelog = "";
try {
  changelog = capture(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xOf", join(dir, "source.tar"), "CHANGELOG.md"]);
} catch {
  // No CHANGELOG.md in that commit: no notes (a real release fails below).
}
const section = changelog.split(/^## /m).find((s) => s.startsWith(`${version} `));
const notes = section ? section.split("\n").slice(1).join("\n").trim() : "";
if (!build.test) gate(`CHANGELOG.md has notes for ${version}`, !!notes);
let manifest = null;
try {
  manifest = buildManifest({
    version,
    notes: notes || undefined,
    releasedAt: new Date().toISOString(),
    files: files.map(({ kind, file, size, sha256 }) => ({ kind, file, size, sha256 })),
    platforms: build.platforms,
    live,
  });
} catch (err) {
  gate("the manifest can be made", false, err instanceof Error ? err.message : String(err));
}
if (manifest) {
  const problems = manifestProblems(manifest);
  gate("the manifest passes the pipeline's rules", !problems.length, problems.slice(0, 5).join("; "));
  // The download site's own rules, so what is checked here is what the site will serve.
  const site = await siteRules(manifest);
  gate("the manifest passes the download site's rules", site.ok, site.problems.slice(0, 5).join("; "));
  for (const p of Object.keys(manifest.platforms)) gate(`the site keeps ${p}`, site.kept.includes(p), site.kept.join(", "));
  writeJson(join(dir, "latest.json"), manifest);
  for (const f of files) gate(`${f.file} is listed for ${KIND_PLATFORM[f.kind]}`, manifest.platforms[KIND_PLATFORM[f.kind]]?.files.some((x) => x.file === f.file && x.sha256 === f.sha256));
}

rmSync(scratch, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok);
const passed = failed.length === 0 && !skipLinuxTests && !build.test;
writeJson(join(dir, "CHECKS.json"), {
  version,
  checkedAt: new Date().toISOString(),
  passed,
  test: !!build.test,
  linuxTestsSkipped: skipLinuxTests,
  windowsRun,
  files,
  liveAtCheck: live,
  results,
});
console.log(`\n${results.length - failed.length} of ${results.length} checks passed.`);
if (failed.length) {
  console.log(`Failed:\n${failed.map((r) => `  - ${r.gate}${r.detail ? ` — ${r.detail}` : ""}`).join("\n")}`);
  process.exit(1);
}
console.log(passed ? `\n${version} can be published: npm run release:publish -- --confirm ${version}` : "\nEverything checked passed (this run cannot be published).");
