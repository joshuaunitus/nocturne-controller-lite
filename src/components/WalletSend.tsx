"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { readJson } from "@/lib/http";
import { CHAIN_NAME, formatDust, formatNight, type AgentChainView } from "@/lib/mcity/chain-view";
import { NIGHT_TYPE, matchWallet, nightIn, parseNight, recipientProblem, toBig, type MatchKey, type WalletMatch } from "@/lib/mcity/wallet-match";
import type { AgentWallet } from "@/lib/mcity/wallet-rules";
import { useInDesktopApp } from "./desktop";

/**
 * Sending NIGHT from an agent's own wallet, through the wallet in this
 * browser — 1AM, or any wallet that speaks Midnight's DApp connector.
 *
 * The controller never holds a key. It asks the wallet which account is
 * active, and sends only when that account's addresses are the very ones the
 * agent publishes in the City: on an agent's tab, only its own wallet can
 * send. The account is asked again at the moment of sending, in case it was
 * switched in the wallet meanwhile. The wallet builds, proves and signs the
 * transfer, and asks you to approve it in its own window; afterwards the
 * chain is read until the transfer shows at the agent's address.
 *
 * A City wallet's keys are the City's: no browser wallet can send from it.
 */

/* ---------- The DApp connector, as much of it as is used (CAIP-372, v4) ---------- */

interface DesiredOutput {
  kind: "shielded" | "unshielded";
  type: string;
  value: bigint;
  recipient: string;
}

interface ConnectedAPI {
  getConnectionStatus?: () => Promise<{ status: "connected"; networkId: string } | { status: "disconnected" }>;
  getUnshieldedAddress?: () => Promise<{ unshieldedAddress: string }>;
  getShieldedAddresses?: () => Promise<{ shieldedAddress: string }>;
  getDustAddress?: () => Promise<{ dustAddress: string }>;
  getUnshieldedBalances?: () => Promise<Record<string, unknown>>;
  getDustBalance?: () => Promise<unknown>;
  makeTransfer?: (outputs: DesiredOutput[], options?: { payFees?: boolean }) => Promise<{ tx: string } | string>;
  submitTransaction?: (tx: string) => Promise<void>;
}

interface InitialAPI {
  rdns?: string;
  name?: string;
  apiVersion?: string;
  connect: (networkId: string) => Promise<ConnectedAPI>;
}

interface Found {
  key: string;
  api: InitialAPI;
  name: string;
}

const NETWORK = "preview";
const ONE_AM = "com.midnight.1am";

/** The spec allows the network id as a string or an enum value: compared as plain lower-case text. */
const netOf = (id: unknown) => String(id ?? "").toLowerCase();

/** The wallets on this page: every connector under window.midnight, 1AM first. Keys are not stable, so they are not trusted. */
function walletsOnPage(): Found[] {
  const m = (window as unknown as { midnight?: Record<string, unknown> }).midnight;
  if (!m || typeof m !== "object") return [];
  const out: Found[] = [];
  for (const [key, v] of Object.entries(m)) {
    const api = v as InitialAPI;
    if (!api || typeof api.connect !== "function") continue;
    const name = typeof api.name === "string" && api.name.trim() ? api.name.trim().slice(0, 40) : key;
    out.push({ key, api, name });
  }
  const isOneAm = (f: Found) => f.api.rdns === ONE_AM || f.key === "1am";
  return out.sort((a, b) => Number(isOneAm(b)) - Number(isOneAm(a)));
}

/** A connector error in words. The spec's codes: Rejected, PermissionRejected, Disconnected, InvalidRequest, InternalError. */
function said(err: unknown, wallet: string): string {
  const e = err as { code?: string; reason?: string; message?: string } | null;
  switch (e?.code) {
    case "Rejected":
      return `You declined in ${wallet}. Nothing was sent.`;
    case "PermissionRejected":
      return `${wallet} refuses this page that permission. It will keep refusing until this tab is closed.`;
    case "Disconnected":
      return `The connection to ${wallet} was lost. Check it again.`;
    case "InvalidRequest":
      return `${wallet} refused the request: ${e.reason ?? e.message ?? "no reason given"}.`;
    case "InternalError":
      return `${wallet} could not do it: ${e.reason ?? e.message ?? "no reason given"}.`;
  }
  return e?.message || `${wallet} gave no answer.`;
}

