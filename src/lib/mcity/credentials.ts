import "server-only";

import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";

import { BASE_URL } from "./client";
import type { ClaimableResponse } from "./types";
import { shared } from "./shared";
import { writeAtomic } from "./write-atomic";
import { dataPath } from "./data-dir";
import { canSeal, seal, unseal } from "./seal";

/**
 * The API tokens this server may act with.
 *
 * Until now the only way in was MCITY_API_TOKENS, which meant editing a file
 * and restarting to add an agent. Tokens live here instead, next to the other
 * operator state, and the environment variable stays as an override for a
 * headless run.
 *
 * In the Windows app each token is sealed, with a key only this Windows
 * account can open (seal.ts): no passphrase to type, so the server still comes
 * back up unattended and resumes driving agents. A file from before that, or
 * one edited by hand, is sealed the first time it is read. Anywhere else the
 * tokens are plain text, deliberately: a passphrase typed at boot would stop
 * automation resuming, and the file is 0600 in a git-ignored directory.
 *
 * A token no key here opens — the folder copied from another PC, the Windows
 * account's own keys reset — is kept as it is and listed as locked, never
 * dropped: it may open again, and only the operator removes a key.
 *
 * A token never leaves this module. The browser is given `KeySummary`, which
 * carries a four-character tail and nothing else usable.
 */

const FILE = dataPath("credentials.json");

/** As long as the game client gives any read. */
const CLAIMABLE_TIMEOUT_MS = 15_000;

interface StoredKey {
  id: string;
  /** Null when it is sealed and cannot be opened here; `sealed` then keeps it as it was found. */
  token: string | null;
  sealed?: string;
  label: string;
  addedAtMs: number;
}

/** One key as the file has it: its token in plain text, or sealed. */
type KeyOnDisk = Omit<StoredKey, "token" | "sealed"> & { token?: string; sealed?: string };

/** Everything the browser is allowed to know about a key. */
export interface KeySummary {
  id: string;
  label: string;
  addedAtMs: number | null;
  /** Last four characters, so two keys can be told apart without revealing one. */
  hint: string;
  /** Which agents it controls, straight from the game. */
  agentIds: string[];
  /** False when the game no longer accepts it — expired, revoked, mistyped. */
  working: boolean;
  /** Sealed, and it cannot be opened here: to be added again. */
  locked: boolean;
  /** Environment keys are shown but cannot be deleted from the browser. */
  source: "file" | "environment";
}

const store = shared("credentials", () => ({
  cache: null as StoredKey[] | null,
  revision: -1,
  /** Changes to the file run one at a time, each on the list as the one before left it. */
  changing: Promise.resolve() as Promise<unknown>,
  /** The revision last found with a token to seal, so a write that fails is not tried at every read. */
  sealTried: -1,
}));

/**
 * The file's last-modified time, which stands in for a version.
 *
 * An in-process counter would only notice this server's own writes. The file
 * is also a thing an operator edits, restores from a backup, or mounts into a
 * container, and a key that needs a restart to be noticed is the restart we
 * were trying to avoid — restarting drops every lease. Missing file reads as
 * 0, which is a revision like any other.
 */
async function currentRevision(): Promise<number> {
  try {
    return (await stat(FILE)).mtimeMs;
  } catch {
    return 0;
  }
}

/** Moves whenever the stored keys could have changed, from any cause. */
export async function credentialsRevision(): Promise<number> {
  return currentRevision();
}

/**
 * Seals what is saved as soon as there is something to seal with. The reads do it as they come, but on a new install
 * the key comes some seconds after the start, and with the window closed nothing may read the keys again for hours.
 * Only the desktop app on Windows ever hands one over, and within a minute or so: then this stops looking.
 */
export function sealWhenPossible(): void {
  let looks = 0;
  const timer = setInterval(() => {
    if (canSeal()) void readAll();
    if (canSeal() || ++looks >= 40) clearInterval(timer);
  }, 3_000);
  timer.unref();
}

const sealedAs = (id: string) => `api-key:${id}`;

/**
 * The file's keys as they are, and whether any is there to be sealed (again): plain text, or sealed by an older key.
 * Throws when the file is there but cannot be read just now — a virus scan, a backup — which is not "no keys".
 */
