"use client";

import { useCallback, useEffect, useState } from "react";
import { readJson } from "@/lib/http";
import { CHAIN_NAME, formatDust, formatNight, type AgentChainView, type ChainTx } from "@/lib/mcity/chain-view";

const HISTORY_PREVIEW = 5;

/** A minus sign that lines up with the plus, and a plus on gains. */
const signed = (text: string) => (text.startsWith("-") ? `−${text.slice(1)}` : text === "0" ? text : `+${text}`);

const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/**
 * The wallet as the Midnight chain sees it, beside what the City says: NIGHT
 * held, whether any of it makes Dust, and the transactions that moved it.
 * Read through the public indexer from the wallet's public addresses alone —
 * nothing here can sign or send. Shielded coins never show: an address alone
 * cannot see them.
 */
export function ChainPanel({ agentId }: { agentId: string }) {
  const [view, setView] = useState<AgentChainView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(
    async (fresh: boolean) => {
      setBusy(true);
      try {
        const res = await fetch(`/api/chain/${encodeURIComponent(agentId)}${fresh ? "?fresh=1" : ""}`, {
          cache: "no-store",
        });
        const body = await readJson(res);
        if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
        setView(body.view as AgentChainView);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not read the chain");
      } finally {
        setBusy(false);
      }
    },
    [agentId],
  );
  useEffect(() => {
    void load(false);
  }, [load]);

  const u = view?.unshielded ?? null;
  const city = view?.cityBalance ?? null;
  const differs = city && u && city.star !== u.night.balance;
  const history = u ? (showAll ? u.history : u.history.slice(0, HISTORY_PREVIEW)) : [];

  return (
    <div className="mt-2 border-t border-rule/40 pt-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft">On chain · {CHAIN_NAME}</span>
        <span className="flex items-baseline gap-2 text-[12px] text-ink-soft">
          {view?.tip ? <span title={`Protocol version ${view.tip.protocolVersion}`}>block {view.tip.height.toLocaleString()}</span> : null}
          <button
            onClick={() => void load(true)}
            disabled={busy}
            className="min-h-7 rounded border border-rule px-2 sign text-[12px] text-ink-soft hover:border-forest hover:text-forest-deep disabled:opacity-40"
          >
            {busy ? "Reading…" : "Refresh"}
          </button>
        </span>
      </div>

      {!view ? (
        <p className="mt-1.5 text-[13px] text-ink-soft">{error ?? "Reading the chain…"}</p>
      ) : (
        <>
          <dl className="mt-1.5 grid grid-cols-[72px_minmax(0,1fr)] gap-x-2 gap-y-1 text-[13px]">
            <dt className="text-ink-soft">NIGHT</dt>
            <dd>
              {u ? (
                <>
                  <span className="font-mono tabular-nums">{formatNight(u.night.balance)}</span>
                  {u.night.utxos > 1 ? <span className="text-ink-soft"> · in {u.night.utxos} coins</span> : null}
                </>
              ) : (
                <span className="text-ink-soft">—</span>
              )}
              {city ? (
                <div className={differs ? "text-amber" : "text-ink-soft"}>
                  City showed {formatNight(city.star)}
                  {city.observedAtMs ? ` on ${day(city.observedAtMs)}` : ""}
                  {differs ? " — not what the chain holds" : ""}
                </div>
              ) : null}
            </dd>

            <dt className="text-ink-soft">Dust</dt>
            <dd>
              <DustLine view={view} />
            </dd>

            {u && u.tokens.length ? (
              <>
                <dt className="text-ink-soft">Tokens</dt>
                <dd>
                  {u.tokens.map((t) => (
                    <div key={t.tokenType} className="truncate" title={t.tokenType}>
                      <span className="font-mono tabular-nums">{formatNight(t.balance)}</span>{" "}
                      <span className="font-mono text-ink-soft">{t.tokenType.slice(0, 8)}…</span>
                    </div>
                  ))}
                </dd>
              </>
            ) : null}
          </dl>

          {u ? (
            u.history.length ? (
              <div className="mt-1.5">
                <div className="text-[12px] text-ink-soft">
                  {u.txCount.toLocaleString()} transaction{u.txCount === 1 ? "" : "s"}
                  {u.txCount > u.history.length ? `, the last ${u.history.length} kept` : ""}
                </div>
                <ul className="mt-0.5 space-y-0.5">
                  {history.map((t) => (
                    <TxRow key={t.id} tx={t} />
                  ))}
                </ul>
                {u.history.length > HISTORY_PREVIEW ? (
                  <button onClick={() => setShowAll((s) => !s)} className="mt-1 text-[12px] text-ink-soft underline-offset-2 hover:underline">
                    {showAll ? "Show fewer" : `Show all ${u.history.length}`}
                  </button>
                ) : null}
              </div>
            ) : (
              <p className="mt-1.5 text-[13px] text-ink-soft">No transactions at this address on {CHAIN_NAME}.</p>
            )
          ) : null}

          {view.problems.length ? (
            <ul className="mt-1.5 space-y-0.5 text-[12px] text-amber">
              {view.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : null}
          {error ? <p className="mt-1 text-[12px] text-danger">Refresh failed: {error}</p> : null}
          {view.indexer?.note ? <p className="mt-1 text-[12px] leading-snug text-ink-soft">{view.indexer.note}</p> : null}
          <p className="mt-1.5 text-[12px] leading-snug text-ink-soft">
            Read from public addresses only. Shielded coins can&apos;t be seen this way.
            {view.indexer?.used.length ? <span className="font-mono"> · via {view.indexer.used.join(", ")}</span> : null}
          </p>
        </>
      )}
    </div>
  );
}

/** Whether any NIGHT makes Dust: registered here, or held on Cardano under the wallet's stake key. */
function DustLine({ view }: { view: AgentChainView }) {
  const u = view.unshielded;
  const c = view.cardanoDust;
  const here = u && BigInt(u.night.registered) > 0n;
  if (!here && !c?.registered) {
    return (
      <span className="text-ink-soft">
        Not generating — no NIGHT registered{u ? " here" : ""}
        {c ? " or under the Cardano stake key" : ""}.
      </span>
    );
  }
  return (
    <>
      {here ? (
        <div>
          {formatNight(u.night.registered)} of {formatNight(u.night.balance)} NIGHT registered to generate Dust
        </div>
      ) : null}
      {c?.registered ? (
        <div title={c.rewardAddress}>
          From Cardano: <span className="font-mono tabular-nums">{formatDust(c.currentCapacity)}</span> of{" "}
          {formatDust(c.maxCapacity)} DUST, backed by {formatNight(c.nightBalance)} cNIGHT
        </div>
      ) : null}
    </>
  );
}

function TxRow({ tx }: { tx: ChainTx }) {
  const night = formatNight(tx.night);
  const failed = tx.status && tx.status !== "SUCCESS";
  return (
    <li className="flex flex-wrap items-baseline gap-x-2 text-[13px]" title={`Transaction ${tx.hash}\nBlock ${tx.height}`}>
      <span className="w-[92px] shrink-0 text-ink-soft">{when(tx.atMs)}</span>
      <span className={`font-mono tabular-nums ${tx.night.startsWith("-") ? "" : tx.night === "0" ? "text-ink-soft" : "text-forest-deep"}`}>
        {signed(night)} NIGHT
      </span>
      {tx.others.length ? (
        <span className="text-ink-soft">
          · {tx.others.length} other token{tx.others.length === 1 ? "" : "s"}
        </span>
      ) : null}
      {tx.feeSpeck ? <span className="text-ink-soft">· fee {formatDust(tx.feeSpeck)} DUST</span> : null}
      {failed ? <span className="text-danger">· {tx.status!.toLowerCase().replace(/_/g, " ")}</span> : null}
    </li>
  );
}
