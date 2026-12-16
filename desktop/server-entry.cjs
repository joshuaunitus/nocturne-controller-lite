// @ts-check
"use strict";

/**
 * Lite's server, inside the desktop app.
 *
 * The app's main process starts this in an Electron utility process (main.cjs,
 * startServer): a child that dies with the app, so a server can never outlive
 * the window and tray that let you stop it. It is handed the path of the
 * standalone server Next built (process.argv[2]) and an environment already
 * cleaned and filled in: HOSTNAME=127.0.0.1, PORT, and MCITY_DATA_DIR — the
 * folder in the user's profile where keys, switches and logs live.
 *
 * Five jobs before the server itself:
 *
 * 1. One server per data folder. It holds a lock for as long as it runs — on
 *    Windows a file in the data folder kept open with no sharing, elsewhere a
 *    socket that answers, in the data folder or this user's own runtime
 *    folder — and a second server finding the lock held refuses to start
 *    (exit code 3), since two servers on the same keys fight over the agents'
 *    control. The operating system lets go of the lock the moment a server
 *    ends, however it ends: the file is closed with its process, and a socket
 *    file left behind by a crash answers nobody, so it is cleared. Both live
 *    where only this user can reach. (0.1.1's lock file held a process id
 *    instead, which after a restart can belong to any other program — and
 *    then kept the app from starting. Such a file is cleared.)
 * 2. A way to stop that saves. On Windows, killing a process runs none of its
 *    exit handlers — and the history files are flushed in one (persist.ts).
 *    So the main process asks first: "quit" on the parent port, answered with
 *    process.exit(0), which runs them. A signal — Linux's logout, a kill —
 *    does the same, through the handlers in src/instrumentation.ts; Next's own
 *    are kept out (NEXT_MANUAL_SIG_HANDLE), because they wait for every open
 *    connection to close first, and the pages' live streams never do.
 * 3. Files for this user alone. Outside Windows, everything the server writes
 *    — keys, sessions, history — is made unreadable to anyone else (umask 077),
 *    and the data folder itself is 0700.
 * 4. A word about the runtime, so the main process can refuse a Node too old
 *    for Lite before anything goes wrong in a stranger way.
 * 5. The key that opens the saved API keys (seal.cjs), waited for from the main
 *    process and left on globalThis for src/lib/mcity/seal.ts: the server takes
 *    up the agents' switches as it starts, and needs their keys to.
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

/** Exit codes the main process reads. */
const LOCKED = 3;
const NO_SERVER = 4;

/** How long the key is waited for. It comes with the start itself; without it, sealed keys stay shut. */
const SEAL_WAIT_MS = 15_000;

const posix = process.platform !== "win32";
const parent = process.parentPort;
const serverJs = process.argv[2];
const dataDir = process.env.MCITY_DATA_DIR;

if (!serverJs || !fs.existsSync(serverJs) || !dataDir || !path.isAbsolute(dataDir)) {
  console.error(`Cannot start: server ${serverJs ?? "(none)"}, data folder ${dataDir ?? "(none)"}.`);
  process.exit(NO_SERVER);
}
const dir = path.resolve(dataDir);

// 3. Private files, from the first one on.
if (posix) process.umask(0o077);
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
if (posix) {
  try {
    // A folder made by an older version, or by hand, has whatever mode it was given.
    fs.chmodSync(dir, 0o700);
  } catch {
    // A file system without modes (FAT, some network drives): nothing to set.
  }
}

// 2. Quit when asked, with the exit handlers run — listened for at once, so a
// quit during start-up is heard too. A write already under way (a key just
// added) is let finish first, two seconds at most: src/lib/mcity/write-atomic.ts
// leaves its settleWrites on globalThis once loaded. Asked twice, it goes at once.
let quitAsked = false;
/** @type {(value?: unknown) => void} */
let sealCame = () => {};
/** Settles with the main process's first word on the key — which may be that there is none — or after a while without one. */
const seal = new Promise((resolve) => {
  sealCame = resolve;
  // Started without the app (a test, a terminal): nobody to wait for.
  if (parent) setTimeout(resolve, SEAL_WAIT_MS).unref();
  else resolve(undefined);
});
parent?.on("message", (e) => {
  // 5. Sent again once there is one, on a new install.
  if (e.data?.type === "seal" && Array.isArray(e.data.keys)) {
    const held = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (globalThis));
    held.__mcityLiteSealKeys = e.data.keys.map((/** @type {string} */ k) => Buffer.from(k, "base64"));
    sealCame();
    return;
  }
  if (e.data !== "quit") return;
  if (quitAsked) process.exit(0);
  quitAsked = true;
  const settle = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (globalThis)).__mcityLiteSettleWrites;
  if (typeof settle !== "function") process.exit(0);
  else Promise.resolve(settle(2_000)).finally(() => process.exit(0));
});

