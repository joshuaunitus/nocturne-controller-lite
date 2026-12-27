"use client";

import { useState, type ReactNode } from "react";
import type { TradeView } from "@/lib/mcity/agent-trades";
import { Empty, SpriteIcon } from "../primitives";
import { num } from "./bits";
import { ItemTip } from "./ItemFacts";
import { merchantWay, type LedgerRow, type Moved, type Who } from "./ledger-read";

/**
 * What was traded, sold, delivered and sent, newest first, kept on disk (ledger.ts), in two parts:
 *
 * - the Ledger: trades with other agents, the city's merchants, quests, and crystal sent to anyone not ours;
 * - Between our agents: items and crystal moved from one of our own agents to another — a send by a named offer, or a
 *   crystal transfer. They are not trades, and kept apart since 2026-12-26: the ledger had shown every one of
 *   them as a trade.
 *
 * Each line says what happened and with whom, then what came into the bag and what went out of it, each item with its
 * picture. An item's name opens its offers in the Trade Hall above, with its card on hover; an agent's name opens
 * that agent. Lines are grouped by day. An offer is one line: the line that opened it folds into the one that says
 * how it ended (ledger-read.ts). Refusals are here too — the game accepts a trade it means to refuse and says why
 * only afterwards.
 */

export interface LedgerLinks {
  view: TradeView | null;
  /** An item's offers in the Trade Hall. */
  onItem?: (itemId: string) => void;
  /** One of our agents, on this same tab. */
  onOurs?: (id: string) => void;
}

type Show = "all" | "agent_trade" | "taken" | "trade" | "crystal_transfer" | "quests" | "failed" | "pending";

const SHOWS: { id: Show; label: string; test: (r: LedgerRow) => boolean }[] = [
  { id: "all", label: "All", test: () => true },
  { id: "agent_trade", label: "Agent trades", test: (r) => r.e.kind === "agent_trade" },
  { id: "taken", label: "Offers taken", test: (r) => r.e.offerEnd === "taken" },
  { id: "trade", label: "Merchants", test: (r) => r.e.kind === "trade" },
  { id: "crystal_transfer", label: "Crystal sent", test: (r) => r.e.kind === "crystal_transfer" },
  { id: "quests", label: "Quests", test: (r) => r.e.kind === "deliver_quest" || r.e.kind === "deliver_contract" },
  { id: "failed", label: "Refused", test: (r) => r.e.status === "failed" },
  { id: "pending", label: "Unconfirmed", test: (r) => r.e.status === "pending" },
];

/** The trades: everything but moves between our own agents. */
export function Ledger({ rows, links }: { rows: LedgerRow[]; links: LedgerLinks }) {
  const [show, setShow] = useState<Show>("all");
  const test = SHOWS.find((s) => s.id === show)!.test;
  const list = rows.filter(test);
  return (
    <section className="@container overflow-hidden rounded-md border border-rule/70 bg-panel">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-rule/70 px-4 py-2.5">
        <div className="min-w-0">
          <h2 className="sign text-[17px] leading-tight text-ink">Ledger</h2>
          <p className="mt-0.5 text-[12.5px] text-ink-soft">Trades with other agents, merchants and quests. Moves between our own agents are in their own list below.</p>
        </div>
        <Chips options={SHOWS.map((s) => ({ id: s.id, label: s.label, n: rows.filter(s.test).length }))} on={show} onPick={(id) => setShow(id as Show)} />
      </header>
      <Rows rows={list} links={links} ours={false} empty={rows.length ? "No line of this kind." : "Nothing traded, sold or delivered yet."} />
    </section>
  );
}