const short = (a: string | null | undefined) => (a ? (a.length > 30 ? `${a.slice(0, 18)}…${a.slice(-8)}` : a) : "—");

interface Account {
  addresses: Partial<Record<MatchKey, string | null>>;
  night: { star: bigint; known: boolean; types: string[] };
  dust: bigint | null;
}

/** What the wallet says its active account is. A method it lacks or refuses leaves that part unknown. */
async function readAccount(api: ConnectedAPI): Promise<Account> {
  const ask = async <T,>(f: (() => Promise<T>) | undefined): Promise<T | null> => {
    if (typeof f !== "function") return null;
    try {
      return await f.call(api);
    } catch {
      return null;
    }
  };
  const [un, sh, du, bal, dust] = await Promise.all([
    ask(api.getUnshieldedAddress),
    ask(api.getShieldedAddresses),
    ask(api.getDustAddress),
    ask(api.getUnshieldedBalances),
    ask(api.getDustBalance),
  ]);
  const dustBalance = dust && typeof dust === "object" && "balance" in (dust as object) ? (dust as { balance: unknown }).balance : dust;
  return {
    addresses: { unshieldedAddress: un?.unshieldedAddress ?? null, shieldedAddress: sh?.shieldedAddress ?? null, dustAddress: du?.dustAddress ?? null },
    night: nightIn(bal),
    dust: toBig(dustBalance),
  };
}

interface Peer {
  id: string;
  name: string;
  address: string;
  kind: string;
}

/** The other agents' unshielded addresses, as the City shows them — to send to, and to name an account that is not this agent's. */
async function readPeers(): Promise<Peer[]> {
  const res = await fetch("/api/roster", { cache: "no-store" });
  const body = await readJson(res);
  const agents = (Array.isArray(body.agents) ? body.agents : []) as { id: string; name: string }[];
  const out = await Promise.all(
    agents.map(async (a) => {
      const r = await fetch(`/api/wallet/${encodeURIComponent(a.id)}`, { cache: "no-store" }).catch(() => null);
      const w = r?.ok ? ((await readJson(r)).wallet as AgentWallet | null) : null;
      return w?.unshieldedAddress ? { id: a.id, name: a.name, address: w.unshieldedAddress, kind: w.walletKind } : null;
    }),
  );
  return out.filter((p): p is Peer => !!p);
}

async function readChain(agentId: string): Promise<AgentChainView | null> {
  const res = await fetch(`/api/chain/${encodeURIComponent(agentId)}?fresh=1`, { cache: "no-store" }).catch(() => null);
  if (!res?.ok) return null;
  return ((await readJson(res)).view as AgentChainView) ?? null;
}

type Phase =
  | { at: "idle" }
  | { at: "connecting"; wallet: string }
  | { at: "checked"; wallet: string }
  | { at: "sending"; wallet: string; step: string }
  | { at: "sent"; wallet: string; how: string; sure: boolean; seen: string | null; watching: boolean };

const btn = "min-h-8 rounded border border-rule px-2.5 sign text-[13px] text-ink-soft hover:border-forest hover:text-forest-deep disabled:opacity-40";
const primary = "min-h-8 rounded border border-forest bg-forest/15 px-3 sign text-[13px] text-forest-deep hover:bg-forest/25 disabled:opacity-40";

