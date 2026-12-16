import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Secrets in the data folder, unreadable to anyone but this user of this computer.
 *
 * The key that seals them is the desktop app's: on Windows its main process
 * keeps one that only this Windows account can open (desktop/seal.cjs) and
 * hands it over in memory as the server starts (desktop/server-entry.cjs),
 * never in a file or the environment. So a copied data folder, a backup or
 * another account on the same PC holds nothing that can act for an agent. A
 * program already running as this user is not kept out: nothing an app that
 * must start unattended can do would keep it out.
 *
 * With no key — Linux, the Docker image, `npm run dev` — nothing is sealed,
 * and the files are as they always were: this user's alone (0600).
 *
 * The keys are read afresh each time, since the first one may come a little
 * after the server on a new install. The first seals; the rest are older ones
 * that still open what they sealed.
 */

const MARK = "v1:";
const IV_BYTES = 12;
const TAG_BYTES = 16;

function sealKeys(): Buffer[] {
  const held = (globalThis as typeof globalThis & { __mcityLiteSealKeys?: unknown }).__mcityLiteSealKeys;
  return Array.isArray(held) ? held.filter((k): k is Buffer => Buffer.isBuffer(k) && k.length === 32) : [];
}

/** Whether what is saved now is sealed. */
export const canSeal = (): boolean => sealKeys().length > 0;

/** `about` is bound in: what was sealed as one thing does not open as another. Throws with no key to seal with. */
export function seal(text: string, about: string): string {
  const [key] = sealKeys();
  if (!key) throw new Error("There is no key to seal with.");
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(about, "utf8"));
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return MARK + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

/** What was sealed, and whether by the key now in use; null when no key here opens it, or it was changed. */
export function unseal(sealed: string, about: string): { text: string; current: boolean } | null {
  if (!sealed.startsWith(MARK)) return null;
  const raw = Buffer.from(sealed.slice(MARK.length), "base64url");
  if (raw.length < IV_BYTES + TAG_BYTES) return null;
  for (const [i, key] of sealKeys().entries()) {
    try {
      const open = createDecipheriv("aes-256-gcm", key, raw.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES })
        .setAAD(Buffer.from(about, "utf8"))
        .setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
      return { text: Buffer.concat([open.update(raw.subarray(IV_BYTES + TAG_BYTES)), open.final()]).toString("utf8"), current: i === 0 };
    } catch {
      // Not this key's.
    }
  }
  return null;
}