/** Items and crystal moved between our own agents: never trades, so never in the Ledger. */
export function OurMoves({ rows, links }: { rows: LedgerRow[]; links: LedgerLinks }) {
  const [who, setWho] = useState<string>("all");
  const agents = new Map<string, { name: string; n: number }>();
  for (const r of rows) {
    const key = r.who?.id ?? r.who?.name ?? "";
    const a = agents.get(key) ?? { name: r.who?.name ?? "", n: 0 };
    a.n += 1;
    agents.set(key, a);
  }
  const options = [
    { id: "all", label: "All", n: rows.length },
    ...[...agents].sort((a, b) => b[1].n - a[1].n || a[1].name.localeCompare(b[1].name)).map(([id, a]) => ({ id, label: a.name, n: a.n })),
  ];
  const list = who === "all" ? rows : rows.filter((r) => (r.who?.id ?? r.who?.name) === who);
  return (
    <section className="@container overflow-hidden rounded-md border border-rule/70 bg-panel">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-rule/70 px-4 py-2.5">
        <div className="min-w-0">
          <h2 className="sign text-[17px] leading-tight text-ink">Between our agents</h2>
          <p className="mt-0.5 text-[12.5px] text-ink-soft">Items and crystal moved to and from our own agents: sends by named offer, and crystal transfers. Not trades.</p>
        </div>
        {rows.length ? <Chips options={options} on={agents.has(who) ? who : "all"} onPick={setWho} /> : null}
      </header>
      <Rows rows={list} links={links} ours empty="Nothing moved between our agents yet." />
    </section>
  );
}

