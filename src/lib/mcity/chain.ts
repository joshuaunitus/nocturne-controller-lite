import "server-only";

import {
  NIGHT_TOKEN,
  type AgentChainView,
  type CardanoDust,
  type ChainTip,
  type ChainTx,
  type UnshieldedView,
} from "./chain-view";
import { shared } from "./shared";
import type { AgentWallet } from "./wallet-rules";

/**
 * Reads an agent's wallet straight from the Midnight chain, through the
 * public indexer, with nothing but its public addresses: no keys, no wallet
 * SDK, no prover.
 *
 * What an address alone shows:
 * - its unshielded coins (NIGHT and any other unshielded token), every
 *   transaction that moved them, and which NIGHT is registered to generate
 *   Dust — the indexer streams all of that for an address;
 * - Dust generated from NIGHT held on Cardano, by the wallet's Cardano stake
 *   key, which the indexer answers for directly.
 * What it cannot show is anything shielded: that takes the wallet's own
 * viewing keys, by design.
 *
 * The indexer is Preview's, where every City wallet lives (checked
 * 2026-11-12). Midnight is moving its hosts to *.shielded.tools. On
 * 2026-11-22 Preview's new indexer answered with the same chain as the old
 * one, block hash for block hash, so there are two: the one the wallet SDK's
 * presets still name first, then the new one. A read that one cannot serve —
 * no answer, a timeout, a server error — is tried on the other, and a host
 * that failed is tried last for five minutes; a refusal (the read itself is
 * wrong) would be refused anywhere and is not tried again, as the wallet's
 * own indexer client does. MIDNIGHT_INDEXER_URL (and _WS_URL) put another
 * host in front of both.
 */

interface Indexer {
  http: string;
  ws: string;
  host: string;
}

const PREVIEW_INDEXERS = ["https://indexer.preview.midnight.network/api/v4/graphql", "https://indexer.preview.shielded.tools/api/v4/graphql"];
const wsOf = (http: string) => `${http.replace(/^http/, "ws")}/ws`;
const INDEXERS: Indexer[] = (() => {
  const own = process.env.MIDNIGHT_INDEXER_URL?.trim() || null;
  return [...new Set([...(own ? [own] : []), ...PREVIEW_INDEXERS])].map((http) => ({
    http,
    ws: http === own && process.env.MIDNIGHT_INDEXER_WS_URL ? process.env.MIDNIGHT_INDEXER_WS_URL : wsOf(http),
    host: new URL(http).host,
  }));
})();

/** The address prefixes of the network the indexer serves. */
const UNSHIELDED_PREFIX = "mn_addr_preview1";
const CARDANO_PREFIX = "addr_test1";

const READ_TIMEOUT_MS = 15_000;
/** One page open reads once; a second look inside this is answered from the last read. */
const CACHE_MS = 20_000;
const HISTORY_KEPT = 30;

// ─── Indexer plumbing ─────────────────────────────────────────────────────────

/**
 * A read that failed. `retry` when the host may be at fault — no answer, a
 * timeout, a server error, a reply cut off — so another host may serve it;
 * not when the read was refused, which any host would refuse.
 */
class IndexerError extends Error {
  constructor(
    message: string,
    readonly retry: boolean,
  ) {
    super(message);
  }
}

/** How long a host that failed is tried last. */
const SHUN_MS = 5 * 60_000;
const health = shared("chain-indexer-health", () => new Map<string, { failedAtMs: number; why: string }>());

/** The hosts in the order to try them: those that have not failed lately first, each in its set place. */
function indexersInOrder(): Indexer[] {
  const now = Date.now();
  const shunned = (ix: Indexer) => now - (health.get(ix.host)?.failedAtMs ?? 0) < SHUN_MS;
  return [...INDEXERS.filter((ix) => !shunned(ix)), ...INDEXERS.filter(shunned)];
}

interface Served<T> {
  value: T;
  host: string;
  /** Hosts tried first that could not serve it, with why. */
  skipped: { host: string; why: string }[];
}