// 4. The runtime, for the main process to check.
parent?.postMessage({
  type: "runtime",
  node: process.versions.node,
  fetch: typeof fetch === "function",
  webSocket: typeof WebSocket === "function",
});

/* ---------- 1. The lock ---------- */

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (/** @type {string} */ s) => crypto.createHash("sha256").update(s).digest("hex");

/**
 * Windows: running.lock in the data folder, opened with no sharing at all
 * (libuv's UV_FS_O_EXLOCK flag, which Node passes through) and never closed.
 * Until this process ends, however it ends, every other open of the file
 * fails — a second server's included — and no other account can reach a file
 * in this user's local profile. A program that has it open for a moment (a
 * virus scanner) makes it busy too, so a busy file is tried a few times.
 * @returns {Promise<boolean>} whether it is held now
 */
async function holdLockFile() {
  const UV_FS_O_EXLOCK = 0x10000000;
  const file = path.join(dir, "running.lock");
  for (let attempt = 0; ; attempt++) {
    try {
      fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_CREAT | UV_FS_O_EXLOCK, 0o600);
      return true;
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== "EBUSY") throw err;
      if (attempt >= 5) return false;
      await sleep(300);
    }
  }
}

/**
 * A random id kept in the data folder (lock.id), for the one lock address
 * another account could otherwise work out (lockAddresses). The folder is this
 * user's alone, so only they can know it. Created exclusively, so of two
 * servers starting at once the first one's id stays and both use it; a file
 * just created may not hold its id yet, so it is read again for a moment
 * before it counts as damaged — and then it is set aside and made anew.
 */
async function lockSecret() {
  const file = path.join(dir, "lock.id");
  const read = () => {
    try {
      const id = fs.readFileSync(file, "utf8").trim();
      return /^[0-9a-f]{32}$/.test(id) ? id : null;
    } catch {
      return null;
    }
  };
  for (let attempt = 0; attempt < 12; attempt++) {
    const kept = read();
    if (kept) return kept;
    if (!fs.existsSync(file)) {
      try {
        fs.writeFileSync(file, crypto.randomBytes(16).toString("hex"), { mode: 0o600, flag: "wx" });
      } catch {
        // Made by another server in between, or a folder that cannot be written.
      }
    } else if (attempt === 10) {
      // Damaged, it seems — unless another server has made it just now: one last look first.
      await sleep(25);
      if (read()) continue;
      try {
        fs.renameSync(file, path.join(dir, "lock.id.damaged"));
      } catch {
        // Gone already.
      }
    } else {
      await sleep(25);
    }
  }
  return read() ?? "";
}

/** Whether a folder is this user's alone (as XDG_RUNTIME_DIR must be). @param {string} folder */
function privateFolder(folder) {
  try {
    const s = fs.statSync(folder);
    return s.isDirectory() && s.uid === process.getuid?.() && (s.mode & 0o077) === 0;
  } catch {
    return false;
  }
}

/**
 * Outside Windows, where the lock's socket may be, in order — the first that
 * can hold one is used:
 * - server.sock in the data folder, which no other account can reach;
 * - this user's runtime folder ($XDG_RUNTIME_DIR, private by the spec), for a
 *   data folder whose path is too long for a socket or on a file system that
 *   cannot hold one (a FAT or network drive);
 * - failing both, Linux's abstract namespace (on macOS, this user's temporary
 *   folder), named from the folder and lock.id. Any account can see a name
 *   there while it is in use, and could take it once this server has gone —
 *   which is why it comes last.
 * @returns {AsyncGenerator<string>}
 */
async function* lockAddresses() {
  const own = path.join(dir, "server.sock");
  if (Buffer.byteLength(own) <= 100) yield own;
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (runtime && path.isAbsolute(runtime) && privateFolder(runtime)) {
    const inRuntime = path.join(runtime, `midnight-city-controller-lite-${sha256(dir).slice(0, 24)}.sock`);
    if (Buffer.byteLength(inRuntime) <= 100) yield inRuntime;
  }
  const id = sha256(`${dir}\n${await lockSecret()}`).slice(0, 32);
  yield process.platform === "linux" ? `\0midnight-city-controller-lite-${id}` : path.join(os.tmpdir(), `midnight-city-controller-lite-${id}.sock`);
}

/** This server's own word, which its lock socket says to whoever connects: how it knows the socket at a path is its own. */
const token = crypto.randomBytes(16).toString("hex");

