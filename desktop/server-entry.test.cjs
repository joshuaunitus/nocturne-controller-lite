// @ts-check
"use strict";

// Tests for server-entry.cjs's lock, with Node's own runner: `npm test` in the
// project. Each test starts server-entry.cjs as the app does, with a stand-in
// for Next's server that only says it is up, on a scratch data folder. They run
// on Windows here, and on Linux in the release build's container.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ENTRY = path.join(__dirname, "server-entry.cjs");
const LOCKED = 3;
const posix = process.platform !== "win32";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lite-lock-"));
const fakeServer = path.join(scratch, "server.js");
fs.writeFileSync(fakeServer, 'console.log("fake server up"); setInterval(() => {}, 60_000);\n');
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

let folders = 0;
/** A new data folder, optionally under a long path. @param {string} [extra] */
function dataFolder(extra = "") {
  const dir = path.join(scratch, `d${++folders}`, extra, "data");
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  return dir;
}

/**
 * Starts a server on a data folder. `up` settles when the stand-in says it is
 * up (true) or the process ends first (false); `exit` with its exit code.
 * @param {string} dir @param {Record<string, string | undefined>} [env]
 */
function start(dir, env = {}) {
  /** @type {Record<string, string | undefined>} */
  const fullEnv = { ...process.env, MCITY_DATA_DIR: dir, ...env };
  for (const [k, v] of Object.entries(fullEnv)) if (v === undefined) delete fullEnv[k];
  const child = spawn(process.execPath, [ENTRY, fakeServer], { env: fullEnv, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  /** @type {Promise<number | null>} */
  const exit = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
  /** @type {Promise<boolean>} */
  const up = new Promise((resolve) => {
    child.stdout.on("data", (c) => {
      out += c;
      if (out.includes("fake server up")) resolve(true);
    });
    child.stderr.on("data", (c) => (out += c));
    void exit.then(() => resolve(false));
  });
  return { child, up, exit, output: () => out };
}

/** @param {{ child: import("node:child_process").ChildProcess, exit: Promise<number | null> }} s @param {NodeJS.Signals} [signal] */
async function stop(s, signal = "SIGTERM") {
  s.child.kill(signal);
  await s.exit;
}

const within = (/** @type {Promise<unknown>} */ p, ms = 15_000) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms))]);

test("one server per data folder: a second refuses, and the lock is free once the first has gone", async () => {
  const dir = dataFolder();
  const a = start(dir);
  assert.equal(await within(a.up), true, a.output());
  const b = start(dir);
  assert.equal(await within(b.exit), LOCKED, b.output());
  await stop(a);
  const c = start(dir);
  assert.equal(await within(c.up), true, c.output());
  await stop(c);
});

test("0.1.1's lock file, a process id, is cleared rather than believed", async () => {
  const dir = dataFolder();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "server.lock"), String(process.pid));
  const a = start(dir);
  assert.equal(await within(a.up), true, a.output());
  assert.equal(fs.existsSync(path.join(dir, "server.lock")), false);
  await stop(a);
});

test("Windows: the lock is a file kept open with no sharing", { skip: posix }, async () => {
  const dir = dataFolder();
  const a = start(dir);
  assert.equal(await within(a.up), true, a.output());
  assert.throws(() => fs.readFileSync(path.join(dir, "running.lock")), { code: "EBUSY" });
  await stop(a);
  assert.doesNotThrow(() => fs.readFileSync(path.join(dir, "running.lock")));
});

test("outside Windows: the folder is made private, and the socket file is the lock", { skip: !posix }, async () => {
  const dir = dataFolder();
  const a = start(dir);
  assert.equal(await within(a.up), true, a.output());
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(dir, "server.sock")).isSocket(), true);
  assert.equal(fs.existsSync(path.join(dir, "lock.id")), false, "no id is needed for a socket in the folder");
  await stop(a);
});