/** One read, on the first host that can serve it. */
async function onIndexer<T>(read: (ix: Indexer) => Promise<T>): Promise<Served<T>> {
  const skipped: Served<T>["skipped"] = [];
  for (const ix of indexersInOrder()) {
    try {
      const value = await read(ix);
      health.delete(ix.host);
      return { value, host: ix.host, skipped };
    } catch (err) {
      const e = err instanceof IndexerError ? err : new IndexerError(err instanceof Error ? err.message : String(err), true);
      if (!e.retry) throw e;
      health.set(ix.host, { failedAtMs: Date.now(), why: e.message });
      skipped.push({ host: ix.host, why: e.message });
    }
  }
  if (skipped.length === 1) throw new Error(skipped[0].why);
  throw new Error(`No indexer could serve it — ${skipped.map((s) => `${s.host}: ${s.why}`).join("; ")}`);
}

async function query<T>(ix: Indexer, text: string, variables?: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(ix.http, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ query: text, variables }),
      cache: "no-store",
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new IndexerError(timedOut ? `The indexer did not answer within ${READ_TIMEOUT_MS / 1000} s.` : "Could not reach the indexer.", true);
  }
  if (!res.ok) throw new IndexerError(`The indexer answered ${res.status}.`, res.status >= 500 || res.status === 404 || res.status === 408 || res.status === 429);
  let body: { data?: T; errors?: { message: string }[] };
  try {
    body = (await res.json()) as typeof body;
  } catch {
    throw new IndexerError("The indexer's reply could not be read.", true);
  }
  if (body.errors?.length) throw new IndexerError(`The indexer refused the read: ${body.errors[0].message}`, false);
  if (!body.data) throw new IndexerError("The indexer sent no data.", true);
  return body.data;
}

interface RawUtxo {
  owner: string;
  tokenType: string;
  value: string;
  intentHash: string;
  outputIndex: number;
  registeredForDustGeneration: boolean;
}

interface RawTxEvent {
  __typename: "UnshieldedTransaction";
  transaction: {
    id: number;
    hash: string;
    block: { height: number; timestamp: number };
    fee?: string;
    transactionResult?: { status: string };
  };
  createdUtxos: RawUtxo[];
  spentUtxos: RawUtxo[];
}

const UNSHIELDED_SUBSCRIPTION = `subscription Unshielded($address: UnshieldedAddress!, $transactionId: Int) {
  unshieldedTransactions(address: $address, transactionId: $transactionId) {
    __typename
    ... on UnshieldedTransaction {
      transaction {
        id hash block { height timestamp }
        ... on RegularTransaction { fee transactionResult { status } }
      }
      createdUtxos { owner tokenType value intentHash outputIndex registeredForDustGeneration }
      spentUtxos { owner tokenType value intentHash outputIndex registeredForDustGeneration }
    }
    ... on UnshieldedTransactionsProgress { highestTransactionId }
  }
}`;

/**
 * Every transaction that touched an unshielded address, from the first.
 *
 * The indexer serves this only as a subscription (graphql-transport-ws). It
 * opens with a progress frame naming the address's highest transaction id,
 * then streams the transactions; the read is whole once that id has arrived,
 * at once for an address with none (id 0). Then the subscription is closed:
 * this is a look, not a watch.
 *
 * Node's own WebSocket breaks on servers that agree to permessage-deflate
 * (see feedsocket.ts); the indexer does not (checked 2026-11-12), and an
 * unreadable frame fails the read in words rather than hanging it.
 */
