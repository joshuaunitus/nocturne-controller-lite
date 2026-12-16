/**
 * What the controller reads about an agent's wallet from the Midnight chain
 * itself, as opposed to what the City says about it. Shared by the server
 * reader (chain.ts) and the page, so nothing here may need the server.
 *
 * Amounts travel as decimal strings in each resource's smallest unit, since
 * they outgrow a JavaScript number: NIGHT in STAR (1 NIGHT = 10^6 STAR), Dust
 * in SPECK (1 DUST = 10^15 SPECK).
 */

/** NIGHT's token type on Midnight: 32 zero bytes. */
export const NIGHT_TOKEN = "0".repeat(64);

/** The network the reader is pointed at; every City wallet seen so far is on it. */
export const CHAIN_NAME = "Preview";

export interface ChainTip {
  height: number;
  atMs: number;
  protocolVersion: number;
}

/** One transaction that touched the address, seen from the address. */
export interface ChainTx {
  id: number;
  hash: string;
  height: number;
  atMs: number;
  /** The ledger's verdict ("SUCCESS", "PARTIAL_SUCCESS", "FAILURE"); null when the indexer gives none. */
  status: string | null;
  /** The whole transaction's fee in SPECK — paid by whoever paid it, which need not be this address. */
  feeSpeck: string | null;
  /** NIGHT in minus NIGHT out for this address, in STAR; negative when it sent. */
  night: string;
  /** The same for any other unshielded token it moved. */
  others: { tokenType: string; net: string }[];
}

/** An unshielded address's coins and history, all of it public. */
export interface UnshieldedView {
  address: string;
  txCount: number;
  night: {
    /** Unspent NIGHT, in STAR. */
    balance: string;
    /** The part of it registered to generate Dust, in STAR. */
    registered: string;
    utxos: number;
  };
  /** Unspent balances of every other unshielded token. */
  tokens: { tokenType: string; balance: string }[];
  /** Newest first, at most the last 30. */
  history: ChainTx[];
}

/** Dust generated from NIGHT held on Cardano (cNIGHT), by the wallet's Cardano stake key. */
export interface CardanoDust {
  rewardAddress: string;
  registered: boolean;
  dustAddress: string | null;
  /** cNIGHT backing the generation, in STAR. */
  nightBalance: string;
  /** SPECK per second. */
  generationRate: string;
  maxCapacity: string;
  currentCapacity: string;
}

export interface AgentChainView {
  readAtMs: number;
  tip: ChainTip | null;
  /** "managed_custody" (a City wallet) or "external_display" (published); null with no wallet. */
  walletKind: string | null;
  /** What the City last said the balance was, for a City wallet. */
  cityBalance: { star: string; observedAtMs: number | null } | null;
  unshielded: UnshieldedView | null;
  cardanoDust: CardanoDust | null;
  /** Reads that failed or were skipped, in words; the rest of the view still stands. */
  problems: string[];
  /**
   * Which indexer hosts served the reads, and — when one did not answer and
   * another took over — what happened, in words. Absent from views read
   * before there were two hosts.
   */
  indexer?: { used: string[]; note: string | null };
}

/**
 * "5,500", "0.548", "-20": an amount in a smallest unit, in whole units, with
 * at most `maxFraction` decimals and none trailing. A nonzero amount too small
 * to show says so ("<0.0001") rather than reading as nothing.
 */
export function formatUnits(value: string | bigint, decimals: number, maxFraction: number): string {
  let v: bigint;
  try {
    v = typeof value === "bigint" ? value : BigInt(value);
  } catch {
    return String(value);
  }
  const negative = v < 0n;
  const abs = negative ? -v : v;
  const unit = 10n ** BigInt(decimals);
  const whole = abs / unit;
  const fraction = (abs % unit).toString().padStart(decimals, "0").slice(0, maxFraction).replace(/0+$/, "");
  if (whole === 0n && !fraction && abs !== 0n) return `${negative ? "-" : ""}<0.${"0".repeat(Math.max(0, maxFraction - 1))}1`;
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${grouped}${fraction ? `.${fraction}` : ""}`;
}

export const formatNight = (star: string | bigint) => formatUnits(star, 6, 6);
export const formatDust = (speck: string | bigint) => formatUnits(speck, 15, 4);
