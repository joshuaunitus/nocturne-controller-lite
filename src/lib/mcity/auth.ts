import {
  createHmac,
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
} from "node:crypto";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { writeAtomic } from "./write-atomic";
import { dataPath } from "./data-dir";

/**
 * The one password that guards this server, and the sessions it issues.
 *
 * One operator, so this is a shared secret rather than a user table — accounts
 * would be ceremony around a single person. The password is never stored, only
 * an scrypt hash of it, and a session is a signed statement rather than a row
 * in a table: the proxy can check one with arithmetic, which it has to, since
 * Next's own guidance is that a proxy must not lean on shared module state.
 * Sessions therefore also survive a restart, unlike the game leases.
 *
 * No "server-only" import here: this module is used from proxy.ts, which is
 * server code but outside the app graph that marker is written for.
 */

const FILE = dataPath("auth.json");
const scrypt = promisify(scryptCb) as (
  secret: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

const KEY_LEN = 64;
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * A name of Lite's own. Browsers keep cookies by host and ignore the port, so
 * two apps side by side on one machine or NAS would share one cookie under the
 * same name.
 * Each install signs with its own secret and rejects the other's, so signing
 * in to one would sign the browser out of the other, back and forth.
 */
export const SESSION_COOKIE = "mc_lite_session";

interface AuthFile {
  /** "<saltHex>:<keyHex>", or null before a password has been set. */
  passwordHash: string | null;
  /**
   * Signs sessions. Rolled whenever the password changes, which is what
   * signs every existing session out — the point of changing it.
   */
  sessionSecret: string;
}

async function read(): Promise<AuthFile> {
  try {
    const parsed = JSON.parse(await readFile(FILE, "utf8")) as Partial<AuthFile>;
    if (typeof parsed.sessionSecret === "string" && parsed.sessionSecret.length > 0) {
      return {
        passwordHash: typeof parsed.passwordHash === "string" ? parsed.passwordHash : null,
        sessionSecret: parsed.sessionSecret,
      };
    }
  } catch {
    // Absent or unreadable. Either way there is no password yet, which is a
    // legitimate state: on loopback the app runs without one.
  }
  return { passwordHash: null, sessionSecret: "" };
}

async function write(next: AuthFile): Promise<void> {
  await writeAtomic(FILE, JSON.stringify(next, null, 2));
}

/** The fewest characters a password may have, whether set in the browser or as MCITY_AUTH_PASSWORD. */
export const MIN_PASSWORD = 8;

/**
 * Why MCITY_AUTH_PASSWORD cannot be used, or null. One shorter than the browser allows was taken until 2026-12-17
 * (a peer review signed in with three letters). It is not taken now, and nobody can sign in until it is longer:
 * the server stays closed rather than open behind a guessable password.
 */
export function envPasswordProblem(): string | null {
  const env = process.env.MCITY_AUTH_PASSWORD;
  return env && env.length < MIN_PASSWORD
    ? `MCITY_AUTH_PASSWORD is shorter than ${MIN_PASSWORD} characters, so it is not accepted. Set a longer one and restart Lite.`
    : null;
}

export async function isPasswordSet(): Promise<boolean> {
  if (process.env.MCITY_AUTH_PASSWORD) return true;
  return (await read()).passwordHash !== null;
}

export async function setPassword(plain: string): Promise<void> {
  const salt = randomBytes(16);
  const key = await scrypt(plain, salt, KEY_LEN);
  // A fresh session secret, so setting or changing the password ends every
  // session that was open under the old one.
  await write({
    passwordHash: `${salt.toString("hex")}:${key.toString("hex")}`,
    sessionSecret: randomBytes(32).toString("hex"),
  });
}

export async function verifyPassword(plain: string): Promise<boolean> {
  const envPassword = process.env.MCITY_AUTH_PASSWORD;
  if (envPassword) {
    if (envPasswordProblem()) return false;
    const a = Buffer.from(plain);
    const b = Buffer.from(envPassword);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  const { passwordHash } = await read();
  if (!passwordHash) return false;
  const [saltHex, keyHex] = passwordHash.split(":");
  if (!saltHex || !keyHex) return false;
  const expected = Buffer.from(keyHex, "hex");
  const actual = await scrypt(plain, Buffer.from(saltHex, "hex"), expected.length);
  return timingSafeEqual(expected, actual);
}

/**
 * The environment password has no file behind it, so it needs a secret to sign
 * with. One is minted and kept the first time it is wanted; without this a
 * headless run could log in and then fail to recognise its own cookie.
 */
async function sessionSecret(): Promise<string> {
  const current = await read();
  if (current.sessionSecret) return current.sessionSecret;
  const secret = randomBytes(32).toString("hex");
  await write({ ...current, sessionSecret: secret });
  return secret;
}

const sign = (payload: string, secret: string) =>
  createHmac("sha256", secret).update(payload).digest("hex");

export async function issueSession(): Promise<{ value: string; maxAgeSeconds: number }> {
  const secret = await sessionSecret();
  const expires = String(Date.now() + SESSION_MS);
  return {
    value: `${expires}.${sign(expires, secret)}`,
    maxAgeSeconds: Math.floor(SESSION_MS / 1000),
  };
}

export async function verifySession(token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const [expires, mac] = token.split(".");
  if (!expires || !mac) return false;
  if (!Number.isFinite(Number(expires)) || Number(expires) < Date.now()) return false;

  const { sessionSecret: secret } = await read();
  if (!secret) return false;
  const expected = Buffer.from(sign(expires, secret), "hex");
  const actual = Buffer.from(mac, "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/**
 * Whether this request may go through without a password at all.
 *
 * Only a loopback install with no password set — and only one that is really
 * unreachable from the network, which the Host header cannot establish on its
 * own: a client can send "Host: localhost" from anywhere, and Next fills in
 * X-Forwarded-For only when the client has not already sent one. What cannot
 * be forged is the address the server listens on. `npm run dev` and `npm start`
 * bind to 127.0.0.1, so on those the network never reaches this check. A
 * container cannot bind that way and still be reached from its host — traffic
 * from the host arrives from the bridge — so the image sets
 * MCITY_NETWORK_FACING, as should anything else that listens more widely.
 */
export async function passwordWaived(host: string | null): Promise<boolean> {
  if (process.env.MCITY_NETWORK_FACING === "1") return false;
  return !(await isPasswordSet()) && isLoopbackHost(host);
}

/**
 * The gate's rule, applied again by the handlers that act on the world.
 *
 * The proxy already covers these. It is one matcher typo away from covering
 * less than it appears to, and Next has shipped proxy-bypass advisories
 * before, so the routes that can move an agent or spend its crystal do not
 * take the gate's word for it.
 */
export async function isAuthorized(req: Request): Promise<boolean> {
  const cookie = req.headers.get("cookie") ?? "";
  const match = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]*)`).exec(cookie);
  if (await verifySession(match?.[1])) return true;
  // The no-password loopback install, which the gate lets through too.
  return passwordWaived(req.headers.get("host"));
}

/**
 * Whether the Host header names this machine.
 *
 * One-sided evidence. A request that reached us at 192.168.1.5 plainly did not
 * come from here, and a browser cannot be made to lie about the host it is
 * talking to — which is what stops DNS rebinding. But a client other than a
 * browser can send any Host it likes, so "localhost" here proves nothing on
 * its own. passwordWaived is where that gap is closed.
 */
export function isLoopbackHost(host: string | null): boolean {
  if (!host) return false;
  // Strip the port; IPv6 literals arrive bracketed, as [::1]:3002.
  const name = host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  return name === "localhost" || name === "127.0.0.1" || name === "::1";
}