async function readFileNow(): Promise<{ keys: StoredKey[]; toSeal: boolean }> {
  let toSeal = false;
  const keys: StoredKey[] = [];
  const text = await readFile(FILE, "utf8").catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return "[]";
    throw err;
  });
  try {
    const parsed = JSON.parse(text) as unknown;
    for (const k of (Array.isArray(parsed) ? parsed : []) as Partial<KeyOnDisk>[]) {
      if (typeof k?.id !== "string") continue;
      const rest = { id: k.id, label: typeof k.label === "string" ? k.label : "", addedAtMs: typeof k.addedAtMs === "number" ? k.addedAtMs : 0 };
      if (typeof k.token === "string" && k.token) {
        toSeal = true;
        keys.push({ ...rest, token: k.token });
      } else if (typeof k.sealed === "string" && k.sealed) {
        const opened = unseal(k.sealed, sealedAs(k.id));
        if (opened && !opened.current) toSeal = true;
        keys.push(opened ? { ...rest, token: opened.text } : { ...rest, token: null, sealed: k.sealed });
      }
    }
  } catch {
    // Hand-edited into something unreadable. Starting empty is right, as with
    // no file: the environment may still carry a token, and the setup screen
    // can say so.
    return { keys: [], toSeal: false };
  }
  return { keys, toSeal: toSeal && canSeal() };
}

async function readAll(): Promise<StoredKey[]> {
  const revision = await currentRevision();
  // A key to seal with may come after the first read (a new install): what was read before it is read again.
  const asKept = store.cache && store.revision === revision;
  if (asKept && !(canSeal() && store.sealTried !== revision)) return store.cache!;
  const read = await readFileNow().catch(() => null);
  // Out of reach for a moment: what was known stands, and the next look reads again.
  if (!read) return store.cache ?? [];
  const { keys, toSeal } = read;
  store.cache = keys;
  store.revision = revision;
  if (canSeal()) store.sealTried = revision;
  // Sealed before anything else is done with it. Failing that (a full or read-only disk) the keys still work, and
  // the next start tries again.
  if (toSeal) await change((now) => now).catch(() => undefined);
  return store.cache;
}

/** A key as it is written: sealed where it can be, and one that could not be opened exactly as it was found. */
function onDisk(k: StoredKey): KeyOnDisk {
  const rest = { id: k.id, label: k.label, addedAtMs: k.addedAtMs };
  if (k.token === null) return { ...rest, sealed: k.sealed };
  if (!canSeal()) return { ...rest, token: k.token };
  const sealed = seal(k.token, sealedAs(k.id));
  // Read back before the plain text is let go.
  if (unseal(sealed, sealedAs(k.id))?.text !== k.token) throw new Error("The key could not be sealed.");
  return { ...rest, sealed };
}

/** Change the list: `next` is given the file's keys as they are at its turn, so no change is written over another. */
async function change(next: (now: StoredKey[]) => StoredKey[]): Promise<void> {
  const run = store.changing.then(async () => {
    const keys = next((await readFileNow()).keys);
    await writeAtomic(FILE, JSON.stringify(keys.map(onDisk), null, 2));
    store.cache = keys;
    store.revision = await currentRevision();
    if (canSeal()) store.sealTried = store.revision;
  });
  store.changing = run.catch(() => undefined);
  return run;
}

function fromEnvironment(): string[] {
  const many = process.env.MCITY_API_TOKENS ?? "";
  const one = process.env.MCITY_API_TOKEN ?? "";
  return [...many.split(","), one].map((t) => t.trim()).filter(Boolean);
}

/**
 * Every token this server may act with: the environment first, so a headless
 * run behaves the same as it always did, then the stored ones. Duplicates are
 * dropped, because the same token twice would claim the same agents twice.
 */
export async function allTokens(): Promise<string[]> {
  const stored = (await readAll()).flatMap((k) => k.token ?? []);
  return [...new Set([...fromEnvironment(), ...stored])];
}

/** How many saved keys cannot be opened here. */
export async function lockedKeys(): Promise<number> {
  return (await readAll()).filter((k) => k.token === null).length;
}

