"use client";

import { useState } from "react";
import type { TransactionEvent } from "@/lib/mcity/ledger";
import { Empty } from "../primitives";

const KIND_LABEL: Record<TransactionEvent["kind"], string> = {
  trade: "Merchant",
  crystal_transfer: "Transfer",
  agent_trade: "Agent trade",
  deliver_quest: "Quest",
  // Before skill 2026-10-31 a quest was a contract; older lines keep the name.
  deliver_contract: "Contract",
};

type Show = "all" | "agent_trade" | "taken" | "trade" | "crystal_transfer" | "quests" | "failed";

const SHOWS: { id: Show; label: string; test: (e: TransactionEvent) => boolean }[] = [
  { id: "all", label: "All", test: () => true },
  { id: "agent_trade", label: "Agent trades", test: (e) => e.kind === "agent_trade" },
  { id: "taken", label: "Offers taken", test: (e) => e.offerEnd === "taken" },
  { id: "trade", label: "Merchants", test: (e) => e.kind === "trade" },
  { id: "crystal_transfer", label: "Transfers", test: (e) => e.kind === "crystal_transfer" },
  { id: "quests", label: "Quests", test: (e) => e.kind === "deliver_quest" || e.kind === "deliver_contract" },
  { id: "failed", label: "Refused", test: (e) => e.status === "failed" },
];

/** How an offer ended, on the line that opened it. */
const END_WORDS: Record<NonNullable<TransactionEvent["offerEnd"]>, string> = {
  taken: "taken",
  withdrawn: "withdrawn",
  expired: "ran out",
  unfunded: "lost",
  closed: "closed",
  unseen: "gone",
};

/**
 * What was traded, sent and delivered, newest first, kept on disk. Refusals
 * are here too — the game accepts a trade it means to refuse and says why only
 * afterwards. A chip a kind, each with how many; the list scrolls in its own box.
 * An offer's end has a line of its own (offer-watch.ts), and the line that
 * opened the offer says it too, with when.
 */
export function Ledger({ entries }: { entries: TransactionEvent[] }) {
  const [show, setShow] = useState<Show>("all");
  const test = SHOWS.find((s) => s.id === show)!.test;
  const list = entries.filter(test);
  const ends = new Map(entries.flatMap((e) => (e.offerEnd && e.offerId ? [[e.offerId, e] as const] : [])));
  return (
    <section className="overflow-hidden rounded-md border border-rule/70 bg-panel">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-rule/70 px-4 py-2.5">
        <h2 className="sign text-[17px] leading-tight text-ink">Ledger</h2>
        <div role="group" aria-label="Which lines" className="flex flex-wrap items-center gap-1">
          {SHOWS.map((s) => {
            const n = entries.filter(s.test).length;
            if (s.id !== "all" && !n) return null;
            const on = show === s.id;
            return (
              <button
                key={s.id}
                type="button"
                aria-pressed={on}
                onClick={() => setShow(s.id)}
                className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 sign text-[12px] transition-colors ${
                  on ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/70 text-ink-soft hover:border-forest hover:text-ink"
                }`}
              >
                {s.label}
                <span className="font-mono text-[11px] tracking-normal opacity-80">{n}</span>
              </button>
            );
          })}
        </div>
      </header>
      <div className="max-h-72 overflow-y-auto p-4 pt-3">
        {list.length ? (
          <ul className="space-y-1">
            {list.map((e) => {
              const end = e.offerId && !e.offerEnd && /^Offer(ed|ing) /.test(e.detail) ? ends.get(e.offerId) : undefined;
              return (
                <li key={`${e.atMs}-${e.kind}-${e.detail}`} className="flex items-baseline gap-3 text-[14px]">
                  <span className="shrink-0 font-mono text-[12px] uppercase tracking-wider text-ink-soft" title={new Date(e.atMs).toLocaleString()}>
                    {new Date(e.atMs).toLocaleTimeString()}
                  </span>
                  <span className="w-24 shrink-0 truncate text-[12px] uppercase tracking-wider text-ink-soft/70">{KIND_LABEL[e.kind]}</span>
                  <span className={e.status === "confirmed" ? "text-forest-deep" : e.status === "failed" ? "text-danger" : "text-ink-soft"}>
                    {e.detail}
                    {end?.offerEnd ? (
                      <span
                        title={`${end.detail} (${new Date(end.atMs).toLocaleString()})`}
                        className={`ml-2 inline-flex items-center rounded-full border px-2 align-[1px] font-mono text-[11px] uppercase tracking-wider ${
                          end.offerEnd === "taken"
                            ? "border-forest bg-forest/15 text-forest-deep"
                            : end.offerEnd === "unfunded"
                              ? "border-danger/60 text-danger"
                              : "border-rule/70 text-ink-soft"
                        }`}
                      >
                        {END_WORDS[end.offerEnd]} · {new Date(end.atMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                      </span>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <Empty>{entries.length ? "No line of this kind." : "Nothing traded, sent or delivered yet."}</Empty>
        )}
      </div>
    </section>
  );
}
