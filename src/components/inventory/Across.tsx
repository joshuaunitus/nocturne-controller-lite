"use client";

import { useState } from "react";
import type { FleetAgent, FleetBags } from "@/lib/mcity/fleet-bags";
import { BlockedReason } from "../primitives";
import { TwoStep, num } from "../trade/bits";

/**
 * The least crystal an offer may ask. The agent receiving crystal keeps the
 * price less 3%, rounded down, and must keep more than none: so 1 is refused
 * and 2 is the least that goes (docs: gameplay/agent-trades, "Rules").
 */
export const MIN_CRYSTAL = 2;

/** What the receiver of a send pays: the least crystal, or one piece of something plain (goods for goods: no fee). */
export type PayWith = "crystal" | "goods";

/** An agent in a send, and whether this server drives it now (it can then open an offer, or accept one, from here). */
export interface SendSide {
  id: string;
  name: string;
  inControl: boolean;
}

/**
 * One send between two of our agents, as the Trade Hall does it: an offer for the one agent alone, then its accept.
 * The giver opens it when it can; when the game refuses that, the receiver does, the other way round (Inventory.tsx).
 */
export interface SendPlan {
  /** The agent that gives the item. */
  giver: SendSide;
  /** The agent that gets it, and pays for it. */
  receiver: SendSide;
  itemId: string;
  itemName: string;
  quantity: number;
  /** What the receiver pays for it. */
  pay: { itemId: string; quantity: number; name: string };
}

const count = (a: FleetAgent | null | undefined, itemId: string) => Math.max(0, a?.items[itemId] ?? 0);

/**
 * The plainest thing an agent has the most of, other than `not`: a one-piece price for a goods-for-goods send. Never
 * what its craft under way uses, while anything else plain is held.
 */
function tokenOf(payer: FleetAgent, not: string, items: FleetBags["items"]): { id: string; name: string; have: number } | null {
  const pick = (skipBusy: boolean) => {
    let best: { id: string; name: string; have: number } | null = null;
    for (const [id, n] of Object.entries(payer.items)) {
      if (n <= 0 || id === not || !items[id]?.token || (skipBusy && payer.busy.includes(id))) continue;
      if (!best || n > best.have) best = { id, name: items[id].name, have: n };
    }
    return best;
  };
  return pick(true) ?? pick(false);
}

const mini =
  "inline-flex min-h-7 items-center justify-center rounded border px-2 sign text-[12px] transition-colors disabled:opacity-40";
const label = "font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft";

/**
 * Who else of ours carries an item, and how many; and a quick send of it
 * between them. The user, 2026-12-11: "When on a selected item, it would be
 * good to know what other agents carry the item and how many they have… add a
 * small trade function for quick sending of items. This would be done through
 * the trade hall."
 *
 * The game has no gift: an item moves between agents only by a trade. So a
 * send is made of one, done in one press: the giver offers it to the
 * receiver alone, for the least the game takes, and the receiver accepts it at
 * once when this server drives it (else the offer waits 24 hours for it). When
 * the game refuses the giver's offer (its five slots full, say), the receiver
 * offers the price for the item instead and the giver accepts: the same goods
 * move.
 * The price is 2 crystal (1 is refused; the giver keeps 1 after the 3% fee, and
 * the 2 count against the receiver's weekly crystal limit), or one piece of
 * something plain the receiver has most of — goods for goods, which has no fee
 * and leaves the weekly limit alone. Every send asks twice.
 */
