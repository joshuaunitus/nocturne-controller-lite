// @ts-check
"use strict";

/**
 * The key that seals the API keys Lite saves (src/lib/mcity/seal.ts), kept so
 * that only this Windows account can use it.
 *
 * It is 32 random bytes, kept in the data folder (seal.json) only as Windows
 * gives it back encrypted: Electron's safeStorage, whose own key Windows
 * protects for the signed-in account (DPAPI) and Electron keeps in "Local
 * State", in the app's profile. The main process opens it at each start and
 * hands it to the server in memory (main.cjs, startServer).
 *
 * Three things can go wrong, and none may cost a key that could still be opened:
 *
 * - On a new install Electron may not have written its own key to the disk
 *   yet. What is sealed before that would be lost if the app ended first, so
 *   nothing is made until it is there (`later`).
 * - seal.json's key may not open: the folder came from another PC or account,
 *   or "Local State" was lost. A new one is made and the old kept beside it,
 *   tried again at every start — Windows can refuse for a moment, too. What
 *   the old one sealed stays as it is, and the Keys page says so.
 * - seal.json may be unreadable: it is set aside, not written over.
 *
 * Apart from main.cjs so it can be tested without Electron.
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const KEY_BYTES = 32;
/** Old keys kept to try again. */
const OLDER_MAX = 4;
const TRIES = 3;

/**
 * The part of Electron's safeStorage used here.
 * @typedef {{
 *   isAsyncEncryptionAvailable: () => Promise<boolean>,
 *   encryptStringAsync: (text: string) => Promise<Buffer>,
 *   decryptStringAsync: (sealed: Buffer) => Promise<{ result: string, shouldReEncrypt: boolean }>,
 * }} Storage
 */
/** @typedef {{ v: 1, key: string, older: string[] }} Saved seal.json: each key as Windows encrypted it, in base64. */
/** @typedef {{ keys: string[], later: boolean, note: string }} Opened the keys in base64, the one in use first; `later`: ask again in a moment. */

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const isKey = (/** @type {string} */ key) => Buffer.from(key, "base64").length === KEY_BYTES;

/** Whether Electron's own key is on the disk, so that what it encrypts can be opened at the next start. @param {string} localState */
function electronKeySaved(localState) {
  try {
    const key = JSON.parse(fs.readFileSync(localState, "utf8"))?.os_crypt?.encrypted_key;
    return typeof key === "string" && key.length > 0;
  } catch {
    return false;
  }
}

/** Written whole or not at all. @param {string} file @param {Saved} saved */
function write(file, saved) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(saved, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** @param {string} file @returns {Saved | null} null for none; one that makes no sense is set aside first */
function read(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT") return null;
    throw err;
  }
  try {
    const saved = JSON.parse(text);
    if (typeof saved?.key === "string" && saved.key) {
      const older = Array.isArray(saved.older) ? saved.older.filter((/** @type {unknown} */ k) => typeof k === "string" && k) : [];
      return { v: 1, key: saved.key, older };
    }
  } catch {
    // Not JSON.
  }
  fs.renameSync(file, `${file}.damaged-${Date.now()}`);
  return null;
}

/**
 * @param {{ storage: Storage, dataDir: string, localState: string, waitMs?: number }} o
 * @returns {Promise<Opened>}
 */
async function openSeal({ storage, dataDir, localState, waitMs = 300 }) {
  const file = path.join(dataDir, "seal.json");

  /** @param {string} kept @param {number} tries */
  const open = async (kept, tries) => {
    for (let n = 1; ; n++) {
      try {
        const { result, shouldReEncrypt } = await storage.decryptStringAsync(Buffer.from(kept, "base64"));
        return isKey(result) ? { key: result, again: shouldReEncrypt } : null;
      } catch {
        if (n >= tries) return null;
        await sleep(waitMs);
      }
    }
  };
  /** Encrypted by Windows, and opened again before it is relied on. @param {string} key */
  const keep = async (key) => {
    const kept = (await storage.encryptStringAsync(key)).toString("base64");
    if ((await open(kept, 1))?.key !== key) throw new Error("Windows did not give back what it encrypted");
    return kept;
  };

  try {
    if (!(await storage.isAsyncEncryptionAvailable())) return { keys: [], later: false, note: "Windows cannot encrypt here: keys are kept in plain text" };

    const saved = read(file);
    const now = saved ? await open(saved.key, TRIES) : null;
    /** @type {string[]} */
    const older = [];
    for (const kept of saved?.older ?? []) {
      const opened = await open(kept, 1);
      if (opened) older.push(opened.key);
    }

    if (now) {
      // Windows or Electron has a newer key of its own to keep it with. Failing that, it opens as it is.
      if (now.again && saved) await keep(now.key).then((key) => write(file, { ...saved, key })).catch(() => undefined);
      return { keys: [now.key, ...older], later: false, note: "keys are sealed for this Windows account" };
    }

    if (!electronKeySaved(localState)) return { keys: older, later: true, note: "waiting for Electron to save its own key before sealing any" };
    const key = crypto.randomBytes(KEY_BYTES).toString("base64");
    write(file, { v: 1, key: await keep(key), older: saved ? [saved.key, ...saved.older].slice(0, OLDER_MAX) : [] });
    return {
      keys: [key, ...older],
      later: false,
      note: saved ? "the last key could not be opened by this Windows account: a new one seals from here on" : "keys are sealed for this Windows account from here on",
    };
  } catch (err) {
    return { keys: [], later: false, note: `could not seal keys: ${err instanceof Error ? err.message : String(err)}` };
  }
}

module.exports = { openSeal };
