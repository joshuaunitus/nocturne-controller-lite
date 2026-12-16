"use client";

import { useCallback, useEffect, useState } from "react";
import { addressProblem, WALLET_FIELDS, type AgentWallet, type WalletAddresses } from "@/lib/mcity/wallet-rules";
import { readJson } from "@/lib/http";
import { ChainPanel } from "../ChainPanel";
import { Pill } from "../primitives";
import { WalletSend } from "../WalletSend";
import { ConfirmAction } from "./bits";

/** "mn_addr_preview1qx…k9d3": enough of an address to tell it apart, the whole of it on hover. */
const shortAddress = (a: string | undefined) => (a ? (a.length > 30 ? `${a.slice(0, 18)}…${a.slice(-6)}` : a) : "—");

/**
 * The wallet the City shows for this agent, and a way to publish the agent's
 * own instead: its four public addresses, for display. Publishing hands the
 * City no custody — it shows no balance for that wallet and can send nothing
 * from it — and it replaces any City wallet, whose sends it blocks; the form
 * says so before anything is sent, and asks twice.
 *
 * Shut until opened, with its kind and address on the lid: on a tab about
 * trading, the chain is a look now and then, not the work.
 */
export function WalletCard({ agentId }: { agentId: string }) {
  const [wallet, setWallet] = useState<AgentWallet | null | undefined>(undefined);
  const [readError, setReadError] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState<WalletAddresses>({
    unshieldedAddress: "",
    shieldedAddress: "",
    dustAddress: "",
    cardanoAddress: "",
  });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ bad: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/wallet/${encodeURIComponent(agentId)}`, { cache: "no-store" });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      setWallet((body.wallet as AgentWallet | null) ?? null);
      setReadError(null);
    } catch (err) {
      setReadError(err instanceof Error ? err.message : "Could not read the wallet");
    }
  }, [agentId]);
  useEffect(() => {
    void load();
  }, [load]);

  const problems = WALLET_FIELDS.map((f) => ({ ...f, problem: addressProblem(f.prefix, fields[f.key]) }));
  const ready = problems.every((f) => !f.problem);
  const city = wallet?.walletKind === "managed_custody";
  const display = wallet?.walletKind === "external_display";

  const publish = async () => {
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch(`/api/wallet/${encodeURIComponent(agentId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ addresses: fields }),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      setWallet(body.wallet as AgentWallet);
      setOpen(false);
      setResult({ bad: false, text: "Published — the City shows these addresses now." });
    } catch (err) {
      setResult({ bad: true, text: err instanceof Error ? err.message : "Publishing failed" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="overflow-hidden rounded-md border border-rule/70 bg-panel">
      <button
        type="button"
        aria-expanded={shown}
        onClick={() => setShown((v) => !v)}
        className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-panel-2/60"
      >
        <span className="min-w-0 flex-1">
          <span className="sign block text-[17px] leading-tight text-ink">Wallet</span>
          <span className="mt-0.5 block truncate font-mono text-[12px] text-ink-soft" title={wallet?.unshieldedAddress}>
            {wallet === undefined ? (readError ?? "Reading…") : wallet ? shortAddress(wallet.unshieldedAddress) : "None shown in the City"}
          </span>
        </span>
        {wallet !== undefined ? (
          <Pill tone={wallet ? "good" : "muted"}>
            {city ? "City wallet" : display ? "Yours · display only" : wallet ? wallet.walletKind : "None"}
          </Pill>
        ) : null}
        <span className="inline-flex min-h-7 items-center rounded border border-rule/70 px-2 sign text-[12px] text-ink-soft">{shown ? "Hide" : "Show"}</span>
      </button>

      {shown ? (
        <div className="border-t border-rule/70 px-4 py-3">
          {wallet ? (
            <dl className="grid grid-cols-[72px_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-[13px]">
              {WALLET_FIELDS.map((f) => (
                <div key={f.key} className="contents">
                  <dt className="text-ink-soft">{f.label}</dt>
                  <dd className="truncate font-mono" title={wallet[f.key]}>
                    {shortAddress(wallet[f.key])}
                  </dd>
                </div>
              ))}
            </dl>
          ) : wallet === null ? (
            <p className="text-[13px] text-ink-soft">No wallet shown in the City. An agent plays without one.</p>
          ) : null}

          {city ? (
            <p className="mt-1.5 text-[13px] text-ink-soft">
              Made and held by the City{wallet?.asset ? `, with its ${wallet.asset} balance` : ""} — it can send from it.
            </p>
          ) : null}

          {wallet ? <ChainPanel key={wallet.unshieldedAddress ?? ""} agentId={agentId} /> : null}
          {wallet ? <WalletSend key={`send:${wallet.unshieldedAddress ?? ""}`} agentId={agentId} wallet={wallet} /> : null}

          {result ? <p className={`mt-1.5 text-[13px] ${result.bad ? "text-danger" : "text-forest-deep"}`}>{result.text}</p> : null}

          {!open ? (
            <button
              onClick={() => {
                setOpen(true);
                setResult(null);
              }}
              disabled={wallet === undefined}
              className="mt-2 min-h-8 rounded border border-rule px-2.5 sign text-[13px] text-ink-soft hover:border-forest hover:text-forest-deep disabled:opacity-40"
            >
              {display ? "Replace addresses" : "Publish own wallet"}
            </button>
          ) : (
            <div className="mt-2 space-y-1.5 border-t border-rule/40 pt-2">
              <p className={`rounded border px-2 py-1.5 text-[13px] leading-snug ${city ? "border-amber/60 bg-amber/10 text-amber" : "border-rule/50 text-ink-soft"}`}>
                {city ? "This replaces the City wallet the game made for this agent, and blocks sending from it. " : ""}
                Only for a wallet this agent manages itself. Public addresses only — never a seed phrase or a key. They
                become visible in the City; it shows no balance for them and can send nothing from them.
              </p>
              {problems.map((f) => {
                const value = fields[f.key];
                return (
                  <label key={f.key} className="block">
                    <span className="flex items-baseline justify-between text-[12px] text-ink-soft">
                      <span className="font-mono uppercase tracking-wider">{f.label}</span>
                      {value && f.problem ? <span className="text-danger">{f.problem}</span> : null}
                    </span>
                    <input
                      value={value}
                      onChange={(e) => setFields((cur) => ({ ...cur, [f.key]: e.target.value.trim() }))}
                      placeholder={`${f.prefix}…`}
                      spellCheck={false}
                      autoComplete="off"
                      className="mt-0.5 h-8 w-full rounded border border-rule bg-panel px-2 font-mono text-[13px]"
                    />
                  </label>
                );
              })}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <ConfirmAction
                  verb="Publish"
                  confirmLabel={city ? "replace the City wallet" : "show these addresses"}
                  disabled={!ready}
                  busy={busy}
                  onRun={() => void publish()}
                  onArmedChange={() => {}}
                />
                <button onClick={() => setOpen(false)} className="min-h-9 rounded border border-rule px-2.5 sign text-[13px] text-ink-soft">
                  Close
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