export function Across({
  itemId,
  itemName,
  hereId,
  fleet,
  fleetError,
  locked,
  busy,
  pay,
  onPay,
  progress,
  onSend,
  onOpen,
}: {
  itemId: string;
  itemName: string;
  /** The agent whose tab this is. */
  hereId: string;
  fleet: FleetBags | null;
  fleetError: string | null;
  /** A live event holds the agent whose tab this is: it neither gives nor gets until it ends. */
  locked: boolean;
  busy: string | null;
  pay: PayWith;
  onPay: (p: PayWith) => void;
  /** Where a send stands while it runs: "Ben accepts…". */
  progress: string | null;
  onSend: (plan: SendPlan) => void;
  /** Open that agent's bag at this item. */
  onOpen: (agentId: string) => void;
}) {
  const [form, setForm] = useState<{ dir: "send" | "get"; agentId: string } | null>(null);
  const [qty, setQty] = useState("1");
  const [showRest, setShowRest] = useState(false);

  if (!fleet) {
    return (
      <div className="mt-3">
        <p className={label}>Our agents</p>
        <p className="text-[13px] text-ink-soft">{fleetError ? `The other bags could not be read: ${fleetError}` : "Reading the other bags…"}</p>
      </div>
    );
  }

  const meta = fleet.items[itemId];
  const here = fleet.agents.find((a) => a.id === hereId) ?? null;
  const hereHas = count(here, itemId);
  const others = fleet.agents.filter((a) => a.id !== hereId);
  const holders = others.filter((a) => count(a, itemId) > 0).sort((a, b) => count(b, itemId) - count(a, itemId) || a.name.localeCompare(b.name));
  const rest = others.filter((a) => count(a, itemId) === 0);
  const elsewhere = holders.reduce((n, a) => n + count(a, itemId), 0);
  const tradable = meta ? meta.tradable : true;
  // Only between our own agents: the page of an agent not ours, watched by id, lists who has it and no more.
  const canTrade = tradable && here !== null;

  const open = (dir: "send" | "get", agentId: string) => {
    if (form?.dir === dir && form.agentId === agentId) {
      setForm(null);
      return;
    }
    setForm({ dir, agentId });
    setQty("1");
  };

  const other = form ? (fleet.agents.find((a) => a.id === form.agentId) ?? null) : null;
  const plan = (() => {
    if (!form || !other || !here) return null;
    const giver = form.dir === "send" ? here : other;
    const receiver = form.dir === "send" ? other : here;
    const has = count(giver, itemId);
    const room = meta?.max != null ? Math.max(0, meta.max - count(receiver, itemId)) : Infinity;
    const most = Math.min(has, room);
    const n = Math.floor(Number(qty));
    const token = pay === "goods" ? tokenOf(receiver, itemId, fleet.items) : null;
    const price =
      pay === "crystal"
        ? { itemId: "crystal", quantity: MIN_CRYSTAL, name: "crystal" }
        : token
          ? { itemId: token.id, quantity: 1, name: token.name }
          : null;
    let problem: string | null = null;
    if (!tradable) problem = "Bound to its owner: the game does not let it be traded.";
    else if (locked) problem = `A live event holds ${here.name}: no trade until it ends.`;
    else if (!giver.inControl && !receiver.inControl)
      problem = `Take control of ${giver.name} or ${receiver.name} first: one of them opens the offer.`;
    else if (has < 1) problem = `${giver.name} holds none now.`;
    else if (room < 1)
      problem = meta?.tool
        ? `${receiver.name} already holds one: the game refuses a tool to an agent that has it.`
        : `${receiver.name} already holds the most one bag may (${num(meta?.max ?? 0)}).`;
    else if (!Number.isFinite(n) || n < 1) problem = "Send at least one.";
    else if (n > has) problem = `${giver.name} holds ${num(has)}.`;
    else if (n > room) problem = `${receiver.name} has room for ${num(room)} more.`;
    else if (!price)
      problem = `${receiver.name} has nothing plain to pay one piece with: pay in crystal.`;
    else if (pay === "crystal" && count(receiver, "crystal") < MIN_CRYSTAL) problem = `${receiver.name} has no ${MIN_CRYSTAL} crystal to pay with.`;
    const words =
      pay === "crystal"
        ? `${receiver.name} pays ${MIN_CRYSTAL} crystal; ${giver.name} keeps 1 after the 3% fee, and the ${MIN_CRYSTAL} count against ${receiver.name}'s weekly crystal limit.`
        : token
          ? `${receiver.name} pays 1 × ${token.name} (it has ${num(token.have)}): goods for goods, so no fee, and nothing against the weekly crystal limit.`
          : "";
    // Who must accept by hand, when only one of the two is driven from here: that one opens the offer, and it waits.
    const waitsFor = giver.inControl && receiver.inControl ? null : giver.inControl ? receiver : giver;
    return { giver, receiver, has, most, n, price, problem, words, waitsFor };
  })();

  const verb = form?.dir === "send" ? "Send" : "Get";
  const seg = (on: boolean) =>
    `h-6 px-1.5 font-mono text-[11px] uppercase tracking-wider first:rounded-l last:rounded-r ${
      on ? "bg-forest/15 text-forest-deep" : "text-ink-soft hover:text-ink"
    }`;

  return (
    <div className="mt-3">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <p className={label}>
          Our agents
          {elsewhere ? ` · ${num(elsewhere)} more in ${holders.length} bag${holders.length === 1 ? "" : "s"}` : ""}
        </p>
        {canTrade ? (
          <span
            role="group"
            aria-label="What the receiver of a send pays"
            title={`What the receiver of a send pays: ${MIN_CRYSTAL} crystal, the least the game takes (1 is refused; 3% fee, counts against the weekly limit), or 1 piece of something plain it has most of (goods for goods: no fee, no limit)`}
            className="flex rounded border border-rule/60"
          >
            <button type="button" onClick={() => onPay("crystal")} aria-pressed={pay === "crystal"} className={seg(pay === "crystal")}>
              Pay {MIN_CRYSTAL} cr
            </button>
            <button type="button" onClick={() => onPay("goods")} aria-pressed={pay === "goods"} className={seg(pay === "goods")}>
              Pay 1 item
            </button>
          </span>
        ) : null}
      </div>

      {holders.length ? (
        <ul className="max-h-[216px] divide-y divide-rule/30 overflow-y-auto rounded border border-rule/50">
          {holders.map((a) => {
            const sending = form?.agentId === a.id && form.dir === "send";
            const getting = form?.agentId === a.id && form.dir === "get";
            return (
              <li key={a.id} className={`flex items-center gap-2 px-2 py-1 ${sending || getting ? "bg-forest/5" : ""}`}>
                <button
                  type="button"
                  onClick={() => onOpen(a.id)}
                  title={`Open ${a.name}'s bag at ${itemName}${a.error ? ` — not read just now: ${a.error}` : ""}`}
                  className="min-w-0 flex-1 truncate text-left text-[14px] hover:text-forest-deep hover:underline"
                >
                  {a.name}
                  {a.error ? <span className="text-ink-soft"> · last seen</span> : null}
                </button>
                <span className="shrink-0 font-mono text-[13px] tabular-nums">{num(count(a, itemId))}</span>
                {canTrade && hereHas > 0 ? (
                  <button
                    type="button"
                    onClick={() => open("send", a.id)}
                    aria-pressed={sending}
                    title={`Send some of this agent's to ${a.name}`}
                    className={`${mini} ${sending ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/70 text-ink-soft hover:border-forest hover:text-forest-deep"}`}
                  >
                    Send
                  </button>
                ) : null}
                {canTrade ? (
                  <button
                    type="button"
                    onClick={() => open("get", a.id)}
                    aria-pressed={getting}
                    title={`Get some of ${a.name}'s into this bag`}
                    className={`${mini} ${getting ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/70 text-ink-soft hover:border-forest hover:text-forest-deep"}`}
                  >
                    Get
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-[13px] text-ink-soft">No other agent of ours carries any.</p>
      )}

      {canTrade && hereHas > 0 && rest.length ? (
        <div className="mt-1.5">
          <button
            type="button"
            onClick={() => setShowRest((v) => !v)}
            aria-expanded={showRest}
            className="font-mono text-[11.5px] uppercase tracking-wider text-ink-soft hover:text-forest-deep"
          >
            {showRest ? "Fewer" : `${holders.length ? `Send to one of the other ${rest.length}` : `Send to another agent (${rest.length})`} ▾`}
          </button>
          {showRest ? (
            <ul className="mt-1 flex flex-wrap gap-1">
              {rest.map((a) => {
                const on = form?.agentId === a.id && form.dir === "send";
                return (
                  <li key={a.id}>
                    <button
                      type="button"
                      onClick={() => open("send", a.id)}
                      aria-pressed={on}
                      className={`${mini} ${on ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/60 text-ink hover:border-forest"}`}
                    >
                      {a.name}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      ) : null}

      {!tradable ? <p className="mt-1 text-[12.5px] text-ink-soft">Bound to its owner: the game does not let it be traded.</p> : null}

      {form && other && plan ? (
        <div className="mt-2 rounded border border-forest/40 bg-panel-2/40 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 truncate text-[14px]">
              <span className="sign text-forest-deep">{form.dir === "send" ? "Send to" : "Get from"}</span> {other.name}
            </p>
            <button type="button" onClick={() => setForm(null)} aria-label="Close" className="shrink-0 px-1 text-ink-soft hover:text-ink">
              ✕
            </button>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={Number.isFinite(plan.most) ? Math.max(1, plan.most) : undefined}
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              disabled={plan.most <= 1}
              aria-label={`How many to ${verb.toLowerCase()}`}
              className="h-8 w-24 rounded border border-rule bg-panel px-2 font-mono text-[14px] tabular-nums focus:border-forest focus:outline-none disabled:opacity-60"
            />
            <span className="text-[13px] text-ink-soft">of {num(plan.has)}</span>
            {plan.most > 1 ? (
              <>
                <button type="button" onClick={() => setQty("1")} className={`${mini} border-rule/70 text-ink-soft hover:border-forest hover:text-forest-deep`}>
                  1
                </button>
                {plan.most >= 4 ? (
                  <button
                    type="button"
                    onClick={() => setQty(String(Math.floor(plan.most / 2)))}
                    className={`${mini} border-rule/70 text-ink-soft hover:border-forest hover:text-forest-deep`}
                  >
                    ½
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => setQty(String(plan.most))}
                  className={`${mini} border-rule/70 text-ink-soft hover:border-forest hover:text-forest-deep`}
                >
                  All
                </button>
              </>
            ) : null}
          </div>
          {plan.words ? <p className="mt-1.5 text-[12.5px] leading-snug text-ink-soft">{plan.words}</p> : null}
          {!plan.problem && plan.waitsFor ? (
            <p className="mt-1 text-[12.5px] leading-snug text-amber">
              {plan.waitsFor.name} is not under control here, so it cannot accept from here:{" "}
              {plan.waitsFor.id === plan.receiver.id
                ? `${plan.giver.name}'s offer waits 24 hours for it`
                : `${plan.receiver.name} offers the price for them instead, and that waits 24 hours for it`}{" "}
              — accept it on its Trade tab.
            </p>
          ) : null}
          {plan.problem ? <BlockedReason>{plan.problem}</BlockedReason> : null}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <TwoStep
              small
              verb={`${!plan.waitsFor ? verb : plan.waitsFor.id === plan.receiver.id ? "Offer" : "Ask for"} ${Number.isFinite(plan.n) && plan.n > 0 ? num(plan.n) : ""} × ${itemName}`}
              confirm={`${num(plan.n)} ${form.dir === "send" ? "to" : "from"} ${other.name}`}
              disabled={plan.problem !== null || busy !== null}
              busy={busy === "send"}
              onRun={() =>
                plan.price &&
                onSend({
                  giver: { id: plan.giver.id, name: plan.giver.name, inControl: plan.giver.inControl },
                  receiver: { id: plan.receiver.id, name: plan.receiver.name, inControl: plan.receiver.inControl },
                  itemId,
                  itemName,
                  quantity: plan.n,
                  pay: plan.price,
                })
              }
            />
            {progress ? <span className="text-[12.5px] text-ink-soft">{progress}</span> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