function readUnshieldedEvents(ix: Indexer, address: string): Promise<RawTxEvent[]> {
  return new Promise((resolve, reject) => {
    const events: RawTxEvent[] = [];
    let highest: number | null = null;
    let seen = 0;
    let settled = false;
    const ws = new WebSocket(ix.ws, "graphql-transport-ws");

    const finish = (err?: IndexerError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: "1", type: "complete" }));
        ws.close();
      } catch {
        // Already gone; nothing to tidy.
      }
      if (err) reject(err);
      else resolve(events);
    };
    const caughtUp = () => highest !== null && seen >= highest;
    const timer = setTimeout(
      () => finish(new IndexerError(`The indexer did not finish the read within ${READ_TIMEOUT_MS / 1000} s.`, true)),
      READ_TIMEOUT_MS,
    );

    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "connection_init" })));
    ws.addEventListener("error", () => finish(new IndexerError("Could not reach the indexer.", true)));
    ws.addEventListener("close", (e) =>
      finish(new IndexerError(`The indexer closed the connection (${e.code}${e.reason ? `: ${e.reason}` : ""}).`, true)),
    );
    ws.addEventListener("message", (m) => {
      if (typeof m.data !== "string" || !m.data) {
        finish(new IndexerError("The indexer's reply could not be read.", true));
        return;
      }
      let msg: { type?: string; payload?: unknown };
      try {
        msg = JSON.parse(m.data) as typeof msg;
      } catch {
        finish(new IndexerError("The indexer's reply could not be read.", true));
        return;
      }
      switch (msg.type) {
        case "connection_ack":
          ws.send(
            JSON.stringify({
              id: "1",
              type: "subscribe",
              payload: { query: UNSHIELDED_SUBSCRIPTION, variables: { address, transactionId: 0 } },
            }),
          );
          return;
        case "ping":
          ws.send(JSON.stringify({ type: "pong" }));
          return;
        case "next": {
          const payload = msg.payload as {
            data?: { unshieldedTransactions?: RawTxEvent | { __typename: string; highestTransactionId: number } };
            errors?: { message: string }[];
          };
          if (payload?.errors?.length) {
            finish(new IndexerError(`The indexer refused the read: ${payload.errors[0].message}`, false));
            return;
          }
          const event = payload?.data?.unshieldedTransactions;
          if (event && "highestTransactionId" in event) highest = event.highestTransactionId;
          else if (event?.__typename === "UnshieldedTransaction") {
            const tx = event as RawTxEvent;
            events.push(tx);
            seen = Math.max(seen, tx.transaction.id);
          }
          if (caughtUp()) finish();
          return;
        }
        case "error": {
          const errors = msg.payload as { message?: string }[] | undefined;
          finish(new IndexerError(`The indexer refused the read: ${errors?.[0]?.message ?? "no reason given"}`, false));
          return;
        }
        case "complete":
          if (caughtUp()) finish();
          else finish(new IndexerError("The indexer ended the read before it was whole.", true));
          return;
      }
    });
  });
}

/** Coins left unspent, balances by token, and each transaction's effect on this address. */
function summarize(address: string, events: RawTxEvent[]): UnshieldedView {
  const key = (u: RawUtxo) => `${u.intentHash}:${u.outputIndex}`;
  const mine = (u: RawUtxo) => u.owner === address;
  const unspent = new Map<string, RawUtxo>();
  const history: ChainTx[] = [];

  for (const e of [...events].sort((a, b) => a.transaction.id - b.transaction.id)) {
    const created = e.createdUtxos.filter(mine);
    const spent = e.spentUtxos.filter(mine);
    for (const u of created) unspent.set(key(u), u);
    for (const u of spent) unspent.delete(key(u));

    const net = new Map<string, bigint>();
    for (const u of created) net.set(u.tokenType, (net.get(u.tokenType) ?? 0n) + BigInt(u.value));
    for (const u of spent) net.set(u.tokenType, (net.get(u.tokenType) ?? 0n) - BigInt(u.value));
    history.push({
      id: e.transaction.id,
      hash: e.transaction.hash,
      height: e.transaction.block.height,
      atMs: e.transaction.block.timestamp,
      status: e.transaction.transactionResult?.status ?? null,
      feeSpeck: e.transaction.fee ?? null,
      night: (net.get(NIGHT_TOKEN) ?? 0n).toString(),
      others: [...net]
        .filter(([tokenType, v]) => tokenType !== NIGHT_TOKEN && v !== 0n)
        .map(([tokenType, v]) => ({ tokenType, net: v.toString() })),
    });
  }

  let night = 0n;
  let registered = 0n;
  let nightUtxos = 0;
  const others = new Map<string, bigint>();
  for (const u of unspent.values()) {
    if (u.tokenType === NIGHT_TOKEN) {
      night += BigInt(u.value);
      nightUtxos++;
      if (u.registeredForDustGeneration) registered += BigInt(u.value);
    } else {
      others.set(u.tokenType, (others.get(u.tokenType) ?? 0n) + BigInt(u.value));
    }
  }

  return {
    address,
    txCount: events.length,
    night: { balance: night.toString(), registered: registered.toString(), utxos: nightUtxos },
    tokens: [...others].map(([tokenType, v]) => ({ tokenType, balance: v.toString() })),
    history: history.reverse().slice(0, HISTORY_KEPT),
  };
}