export function WalletSend({ agentId, wallet, name }: { agentId: string; wallet: AgentWallet; name?: string }) {
  const [rosterName, setRosterName] = useState<string | null>(null);
  const agentName = name ?? rosterName ?? "this agent";
  const [found, setFound] = useState<Found[] | null>(null);
  // In the desktop app's window no wallet extension can be: say so, and offer the browser.
  const inApp = useInDesktopApp();
  const [phase, setPhase] = useState<Phase>({ at: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [match, setMatch] = useState<WalletMatch | null>(null);
  const [peers, setPeers] = useState<Peer[]>([]);
  const [to, setTo] = useState<string>("");
  const [custom, setCustom] = useState("");
  const [amount, setAmount] = useState("");
  const [review, setReview] = useState(false);
  const api = useRef<{ api: ConnectedAPI; name: string } | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Its name, for every sentence here, when the card did not pass one.
  useEffect(() => {
    if (name) return;
    void fetch("/api/roster", { cache: "no-store" })
      .then((r) => readJson(r))
      .then((b) => {
        const me = (Array.isArray(b.agents) ? (b.agents as { id: string; name: string }[]) : []).find((a) => a.id === agentId);
        if (me && alive.current) setRosterName(me.name);
      })
      .catch(() => null);
  }, [agentId, name]);

  // Wallet extensions put themselves on the page a moment after it loads: look for a few seconds.
  useEffect(() => {
    let tries = 0;
    const look = () => {
      const f = walletsOnPage();
      setFound(f);
      return f.length > 0;
    };
    if (look()) return;
    const t = setInterval(() => {
      if (look() || ++tries >= 10) clearInterval(t);
    }, 500);
    return () => clearInterval(t);
  }, []);

  const city = wallet.walletKind === "managed_custody";

  const afterConnect = useCallback(
    async (c: ConnectedAPI, name: string) => {
      const status = typeof c.getConnectionStatus === "function" ? await c.getConnectionStatus().catch(() => null) : null;
      if (status && status.status !== "connected") throw new Error(`${name} says it is not connected.`);
      if (status && status.status === "connected" && netOf(status.networkId) !== NETWORK) {
        throw new Error(`${name} is on ${status.networkId}, but ${agentName}'s wallet is on ${CHAIN_NAME}. Switch ${name} to ${CHAIN_NAME}, then check again.`);
      }
      const acct = await readAccount(c);
      const m = matchWallet(wallet, acct.addresses);
      const others = await readPeers().catch(() => [] as Peer[]);
      if (!alive.current) return;
      api.current = { api: c, name };
      setAccount(acct);
      setMatch(m);
      setPeers(others.filter((p) => p.id !== agentId));
      setPhase({ at: "checked", wallet: name });
    },
    [agentId, agentName, wallet],
  );

  /** Called straight from the click: a wallet's approval window needs the click to still be fresh. */
  const check = (f: Found) => {
    setError(null);
    setReview(false);
    setPhase({ at: "connecting", wallet: f.name });
    f.api
      .connect(NETWORK)
      .then((c) => afterConnect(c, f.name))
      .catch((err: unknown) => {
        if (!alive.current) return;
        setError(said(err, f.name));
        setPhase({ at: "idle" });
      });
  };

  const recipient = to === "custom" ? custom.trim() : (peers.find((p) => p.id === to)?.address ?? "");
  const recipientName = to === "custom" ? "that address" : (peers.find((p) => p.id === to)?.name ?? "");
  const parsed = parseNight(amount);
  const star = "star" in parsed ? parsed.star : null;
  const problems: string[] = [];
  if (account && match?.same) {
    if (!account.night.known) problems.push(`The wallet names its tokens in a way the controller does not know (${account.night.types.slice(0, 3).join(", ")}), so it cannot tell which is NIGHT. Nothing will be sent.`);
    if (!to) problems.push("Choose who it goes to.");
    else {
      const bad = recipientProblem(recipient);
      if (bad) problems.push(`The address ${bad}.`);
      else if (recipient.toLowerCase() === (wallet.unshieldedAddress ?? "").toLowerCase()) problems.push("That is this wallet's own address.");
    }
    if ("why" in parsed) problems.push(parsed.why);
    else if (account.night.known && parsed.star > account.night.star) problems.push(`More than the ${formatNight(account.night.star)} NIGHT the wallet holds.`);
    if (account.dust !== null && account.dust === 0n) problems.push("The wallet has no Dust to pay the fee yet.");
  }

  const send = async () => {
    const c = api.current;
    if (!c || !star || !match?.same) return;
    const name = c.name;
    setError(null);
    // Once the wallet has been asked, a failure no longer means nothing went: it may have sent and then stumbled.
    let asked = false;
    try {
      // The account again, now: it may have been switched in the wallet since the check.
      setPhase({ at: "sending", wallet: name, step: `Checking ${name} is still on ${agentName}'s account…` });
      const status = typeof c.api.getConnectionStatus === "function" ? await c.api.getConnectionStatus() : null;
      if (status && (status.status !== "connected" || netOf(status.networkId) !== NETWORK)) throw new Error(`${name} is no longer connected to ${CHAIN_NAME}. Check it again.`);
      const now = await readAccount(c.api);
      const still = matchWallet(wallet, now.addresses);
      if (!still.same) {
        setAccount(now);
        setMatch(still);
        throw new Error(`${name}'s active account is no longer ${agentName}'s wallet. Nothing was sent.`);
      }
      if (typeof c.api.makeTransfer !== "function") throw new Error(`${name} does not offer transfers to this page.`);

      const before = await readChain(agentId);
      const lastId = before?.unshielded?.history[0]?.id ?? 0;

      setPhase({ at: "sending", wallet: name, step: `${name} is building the transfer. Approve it in ${name}'s window.` });
      asked = true;
      const made: unknown = await c.api.makeTransfer([{ kind: "unshielded", type: NIGHT_TYPE, value: star, recipient }], { payFees: true });
      // From here on it may be on its way, so it is never offered again from this review: the chain says what happened.
      setReview(false);
      const tx =
        typeof made === "string" && made ? made : made && typeof made === "object" && typeof (made as { tx?: unknown }).tx === "string" ? (made as { tx: string }).tx : null;
      let how: string;
      let sure = true;
      if (tx && typeof c.api.submitTransaction !== "function") {
        how = `${name} handed back a transaction but offers no way to submit it, so it was not sent.`;
        sure = false;
      } else if (tx && c.api.submitTransaction) {
        setPhase({ at: "sending", wallet: name, step: `Sending it through ${name}…` });
        try {
          await c.api.submitTransaction(tx);
          how = `Sent through ${name}.`;
        } catch (err) {
          // A wallet that broadcast it already may refuse it a second time.
          how = `${name} would not submit it (${said(err, name).replace(/\.$/, "")}). It may have sent it already.`;
          sure = false;
        }
      } else {
        // 1AM approves and broadcasts inside makeTransfer and hands nothing back (seen 2026-11-22): there is nothing to submit.
        const shape = made === undefined || made === null ? "" : ` (it answered ${typeof made === "object" ? `{ ${Object.keys(made as object).join(", ")} }` : typeof made})`;
        how = `${name} sent it itself${shape}, so there was nothing to submit.`;
      }
      setPhase({ at: "sent", wallet: name, how, sure, seen: null, watching: true });

      // Then the chain, until the transfer shows at the agent's address: a block is about six seconds.
      for (let i = 0; i < 25 && alive.current; i++) {
        await new Promise((r) => setTimeout(r, 6000));
        const v = await readChain(agentId);
        const t = v?.unshielded?.history.find((h) => h.id > lastId);
        if (t) {
          const seen = `On chain in block ${t.height.toLocaleString()}: ${formatNight(t.night.replace(/^-/, ""))} NIGHT ${t.night.startsWith("-") ? "left" : "reached"} ${agentName}'s address${t.status && t.status !== "SUCCESS" ? ` (status ${t.status})` : ""}.`;
          if (alive.current) setPhase({ at: "sent", wallet: name, how, sure: true, seen, watching: false });
          return;
        }
      }
      if (alive.current) setPhase({ at: "sent", wallet: name, how, sure, seen: null, watching: false });
    } catch (err) {
      if (!alive.current) return;
      const code = (err as { code?: string } | null)?.code;
      const unsure = asked && code !== "Rejected" && code !== "PermissionRejected";
      setError(unsure ? `${said(err, name)} It may have gone through all the same: check the chain card above before sending again.` : said(err, name));
      if (asked) setReview(false);
      setPhase({ at: "checked", wallet: name });
    }
  };

  if (city) {
    return (
      <p className="mt-2 border-t border-rule/40 pt-2 text-[12px] leading-snug text-ink-soft">
        The City holds this wallet&apos;s keys, so a wallet in your browser cannot send from it.
      </p>
    );
  }
  if (!wallet.unshieldedAddress) return null;

  const busy = phase.at === "connecting" || phase.at === "sending";
  const checked = phase.at === "checked" || phase.at === "sending" || phase.at === "sent";
  const otherIs = match?.other && account?.addresses.unshieldedAddress ? peers.find((p) => p.address.toLowerCase() === account.addresses.unshieldedAddress!.toLowerCase()) : null;

  return (
    <div className="mt-2 border-t border-rule/40 pt-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft">Send · from {agentName}&apos;s wallet</span>
        {phase.at !== "idle" ? <span className="text-[12px] text-ink-soft">{phase.wallet}</span> : null}
      </div>

      {found === null ? (
        <p className="mt-1 text-[13px] text-ink-soft">Looking for a wallet in this browser…</p>
      ) : !found.length && inApp ? (
        <p className="mt-1 text-[13px] leading-snug text-ink-soft">
          Sending needs the 1AM wallet, which lives in your web browser, not in this app&apos;s window.{" "}
          <a
            href={typeof window === "undefined" ? undefined : window.location.href}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2 hover:text-forest-deep"
          >
            Open this page in your browser
          </a>{" "}
          with 1AM installed and unlocked, and send from there.
        </p>
      ) : !found.length ? (
        <p className="mt-1 text-[13px] leading-snug text-ink-soft">
          No Midnight wallet is on this page. Open the controller in the browser where 1AM is installed and unlocked.{" "}
          <button type="button" onClick={() => setFound(walletsOnPage())} className="underline underline-offset-2 hover:text-forest-deep">
            Look again
          </button>
        </p>
      ) : !checked ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          {found.map((f) => (
            <button key={f.key} type="button" disabled={busy} onClick={() => check(f)} className={btn}>
              {phase.at === "connecting" && phase.wallet === f.name ? `Asking ${f.name}…` : `Check with ${f.name}`}
            </button>
          ))}
          <span className="text-[12px] text-ink-soft">Compares its active account with {agentName}&apos;s published addresses.</span>
        </div>
      ) : null}

      {checked && match ? (
        <>
          <ul className="mt-1.5 space-y-1 text-[12.5px]">
            {match.rows.map((r) => (
              <li key={r.key} className="grid grid-cols-[18px_72px_minmax(0,1fr)] items-baseline gap-x-1.5">
                <span aria-hidden="true" className={r.state === "same" ? "text-forest-deep" : r.state === "different" ? "text-danger" : "text-ink-soft"}>
                  {r.state === "same" ? "✓" : r.state === "different" ? "✕" : "?"}
                </span>
                <span className="text-ink-soft">{r.label}</span>
                <span className="min-w-0 font-mono">
                  {r.state === "same" ? (
                    <span title={r.published ?? ""}>{short(r.published)}</span>
                  ) : (
                    <>
                      <span className="block truncate" title={r.published ?? ""}>
                        {agentName}: {short(r.published)}
                      </span>
                      <span className="block truncate text-ink-soft" title={r.connected ?? ""}>
                        {phase.wallet}: {r.connected ? short(r.connected) : "did not say"}
                      </span>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
          <p className={`mt-1.5 text-[13px] leading-snug ${match.same ? "text-forest-deep" : "text-danger"}`}>
            {match.same
              ? `${phase.wallet}'s active account is ${agentName}'s wallet.`
              : match.other
                ? `${phase.wallet}'s active account is not ${agentName}'s wallet${otherIs ? ` — it is ${otherIs.name}'s` : ""}. Switch to ${agentName}'s account in ${phase.wallet}, then check again. Nothing can be sent from here until it matches.`
                : match.rows[0].state === "unknown"
                  ? `${phase.wallet} did not say its unshielded address, so this cannot be told apart from another account. Nothing can be sent.`
                  : `The unshielded address matches, but not every address ${agentName} publishes comes from this account. Publish all three from this one wallet; nothing can be sent until they match.`}
          </p>
          {match.same && account ? (
            <p className="mt-0.5 text-[12px] text-ink-soft">
              {phase.wallet} holds {account.night.known ? `${formatNight(account.night.star)} NIGHT` : "NIGHT it does not name in a way the controller knows"}
              {account.dust !== null ? ` · ${formatDust(account.dust)} Dust for fees` : ""}.
            </p>
          ) : null}
        </>
      ) : null}

      {checked && match?.same && phase.at !== "sent" ? (
        <div className="mt-2 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <label className="text-ink-soft" htmlFor={`send-to-${agentId}`}>
              To
            </label>
            <select
              id={`send-to-${agentId}`}
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                setReview(false);
              }}
              disabled={busy}
              className="min-h-8 min-w-0 flex-1 rounded border border-rule bg-panel-2 px-2 text-[13px]"
            >
              <option value="">Choose…</option>
              {peers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {short(p.address)}
                  {p.kind === "managed_custody" ? " · City wallet" : ""}
                </option>
              ))}
              <option value="custom">Another address…</option>
            </select>
          </div>
          {to === "custom" ? (
            <input
              value={custom}
              onChange={(e) => {
                setCustom(e.target.value);
                setReview(false);
              }}
              disabled={busy}
              placeholder="mn_addr_preview1…"
              aria-label="Address to send to"
              className="min-h-8 w-full rounded border border-rule bg-paper px-2 font-mono text-[12.5px]"
            />
          ) : null}
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <label className="text-ink-soft" htmlFor={`send-amount-${agentId}`}>
              Amount
            </label>
            <input
              id={`send-amount-${agentId}`}
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                setReview(false);
              }}
              disabled={busy}
              inputMode="decimal"
              placeholder="0"
              className="min-h-8 w-28 rounded border border-rule bg-paper px-2 font-mono text-[13px] tabular-nums"
            />
            <span className="text-ink-soft">NIGHT</span>
          </div>
          {problems.length && (to || amount) ? (
            <ul className="space-y-0.5 text-[12px] text-amber">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : null}
          {!review ? (
            <button type="button" disabled={busy || problems.length > 0} onClick={() => setReview(true)} className={btn}>
              Review
            </button>
          ) : (
            <div className="rounded border border-amber/60 bg-amber/10 px-2.5 py-2 text-[13px] leading-snug">
              <p>
                Send <b className="font-mono">{star ? formatNight(star) : "?"} NIGHT</b> from {agentName}&apos;s wallet <span className="font-mono">{short(wallet.unshieldedAddress)}</span> to {recipientName}{" "}
                <span className="font-mono">{short(recipient)}</span> on {CHAIN_NAME}. The fee is paid in Dust. {phase.wallet} shows you the transfer and asks you to approve it; it cannot be undone once it is on chain.
              </p>
              <div className="mt-1.5 flex flex-wrap gap-2">
                <button type="button" disabled={busy || problems.length > 0} onClick={() => void send()} className={primary}>
                  {phase.at === "sending" ? "Sending…" : `Ask ${phase.wallet} to send`}
                </button>
                <button type="button" disabled={busy} onClick={() => setReview(false)} className={btn}>
                  Not now
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {phase.at === "sending" ? <p className="mt-1.5 text-[13px] text-ink-soft">{phase.step}</p> : null}
      {phase.at === "sent" ? (
        <div className="mt-1.5 text-[13px] leading-snug">
          <p className={phase.seen || phase.sure ? "text-forest-deep" : "text-amber"}>{phase.how}</p>
          <p className={phase.seen ? "text-forest-deep" : "text-ink-soft"}>
            {phase.seen ??
              (phase.watching
                ? "Watching the chain for it…"
                : `Not seen at ${agentName}'s address yet after two and a half minutes. Refresh the chain card above before sending again.`)}
          </p>
          <button
            type="button"
            onClick={() => {
              setAmount("");
              setReview(false);
              setPhase({ at: "checked", wallet: phase.wallet });
            }}
            className={`${btn} mt-1`}
          >
            Send another
          </button>
        </div>
      ) : null}

      {checked && phase.at !== "sending" ? (
        <button
          type="button"
          onClick={() => {
            api.current = null;
            setAccount(null);
            setMatch(null);
            setReview(false);
            setPhase({ at: "idle" });
            setFound(walletsOnPage());
          }}
          className="mt-1.5 text-[12px] text-ink-soft underline-offset-2 hover:underline"
        >
          Check again
        </button>
      ) : null}
      {error ? <p className="mt-1.5 text-[13px] text-danger">{error}</p> : null}
      <p className="mt-1.5 text-[12px] leading-snug text-ink-soft">
        The controller never holds a key. It sends only from the account whose addresses match the ones {agentName} publishes, and your wallet asks you to approve every send.
      </p>
    </div>
  );
}