/**
 * Listens at the address for as long as this process lives: an open handle
 * keeps its server, with no reference needed (as `http.createServer().listen()`
 * does).
 * @param {string} address @returns {Promise<void>}
 */
function listen(address) {
  return new Promise((resolve, reject) => {
    // A connection is only ever the question "is anyone here?" (answers) or
    // "who?" (whoAnswers): answered with this server's token, then closed.
    const server = net.createServer((socket) => {
      socket.on("error", () => {});
      socket.end(`${token}\n`);
    });
    server.once("error", reject);
    server.listen(address, () => {
      server.removeListener("error", reject);
      // The lock is held while the server runs; it never keeps it running.
      server.unref();
      resolve();
    });
  });
}

/** The token the server at this address gives, or null for none (or no answer in two seconds). @param {string} address @returns {Promise<string | null>} */
function whoAnswers(address) {
  return new Promise((resolve) => {
    const socket = net.connect(address);
    let said = "";
    const done = (/** @type {string | null} */ who) => {
      socket.destroy();
      resolve(who);
    };
    socket.setEncoding("utf8");
    socket.on("data", (c) => {
      said += c;
      if (said.includes("\n")) done(said.split("\n")[0]);
    });
    socket.once("end", () => done(said.split("\n")[0] || null));
    socket.once("error", () => done(null));
    socket.setTimeout(2_000, () => done(null));
  });
}

/** Whether a live server answers at this address. Slow to answer is still there. @param {string} address */
function answers(address) {
  return new Promise((resolve) => {
    const socket = net.connect(address);
    const done = (/** @type {boolean} */ alive) => {
      socket.destroy();
      resolve(alive);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.setTimeout(2_000, () => done(true));
  });
}

/**
 * 0.1.1's lock file — a process id — is simply cleared. No 0.1.1 server can
 * be running on this folder: the app takes Electron's single-instance lock on
 * the same profile before it starts a server, in 0.1.1 as now. And the id it
 * holds proves nothing: after a restart (or a Fast Startup "shut down", which
 * keeps the uptime counting) it can belong to any program of this user's,
 * which kept 0.1.1 from starting at all.
 */
function oldLockHeld() {
  fs.rmSync(path.join(dir, "server.lock"), { force: true });
  return false;
}

/** @returns {Promise<boolean>} whether this server holds the data folder's lock now */
async function takeLock() {
  if (oldLockHeld()) return false;
  if (!posix) return holdLockFile();
  /** @type {unknown} */
  let lastError = null;
  for await (const address of lockAddresses()) {
    let cleared = false;
    try {
      await listen(address);
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== "EADDRINUSE") {
        // Not a lock taken: a place a socket cannot be. Try the next.
        lastError = err;
        continue;
      }
      // An abstract socket exists only while its server does; only a socket
      // file can be left by one that crashed, and then nothing answers.
      if (!address.endsWith(".sock") || (await answers(address))) return false;
      fs.rmSync(address, { force: true });
      cleared = true;
      try {
        await listen(address);
      } catch {
        // Taken in the meantime, by a server starting at the same moment.
        return false;
      }
    }
    if (address.endsWith(".sock")) {
      if (cleared) {
        // Two servers that found the same stale socket can both clear it, the
        // later one's clearing taking the earlier one's new socket with it. A
        // moment later only one socket file is there, and whoever connects to
        // it hears its server's token: that server goes on, the other stops.
        await sleep(150 + Math.floor(Math.random() * 150));
        if ((await whoAnswers(address)) !== token) return false;
      }
      // The socket file as it is now — its server's own, as just shown — so the
      // way out removes it only while it still is (another server may have
      // its own there by then).
      const id = (/** @type {fs.BigIntStats} */ s) => `${s.dev}:${s.ino}`;
      const mine = id(fs.statSync(address, { bigint: true }));
      process.once("exit", () => {
        try {
          if (id(fs.statSync(address, { bigint: true })) === mine) fs.rmSync(address, { force: true });
        } catch {
          // Gone already; nothing must stop the other exit handlers (the history's save among them).
        }
      });
    }
    return true;
  }
  throw lastError ?? new Error("no place for the lock");
}

/* ---------- Start ---------- */

takeLock().then(
  async (held) => {
    if (!held) {
      console.error(`Another Controller Lite server is already using ${dir}.`);
      process.exit(LOCKED);
    }
    // The server. It changes into its own folder, reads HOSTNAME and PORT, and
    // starts listening; Lite's instrumentation resumes whatever was running,
    // and handles the signals Next is told here to leave alone.
    process.env.NEXT_MANUAL_SIG_HANDLE = "true";
    await seal;
    require(/** @type {string} */ (serverJs));
  },
  (err) => {
    console.error(`Cannot take the data folder's lock: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  },
);