// ─── Cardano stake key ────────────────────────────────────────────────────────

/*
 * Bech32 (BIP-173, without its 90-character cap, as Cardano uses it): just
 * enough to turn a Cardano base address into its reward address. Checked
 * against CIP-19's test vector (addr_test1qz2fxv2u…68faae → stake_test1uqehkck0…ssrtvn).
 */
const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GENERATORS[i];
  }
  return chk >>> 0;
}

const hrpExpand = (hrp: string) => [
  ...[...hrp].map((c) => c.charCodeAt(0) >> 5),
  0,
  ...[...hrp].map((c) => c.charCodeAt(0) & 31),
];

function regroup(data: number[], from: number, to: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const max = (1 << to) - 1;
  for (const v of data) {
    acc = (acc << from) | v;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & max);
    }
  }
  if (pad && bits > 0) out.push((acc << (to - bits)) & max);
  return out;
}

function bech32Decode(text: string): { hrp: string; bytes: number[] } {
  const s = text.toLowerCase();
  const sep = s.lastIndexOf("1");
  const hrp = s.slice(0, sep);
  const data = [...s.slice(sep + 1)].map((c) => CHARSET.indexOf(c));
  if (sep < 1 || data.length < 6 || data.includes(-1)) throw new Error("not a bech32 address");
  if (polymod([...hrpExpand(hrp), ...data]) !== 1) throw new Error("its checksum is wrong");
  return { hrp, bytes: regroup(data.slice(0, -6), 5, 8, false) };
}

function bech32Encode(hrp: string, bytes: number[]): string {
  const data = regroup(bytes, 8, 5, true);
  const mod = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = [0, 1, 2, 3, 4, 5].map((p) => (mod >> (5 * (5 - p))) & 31);
  return `${hrp}1${[...data, ...checksum].map((d) => CHARSET[d]).join("")}`;
}

/**
 * The reward (stake) address of a Cardano base address (CIP-19 types 0–3):
 * header 0xe_ (key) or 0xf_ (script) with the same network, then the 28-byte
 * stake credential that ends the base address.
 */
function rewardAddressOf(baseAddress: string): string {
  const { hrp, bytes } = bech32Decode(baseAddress);
  const type = bytes[0] >> 4;
  if (type > 3 || bytes.length !== 57) throw new Error("it carries no stake key");
  const network = bytes[0] & 0x0f;
  const stakeIsScript = type === 1 || type === 3;
  const header = ((stakeIsScript ? 0xf : 0xe) << 4) | network;
  return bech32Encode(hrp === "addr" ? "stake" : "stake_test", [header, ...bytes.slice(29)]);
}

/** The stake key is worked out first, here: an address without one is no fault of the indexer's. */
async function readCardanoDust(cardanoAddress: string): Promise<Served<CardanoDust>> {
  const rewardAddress = rewardAddressOf(cardanoAddress);
  return onIndexer(async (ix) => {
    const data = await query<{ dustGenerationStatus: Omit<CardanoDust, "rewardAddress">[] }>(
      ix,
      `query Dust($addresses: [CardanoRewardAddress!]!) {
        dustGenerationStatus(cardanoRewardAddresses: $addresses) {
          registered dustAddress nightBalance generationRate maxCapacity currentCapacity
        }
      }`,
      { addresses: [rewardAddress] },
    );
    const status = data.dustGenerationStatus[0];
    if (!status) throw new IndexerError("The indexer gave no Dust status for the Cardano stake key.", false);
    return { rewardAddress, ...status };
  });
}