test("outside Windows: a socket left by a server that was killed is cleared", { skip: !posix }, async () => {
  const dir = dataFolder();
  const a = start(dir);
  assert.equal(await within(a.up), true, a.output());
  await stop(a, "SIGKILL");
  assert.equal(fs.existsSync(path.join(dir, "server.sock")), true, "kill -9 leaves the socket file");
  const b = start(dir);
  assert.equal(await within(b.up), true, b.output());
  await stop(b);
});

test("outside Windows: two servers finding the same stale socket at once: one goes on, the other refuses", { skip: !posix }, async () => {
  for (let round = 0; round < 5; round++) {
    const dir = dataFolder();
    const a = start(dir);
    assert.equal(await within(a.up), true, a.output());
    await stop(a, "SIGKILL");
    const b = start(dir);
    const c = start(dir);
    const [bUp, cUp] = await within(Promise.all([b.up, c.up]));
    assert.equal(Number(bUp) + Number(cUp), 1, `round ${round}: ${b.output()}\n${c.output()}`);
    const [winner, loser] = bUp ? [b, c] : [c, b];
    assert.equal(await within(loser.exit), LOCKED, loser.output());
    // The loser's exit left the winner's socket alone.
    assert.equal(fs.statSync(path.join(dir, "server.sock")).isSocket(), true);
    await stop(winner);
  }
});

const long = "a-folder-with-a-name-long-enough-that-no-socket-path-inside-it-can-fit-in-one-hundred-bytes";

test("outside Windows: a data folder too deep for a socket uses the private runtime folder", { skip: !posix }, async () => {
  const runtime = fs.mkdtempSync(path.join(scratch, "run-"));
  fs.chmodSync(runtime, 0o700);
  const dir = dataFolder(long);
  const a = start(dir, { XDG_RUNTIME_DIR: runtime });
  assert.equal(await within(a.up), true, a.output());
  const sockets = fs.readdirSync(runtime).filter((n) => n.startsWith("midnight-city-controller-lite-") && n.endsWith(".sock"));
  assert.equal(sockets.length, 1, fs.readdirSync(runtime).join(", "));
  const b = start(dir, { XDG_RUNTIME_DIR: runtime });
  assert.equal(await within(b.exit), LOCKED, b.output());
  await stop(a);
});

test("outside Windows: a runtime folder that is not private is not used", { skip: !posix }, async () => {
  const runtime = fs.mkdtempSync(path.join(scratch, "run-"));
  fs.chmodSync(runtime, 0o755);
  const dir = dataFolder(long);
  const a = start(dir, { XDG_RUNTIME_DIR: runtime });
  assert.equal(await within(a.up), true, a.output());
  assert.deepEqual(fs.readdirSync(runtime), []);
  await stop(a);
});

test("Linux: with neither, the abstract name, made from a private id that both servers agree on", { skip: process.platform !== "linux" }, async () => {
  const dir = dataFolder(long);
  const a = start(dir, { XDG_RUNTIME_DIR: undefined });
  const b = start(dir, { XDG_RUNTIME_DIR: undefined });
  // Started together on a new folder: one holds the lock, the other refuses.
  const [aUp, bUp] = await within(Promise.all([a.up, b.up]));
  assert.equal(Number(aUp) + Number(bUp), 1, `${a.output()}\n${b.output()}`);
  const loser = aUp ? b : a;
  assert.equal(await within(loser.exit), LOCKED, loser.output());
  const id = path.join(dir, "lock.id");
  assert.match(fs.readFileSync(id, "utf8"), /^[0-9a-f]{32}$/);
  assert.equal(fs.statSync(id).mode & 0o777, 0o600);
  await stop(aUp ? a : b);
});

test("Linux: a damaged lock.id is set aside and made anew", { skip: process.platform !== "linux" }, async () => {
  const dir = dataFolder(long);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "lock.id"), "not an id");
  const a = start(dir, { XDG_RUNTIME_DIR: undefined });
  assert.equal(await within(a.up), true, a.output());
  assert.match(fs.readFileSync(path.join(dir, "lock.id"), "utf8"), /^[0-9a-f]{32}$/);
  assert.equal(fs.readFileSync(path.join(dir, "lock.id.damaged"), "utf8"), "not an id");
  await stop(a);
});