function Chips({ options, on, onPick }: { options: { id: string; label: string; n: number }[]; on: string; onPick: (id: string) => void }) {
  return (
    <div role="group" aria-label="Which lines" className="flex flex-wrap items-center gap-1">
      {options.map((s) => {
        if (s.id !== "all" && !s.n) return null;
        const active = on === s.id;
        return (
          <button
            key={s.id}
            type="button"
            aria-pressed={active}
            onClick={() => onPick(s.id)}
            className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 sign text-[12px] transition-colors ${
              active ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/70 text-ink-soft hover:border-forest hover:text-ink"
            }`}
          >
            {s.label}
            <span className="font-mono text-[11px] tracking-normal opacity-80">{s.n}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Time, what happened, what came in, what went out: on a wide panel four columns, on a narrow one the two last under. */
const COLS = "grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 @3xl:grid-cols-[4.5rem_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)]";

function Rows({ rows, links, ours, empty }: { rows: LedgerRow[]; links: LedgerLinks; ours: boolean; empty: string }) {
  if (!rows.length) return <div className="p-4 pt-3"><Empty>{empty}</Empty></div>;
  const groups: { day: string; rows: LedgerRow[] }[] = [];
  for (const r of rows) {
    const day = dayLabel(r.e.atMs);
    if (groups.at(-1)?.day !== day) groups.push({ day, rows: [] });
    groups.at(-1)!.rows.push(r);
  }
  return (
    <div className="max-h-[30rem] overflow-y-auto">
      <div className={`sticky top-0 z-[2] hidden border-b border-rule/50 bg-panel-2 px-4 py-1.5 font-mono text-[11px] uppercase tracking-[0.12em] text-ink-soft @3xl:grid ${COLS}`}>
        <span>Time</span>
        <span>{ours ? "With" : "What"}</span>
        <span>Came in</span>
        <span>Went out</span>
      </div>
      {groups.map((g) => (
        <section key={g.day} aria-label={g.day}>
          <h3 className="sticky top-0 z-[1] border-b border-rule/40 bg-panel/95 px-4 py-1 font-mono text-[11px] uppercase tracking-[0.12em] text-ink-soft backdrop-blur @3xl:top-[29px]">
            {g.day}
          </h3>
          <ul className="divide-y divide-rule/25">
            {g.rows.map((r) => (
              <Row key={r.key} r={r} links={links} ours={ours} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Row({ r, links, ours }: { r: LedgerRow; links: LedgerLinks; ours: boolean }) {
  const ins = r.moves.filter((m) => (m.qty ?? 0) > 0);
  const outs = r.moves.filter((m) => (m.qty ?? 0) < 0 || m.qty === null);
  const terms = !r.moves.length && r.terms ? r.terms : null;
  const token = ours ? tokenOf(r) : null;
  const shut = r.e.status === "failed";
  return (
    <li className={`${COLS} items-start gap-y-1 px-4 py-2 text-[13.5px] ${shut ? "bg-danger/[0.04]" : ""}`}>
      <span className="pt-px font-mono text-[12px] text-ink-soft tabular-nums" title={new Date(r.e.atMs).toLocaleString()}>
        {new Date(r.e.atMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
      </span>
      <span className="min-w-0">
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          {ours ? <OurWords r={r} token={token} links={links} /> : <TradeWords r={r} links={links} />}
          <Status r={r} />
        </span>
        {r.note && (r.e.status !== "confirmed" || r.kind === "other" || r.kind === "lost" || r.kind === "closed") ? (
          <span className={`mt-0.5 block truncate text-[12px] ${shut ? "text-danger/90" : "text-ink-soft"}`} title={r.note}>
            {r.note}
          </span>
        ) : null}
      </span>
      {/* Narrow: what came in and went out on one line under the words. Wide: a column each. */}
      <span className="col-start-2 flex min-w-0 flex-wrap gap-x-4 gap-y-1 @3xl:contents">
        <Side moves={terms ? [terms.want] : ins} sign="+" dim={!!terms} token={token} links={links} />
        <Side moves={terms ? [terms.give] : outs} sign="−" dim={!!terms} token={token} links={links} />
      </span>
    </li>
  );
}

/** A column of items: each its count, its picture and its name, the name leading to its offers. */
function Side({ moves, sign, dim, token, links }: { moves: Moved[]; sign: "+" | "−"; dim: boolean; token: Moved | null; links: LedgerLinks }) {
  if (!moves.length) return <span className="hidden text-ink-soft/40 @3xl:block">—</span>;
  return (
    <span className="flex min-w-0 flex-col gap-0.5" title={dim ? "The offer's terms: nothing moved" : undefined}>
      {moves.map((m, i) => (
        <Amount key={`${m.name}-${i}`} m={m} sign={sign} dim={dim || m === token} links={links} />
      ))}
    </span>
  );
}

function Amount({ m, sign, dim, links }: { m: Moved; sign: "+" | "−"; dim: boolean; links: LedgerLinks }) {
  const n = m.qty === null ? null : Math.abs(m.qty);
  const tone = dim ? "text-ink-soft" : sign === "+" ? "text-forest-deep" : "text-ink";
  const name = <span className="truncate">{m.name}</span>;
  const press = links.onItem && m.item && m.item.id !== "crystal" ? links.onItem : null;
  return (
    <span className={`flex min-w-0 items-center gap-1.5 ${dim ? "opacity-60" : ""}`}>
      <span className={`shrink-0 font-mono text-[13px] tabular-nums ${tone}`}>
        {n === null ? sign : `${sign}${num(n)}`}
      </span>
      {m.item?.icon ? <SpriteIcon icon={m.item.icon} size={18} /> : <span className="inline-block h-[18px] w-[18px] shrink-0 rounded-sm border border-rule/50" aria-hidden="true" />}
      {press && m.item ? (
        <ItemName item={m.item} view={links.view}>
          <button
            type="button"
            onClick={() => press(m.item!.id)}
            aria-label={`Every offer with ${m.name}, in the Trade Hall`}
            title={links.view ? undefined : `Every offer with ${m.name}, in the Trade Hall`}
            className="flex min-w-0 text-left text-ink decoration-dotted underline-offset-2 transition-colors hover:text-forest-deep hover:underline"
          >
            {name}
          </button>
        </ItemName>
      ) : (
        <span className="flex min-w-0">{name}</span>
      )}
    </span>
  );
}

/** The item's card on hover, where the hall knows what the item is. */
function ItemName({ item, view, children }: { item: NonNullable<Moved["item"]>; view: TradeView | null; children: ReactNode }) {
  if (!view) return <>{children}</>;
  return (
    <ItemTip item={item} view={view} action={`Click for every offer with ${item.name}`}>
      {children}
    </ItemTip>
  );
}

/** An agent's name: one of ours opens it here, on this tab; anyone else's page, read only, in a new tab. */
function Agent({ who, links }: { who: Who | null; links: LedgerLinks }) {
  if (!who) return null;
  if (who.ours && who.id && links.onOurs) {
    const id = who.id;
    return (
      <a
        href={`/agent/${encodeURIComponent(id)}`}
        title={`${who.name} — one of ours: open its Trade tab`}
        onClick={(e) => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          links.onOurs!(id);
        }}
        className="font-medium text-forest-deep decoration-dotted underline-offset-2 hover:underline"
      >
        {who.name}
      </a>
    );
  }
  if (who.id) {
    return (
      <a
        href={`/agent/${encodeURIComponent(who.id)}`}
        target="_blank"
        rel="noopener"
        title={`${who.name} — open its page, read only, in a new tab`}
        className="font-medium text-ink decoration-dotted underline-offset-2 hover:text-forest-deep hover:underline"
      >
        {who.name}
      </a>
    );
  }
  return <span className="font-medium text-ink">{who.name}</span>;
}

const quiet = "text-ink-soft";

/** What happened, in words, for a line of the Ledger. */
function TradeWords({ r, links }: { r: LedgerRow; links: LedgerLinks }) {
  const s = r.e.status;
  const by = (done: string, waiting: string, refused: string) => (s === "confirmed" ? done : s === "pending" ? waiting : refused);
  const who = <Agent who={r.who} links={links} />;
  switch (r.kind) {
    case "accept":
      return r.who ? (
        <span>
          {by("Took", "Taking", "Couldn't take")} {who}&rsquo;s offer
        </span>
      ) : (
        <span>{by("Took an offer", "Taking an offer", "Couldn't take an offer")}</span>
      );
    case "offer":
      return (
        <span>
          {by("Offered", "Offering", "Couldn't offer")} {r.who ? <>to {who}</> : r.toAnyone ? <span className={quiet}>to anyone</span> : null}
        </span>
      );
    case "withdraw":
      return (
        <span>
          {by("Withdrew an offer", "Withdrawing an offer", "Couldn't withdraw an offer")}
          {r.who ? <> to {who}</> : null}
          {r.elsewhere ? <span className={quiet}> · not from here</span> : null}
          <Opened r={r} />
        </span>
      );
    case "taken":
      return (
        <span>
          Offer taken{r.who ? <> by {who}</> : null}
          {r.toAnyone ? <span className={quiet}> · to anyone</span> : null}
          <Opened r={r} />
        </span>
      );
    case "ran_out":
      return (
        <span>
          Offer ran out<span className={quiet}> · nobody took it</span>
          <Opened r={r} />
        </span>
      );
    case "lost":
      return <span>Offer lost<Opened r={r} /></span>;
    case "gone":
      return <span>Offer gone<Opened r={r} /></span>;
    case "closed":
      return <span>Offer closed by the game<Opened r={r} /></span>;
    case "merchant": {
      const way = merchantWay(r);
      return (
        <span>
          {s === "confirmed" && way === "sold" ? "Sold to " : s === "confirmed" && way === "bought" ? "Bought from " : s === "failed" ? "Refused by " : ""}
          <span className="font-medium text-ink">{r.place}</span>
        </span>
      );
    }
    case "send":
      return (
        <span>
          {by("Sent crystal to", "Sending crystal to", "Couldn't send crystal to")} {who}
        </span>
      );
    case "receive":
      return <span>Crystal from {who}</span>;
    case "quest":
      return (
        <span>
          {by("Delivered", "Delivering", "Couldn't deliver")} <span className="font-medium text-ink">{r.place}</span>
          {r.e.kind === "deliver_contract" ? <span className={quiet}> · contract</span> : null}
        </span>
      );
    default:
      return <span className="text-ink-soft">{r.e.detail}</span>;
  }
}

/**
 * The item a send between our agents was paid with, when it is plain which: a send goes as a trade, with a token
 * price — 2 or 3 crystal, or one of a plain good (Inventory.tsx, automation.ts passItem). Shown muted. Null for a
 * swap where both sides are as small.
 */
function tokenOf(r: LedgerRow): Moved | null {
  const all = r.moves.length ? r.moves : r.terms ? [r.terms.give, r.terms.want] : [];
  if (all.length !== 2) return null;
  const [a, b] = all;
  const n = (m: Moved) => Math.abs(m.qty ?? 0);
  const crystal = (m: Moved) => m.item?.id === "crystal" || m.name === "Crystal";
  if (crystal(a) && n(a) <= 3 && !(crystal(b) && n(b) <= 3)) return a;
  if (crystal(b) && n(b) <= 3 && !(crystal(a) && n(a) <= 3)) return b;
  if (n(a) <= 3 && n(b) > 3) return a;
  if (n(b) <= 3 && n(a) > 3) return b;
  return null;
}

/** Which way a move between our agents went, by what was not its token price. */
function wayOf(r: LedgerRow, token: Moved | null): "to" | "from" | "both" {
  if (r.kind === "send") return "to";
  if (r.kind === "receive") return "from";
  const all = r.moves.length ? r.moves : r.terms ? [r.terms.give, r.terms.want] : [];
  const real = all.filter((m) => m !== token);
  if (token && real.length === 1) return (real[0].qty ?? 0) > 0 ? "from" : "to";
  return "both";
}

/** What happened, in words, for a move between our agents: which way, and with whom. */
function OurWords({ r, token, links }: { r: LedgerRow; token: Moved | null; links: LedgerLinks }) {
  const way = wayOf(r, token);
  const [before, after] = ourWords(r, way);
  return (
    <span>
      <span className="mr-1 font-mono text-[13px] text-ink-soft" aria-hidden="true">
        {way === "to" ? "→" : way === "from" ? "←" : "⇄"}
      </span>
      {before} <Agent who={r.who} links={links} />
      {after}
      <Opened r={r} />
    </span>
  );
}

/** The words before the other agent's name and after it. */
function ourWords(r: LedgerRow, way: "to" | "from" | "both"): [string, string] {
  const s = r.e.status;
  if (r.kind === "send") return [s === "confirmed" ? "Sent crystal to" : s === "pending" ? "Sending crystal to" : "Couldn't send crystal to", ""];
  if (r.kind === "receive") return ["Crystal from", ""];
  if (r.kind === "accept" && s !== "confirmed") return [s === "pending" ? "Taking" : "Couldn't take", "\u2019s offer"];
  if (r.kind === "offer" && s !== "confirmed") return [s === "pending" ? "Offering to" : "Couldn't offer to", ""];
  if (r.kind === "withdraw") return [s === "confirmed" ? "Withdrew an offer to" : s === "pending" ? "Withdrawing an offer to" : "Couldn't withdraw an offer to", ""];
  if (r.kind === "ran_out") return ["Offer to", " ran out"];
  if (r.kind === "lost") return ["Offer to", " lost"];
  if (r.kind === "gone") return ["Offer to", " gone"];
  if (r.kind === "closed") return ["Offer to", " closed by the game"];
  if (r.kind === "offer") return [way === "to" ? "Sending to" : way === "from" ? "Getting from" : "Swap offered to", ""];
  if (r.kind === "accept" || r.kind === "taken") return [way === "to" ? "Sent to" : way === "from" ? "Got from" : "Swapped with", ""];
  return [r.e.detail, ""];
}

/** A send between our agents is offered and taken in the same few seconds: its making is not worth a word. */
const OPENED_WORTH_MS = 5 * 60_000;

/** When the offer an end line closes was made, where that was a while before. */
function Opened({ r }: { r: LedgerRow }) {
  if (!r.openedAtMs || r.e.atMs - r.openedAtMs < OPENED_WORTH_MS) return null;
  const same = dayLabel(r.openedAtMs) === dayLabel(r.e.atMs);
  const at = new Date(r.openedAtMs);
  const words = same
    ? at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : at.toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
  return (
    <span className="text-ink-soft" title={`Offered ${at.toLocaleString()}`}>
      {" "}
      · offered {words}
    </span>
  );
}

/** Not done, or refused, or an offer still standing: a small chip after the words. */
function Status({ r }: { r: LedgerRow }) {
  const chip = "inline-flex items-center rounded-full border px-2 font-mono text-[10.5px] uppercase tracking-wider";
  if (r.e.status === "failed") return <span className={`${chip} border-danger/60 text-danger`}>refused</span>;
  if (r.e.status === "pending")
    return (
      <span className={`${chip} border-amber/60 text-amber`} title={r.note ?? undefined}>
        unconfirmed
      </span>
    );
  if (r.kind === "offer" && r.until)
    return (
      <span className={`${chip} border-forest bg-forest/10 text-forest-deep`} title={`Open until ${r.until}, unless it is taken or withdrawn first`}>
        open · until {r.until}
      </span>
    );
  if (r.e.offerEnd === "unfunded") return <span className={`${chip} border-danger/60 text-danger`}>lost</span>;
  return null;
}

/** "Today", "Yesterday", or the day: "Wed 24 Dec". */
function dayLabel(atMs: number): string {
  const d = new Date(atMs);
  const today = new Date();
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(today) - start(d)) / 86_400_000);
  const date = d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
  return days === 0 ? `Today · ${date}` : days === 1 ? `Yesterday · ${date}` : date;
}