function readTip(): Promise<Served<ChainTip>> {
  return onIndexer(async (ix) => {
    const data = await query<{ block: { height: number; timestamp: number; protocolVersion: number } }>(ix, "{ block { height timestamp protocolVersion } }");
    return { height: data.block.height, atMs: data.block.timestamp, protocolVersion: data.block.protocolVersion };
  });
}

// ─── The view ─────────────────────────────────────────────────────────────────

const cache = new Map<string, { atMs: number; view: Promise<AgentChainView> }>();

/**
 * Everything the chain says about the wallet the City shows for an agent.
 * Each part is read on its own, so one failing (the indexer slow on the
 * history, a Cardano address without a stake key) leaves the others standing
 * and says why in `problems`.
 */
export function readAgentChain(agentId: string, wallet: AgentWallet | null, fresh = false): Promise<AgentChainView> {
  const key = `${agentId}|${wallet?.unshieldedAddress ?? ""}|${wallet?.cardanoAddress ?? ""}`;
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.atMs < CACHE_MS) return hit.view;
  const view = buildView(wallet);
  cache.set(key, { atMs: Date.now(), view });
  // A failed build must not be served again for the rest of the window.
  view.catch(() => cache.delete(key));
  return view;
}

async function buildView(wallet: AgentWallet | null): Promise<AgentChainView> {
  const problems: string[] = [];
  const failed = (what: string) => (err: unknown) => {
    problems.push(`${what}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  };

  const unshieldedAddress = wallet?.unshieldedAddress?.trim() ?? "";
  const cardanoAddress = wallet?.cardanoAddress?.trim() ?? "";

  // Which hosts served the reads, and any that could not and were passed over.
  const used = new Set<string>();
  const passed = new Map<string, string>();
  const served = <T>(s: Served<T>): T => {
    used.add(s.host);
    for (const p of s.skipped) if (!passed.has(p.host)) passed.set(p.host, p.why);
    return s.value;
  };

  let unshieldedRead: Promise<UnshieldedView | null> = Promise.resolve(null);
  if (unshieldedAddress.startsWith(UNSHIELDED_PREFIX)) {
    unshieldedRead = onIndexer((ix) => readUnshieldedEvents(ix, unshieldedAddress))
      .then((s) => summarize(unshieldedAddress, served(s)))
      .catch(failed("NIGHT and history"));
  } else if (unshieldedAddress) {
    problems.push(`NIGHT and history: the address is not a ${UNSHIELDED_PREFIX}… address, and only Preview is read.`);
  }

  let cardanoRead: Promise<CardanoDust | null> = Promise.resolve(null);
  if (cardanoAddress.startsWith(CARDANO_PREFIX)) {
    cardanoRead = readCardanoDust(cardanoAddress)
      .then(served)
      .catch(failed("Dust from Cardano"));
  } else if (cardanoAddress) {
    problems.push(`Dust from Cardano: the address is not a ${CARDANO_PREFIX}… (Preprod) address.`);
  }

  const [tip, unshielded, cardanoDust] = await Promise.all([
    wallet
      ? readTip()
          .then(served)
          .catch(failed("Chain tip"))
      : Promise.resolve(null),
    unshieldedRead,
    cardanoRead,
  ]);

  const city = wallet?.walletKind === "managed_custody" && wallet.balanceAtomic != null;
  const fellBack = [...passed].filter(([host]) => !used.has(host));
  return {
    readAtMs: Date.now(),
    tip,
    walletKind: wallet?.walletKind ?? null,
    cityBalance: city ? { star: String(wallet.balanceAtomic), observedAtMs: wallet.balanceObservedAtMs ?? null } : null,
    unshielded,
    cardanoDust,
    problems,
    indexer: {
      used: [...used],
      note:
        fellBack.length && used.size
          ? `${fellBack.map(([host, why]) => `${host} could not serve it (${why.replace(/\.$/, "")})`).join("; ")}, so it was read from ${[...used].join(" and ")}.`
          : null,
    },
  };
}
