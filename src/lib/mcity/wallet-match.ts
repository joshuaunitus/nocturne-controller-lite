/**
 * Whether the wallet connected in the browser (1AM, or any wallet that speaks
 * Midnight's DApp connector) is the wallet an agent shows in the City — so
 * that "send from this agent's wallet" can only ever spend from the account
 * whose addresses that agent publishes.
 *
 * The three Midnight addresses are compared one by one, exactly: unshielded
 * (where NIGHT is held and sent from), Dust (which pays the fee) and shielded.
 * All three come from one wallet's keys, so they match together or the
 * published set is not this wallet. The Cardano address is the wallet's other
 * chain and is not compared.
 *
 * Pure, and safe to import from the page.
 */

import { NIGHT_TOKEN } from "./chain-view";
import { addressProblem, type AgentWallet } from "./wallet-rules";

export type MatchKey = "unshieldedAddress" | "dustAddress" | "shieldedAddress";

export const MATCH_FIELDS: { key: MatchKey; label: string; why: string }[] = [
  { key: "unshieldedAddress", label: "Unshielded", why: "NIGHT is held here, and sent from here" },
  { key: "dustAddress", label: "Dust", why: "the fee is paid from here" },
  { key: "shieldedAddress", label: "Shielded", why: "the same wallet's private side" },
];

export interface MatchRow {
  key: MatchKey;
  label: string;
  /** What the agent shows in the City. */
  published: string | null;
  /** What the connected wallet says its active account is. */
  connected: string | null;
  state: "same" | "different" | "unknown";
}

export interface WalletMatch {
  rows: MatchRow[];
  /** Every address both sides gave is the same, and the unshielded one is among them. */
  same: boolean;
  /** The unshielded addresses differ: plainly another account. */
  other: boolean;
}

/** Bech32m is one case; a wallet may show it in capitals. Nothing else is forgiven. */
const norm = (a: string | null | undefined) => (a ?? "").trim().toLowerCase() || null;

export function matchWallet(published: AgentWallet, connected: Partial<Record<MatchKey, string | null>>): WalletMatch {
  const rows = MATCH_FIELDS.map((f): MatchRow => {
    const p = norm(published[f.key]);
    const c = norm(connected[f.key]);
    return { key: f.key, label: f.label, published: p, connected: c, state: !p || !c ? "unknown" : p === c ? "same" : "different" };
  });
  const un = rows[0];
  return {
    rows,
    same: un.state === "same" && rows.every((r) => r.state !== "different"),
    other: un.state === "different",
  };
}

/** NIGHT has six decimals: "5" is 5,000,000 STAR, "0.25" is 250,000. Returns the STAR, or why not. */
export function parseNight(text: string): { star: bigint } | { why: string } {
  const t = text.replace(/[,\s_]/g, "");
  if (!t) return { why: "Say how much." };
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(t);
  if (!m) return { why: /\.\d{7,}$/.test(t) ? "NIGHT has at most six decimals." : "A plain amount, like 5 or 0.25." };
  const star = BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0") || "0");
  if (star <= 0n) return { why: "More than nothing." };
  return { star };
}

/** A recipient's shape: a whole Preview unshielded address, or why not. */
export const recipientProblem = (address: string): string | null => addressProblem("mn_addr_preview1", address);

/** A balance as a wallet hands it over: bigint, or a string or number of one. */
export function toBig(v: unknown): bigint | null {
  try {
    if (typeof v === "bigint") return v;
    if (typeof v === "number" && Number.isFinite(v)) return BigInt(Math.trunc(v));
    if (typeof v === "string" && /^-?\d+$/.test(v.trim())) return BigInt(v.trim());
  } catch {
    // Not a whole number.
  }
  return null;
}

/**
 * The wallet's NIGHT, from its unshielded balances by token type. The
 * indexer names NIGHT by 64 zeros; a wallet that names it some other way is
 * not guessed at — `known` is false, and nothing is sent until it is.
 */
export function nightIn(balances: Record<string, unknown> | null): { star: bigint; known: boolean; types: string[] } {
  const types = balances ? Object.keys(balances) : [];
  const key = types.find((k) => k.toLowerCase().replace(/^0x/, "") === NIGHT_TOKEN);
  if (key) return { star: toBig(balances![key]) ?? 0n, known: true, types };
  // No NIGHT key at all: known to be none only when the wallet holds nothing unshielded.
  return { star: 0n, known: types.length === 0, types };
}

export const NIGHT_TYPE = NIGHT_TOKEN;
