/**
 * A wallet an agent shows in the City. The City makes one for a hosted agent
 * (`managed_custody`: it holds the keys, shows a NIGHT balance, and can send);
 * an owner who runs the agent's wallet themselves can instead publish its
 * public addresses for display (`external_display`: the City holds nothing,
 * shows no balance and can send nothing). Publishing replaces a City wallet
 * and blocks its sends.
 */
export interface AgentWallet {
  walletKind: string;
  unshieldedAddress?: string;
  shieldedAddress?: string;
  dustAddress?: string;
  cardanoAddress?: string;
  asset?: string;
  /** A City wallet's balance as the City last saw it, in the asset's smallest unit; null for a published wallet. */
  balanceAtomic?: string | null;
  balanceObservedAtMs?: number | null;
  /** "midnight:preview" for every wallet seen so far. */
  chainId?: string;
  updatedAtMs?: number;
}

export type WalletAddresses = Pick<
  Required<AgentWallet>,
  "unshieldedAddress" | "shieldedAddress" | "dustAddress" | "cardanoAddress"
>;

/**
 * The four addresses, in the order the game takes them, each with the shape
 * it must have: Midnight Preview's three, then Cardano Preprod's. Public
 * addresses only — a seed phrase has spaces and none of these prefixes, so
 * nothing else gets through.
 */
export const WALLET_FIELDS: { key: keyof WalletAddresses; label: string; prefix: string }[] = [
  { key: "unshieldedAddress", label: "Unshielded", prefix: "mn_addr_preview1" },
  { key: "shieldedAddress", label: "Shielded", prefix: "mn_shield-addr_preview1" },
  { key: "dustAddress", label: "Dust", prefix: "mn_dust_preview1" },
  { key: "cardanoAddress", label: "Cardano", prefix: "addr_test1" },
];

/** What is wrong with one address, in words — or null when it has the right shape. */
export function addressProblem(prefix: string, value: string): string | null {
  const v = value.trim();
  if (!v) return "required";
  if (/\s/.test(v)) return "one address, no spaces — never a seed phrase";
  if (!v.startsWith(prefix)) return `should start ${prefix}`;
  if (!/^[0-9a-z]+$/.test(v.slice(prefix.length)) || v.length < prefix.length + 20) return "not a whole address";
  return null;
}