/** Whether keys saved now are sealed for this Windows account, for the Keys page to say. */
export const keysAreSealed = canSeal;

/**
 * Which agents a token controls — or that the game refused the token, or
 * that it could not be asked. The last two are not the same: a refused key
 * controls nothing, but a key the game did not answer for a moment still
 * controls what it did a minute ago.
 */
export type Claimable = { kind: "ok"; agentIds: string[] } | { kind: "refused" } | { kind: "unreachable" };

export async function claimableStatus(token: string): Promise<Claimable> {
  try {
    const res = await fetch(`${BASE_URL}/api/local-control/claimable`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      cache: "no-store",
      // A read with no deadline could hold the whole key map — and every page
      // and loop waiting on it — for as long as the connection stayed open.
      // Out of time is "unreachable": the key keeps the agents it had.
      signal: AbortSignal.timeout(CLAIMABLE_TIMEOUT_MS),
    });
    if (res.status === 401 || res.status === 403) return { kind: "refused" };
    if (!res.ok) return { kind: "unreachable" };
    const { agentIds } = (await res.json()) as ClaimableResponse;
    return { kind: "ok", agentIds: agentIds ?? [] };
  } catch {
    return { kind: "unreachable" };
  }
}

/** Which agents a token controls, or null when the game will not say — refused or unreachable alike. */
export async function claimableFor(token: string): Promise<string[] | null> {
  const r = await claimableStatus(token);
  return r.kind === "ok" ? r.agentIds : null;
}

const tail = (token: string) => token.slice(-4).padStart(4, "•");

export async function listKeys(): Promise<KeySummary[]> {
  const stored = await readAll();
  const env = fromEnvironment();

  return Promise.all([
    // An environment token that is also in the file is listed once, as an
    // environment key, since that is the one that cannot be deleted here.
    ...env.map(async (token, i) => {
      const agentIds = await claimableFor(token);
      return {
        id: `env-${i}`,
        label: `Environment key ${i + 1}`,
        addedAtMs: null,
        hint: tail(token),
        agentIds: agentIds ?? [],
        working: agentIds !== null,
        locked: false,
        source: "environment" as const,
      };
    }),
    ...stored
      .filter((k) => k.token === null || !env.includes(k.token))
      .map(async (k) => {
        if (k.token === null) {
          return { id: k.id, label: k.label, addedAtMs: k.addedAtMs, hint: "", agentIds: [], working: false, locked: true, source: "file" as const };
        }
        const agentIds = await claimableFor(k.token);
        return {
          id: k.id,
          label: k.label,
          addedAtMs: k.addedAtMs,
          hint: tail(k.token),
          agentIds: agentIds ?? [],
          working: agentIds !== null,
          locked: false,
          source: "file" as const,
        };
      }),
  ]);
}

export type AddResult =
  | { ok: true; agentIds: string[] }
  | { ok: false; error: string };

/**
 * Checked against the game before it is kept. A token that cannot claim
 * anything is a typo or a dead key, and storing it would only produce an
 * agent list that is quietly missing someone.
 */
export async function addKey(rawToken: string, rawLabel: string): Promise<AddResult> {
  const token = rawToken.trim();
  if (!token) return { ok: false, error: "Paste a token first." };

  if ((await readAll()).some((k) => k.token === token) || fromEnvironment().includes(token)) {
    return { ok: false, error: "That token is already here." };
  }

  const agentIds = await claimableFor(token);
  if (agentIds === null) {
    return { ok: false, error: "The game would not accept that token. Check it and try again." };
  }
  if (agentIds.length === 0) {
    return { ok: false, error: "That token is valid but controls no live agents." };
  }

  const label = rawLabel.trim().slice(0, 60);
  const added: StoredKey = { id: randomUUID(), token, label: label || `Key ending ${tail(token)}`, addedAtMs: Date.now() };
  await change((now) => (now.some((k) => k.token === token) ? now : [...now, added]));
  return { ok: true, agentIds };
}

export async function removeKey(id: string): Promise<boolean> {
  if (!(await readAll()).some((k) => k.id === id)) return false;
  await change((now) => now.filter((k) => k.id !== id));
  return true;
}
