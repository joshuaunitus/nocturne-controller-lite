"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { AutomationEvent } from "@/lib/mcity/automation";
import type { WatchEvent } from "@/lib/mcity/history";
import type { ItemLogLine } from "@/lib/mcity/item-info";
import type { TransactionEvent } from "@/lib/mcity/ledger";
import type { XpEvent } from "@/lib/mcity/xplog";
import { readJson } from "@/lib/http";
import { ItemSprite } from "./Inventory";
import { Empty, Panel, Pill } from "./primitives";

/**
 * An agent's timeline: every log kept for it, in one place — the experience,
 * the bag's comings and goings, trades, what the watchdog noticed and what the
 * switches did. The other tabs keep their own near what they record — the XP
 * log on Progress, transactions on Trade, the item log on Inventory — and this
 * is where they all meet, filterable, newest first and by day. The Charts
 * beside it are the same past as numbers over time.
 *
 * "All" is the story of the agent rather than every line: a level gained
 * rather than each pull's experience, and the switches' own account left to
 * its filter — the least of it, and the noisiest.
 */

interface Logs {
  xp: XpEvent[];
  items: ItemLogLine[];
  transactions: TransactionEvent[];
  watchdog: WatchEvent[];
  automation: AutomationEvent[];
}

type Kind = "xp" | "items" | "trades" | "watchdog" | "switches";
type Filter = "all" | Kind;

const KINDS: { kind: Kind; label: string; tag: string; dot: string }[] = [
  { kind: "xp", label: "Experience", tag: "XP", dot: "bg-forest" },
  { kind: "items", label: "Items", tag: "Items", dot: "bg-ink-soft" },
  { kind: "trades", label: "Trades", tag: "Trade", dot: "bg-amber" },
  { kind: "watchdog", label: "Watchdog", tag: "Watchdog", dot: "border border-amber" },
  { kind: "switches", label: "Switches", tag: "Switch", dot: "bg-rule" },
];
const KIND = Object.fromEntries(KINDS.map((k) => [k.kind, k])) as Record<Kind, (typeof KINDS)[number]>;

const POLL_MS = 10_000;
const PAGE = 80;
const FILTER_KEY = "mcity:logs-filter";
const DAY_MS = 24 * 60 * 60_000;

const TRADE_LABEL: Record<TransactionEvent["kind"], string> = {
  trade: "Trade",
  crystal_transfer: "Transfer",
  agent_trade: "Agent trade",
  deliver_quest: "Quest",
  // Before skill 2026-10-31 a quest was a contract; older lines keep the name.
  deliver_contract: "Contract",
};
const ITEM_TONE: Record<ItemLogLine["direction"], "good" | "warn" | "muted"> = { in: "good", out: "warn", both: "muted" };

interface Row {
  key: string;
  atMs: number;
  kind: Kind;
  /** Shown under All, or only under its own filter. */
  inAll: boolean;
  /** What a search matches against. */
  text: string;
  node: ReactNode;
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const n = (v: number) => Math.round(v).toLocaleString();
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1).replace(/_/g, " ") : s);

function dayLabel(ms: number, now: number): string {
  const d = new Date(ms).toDateString();
  if (d === new Date(now).toDateString()) return "Today";
  if (d === new Date(now - DAY_MS).toDateString()) return "Yesterday";
  return new Date(ms).toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
}

export function LogsTab({
  agentId,
  agentName,
  skillName,
  ruleLabel,
}: {
  agentId: string;
  agentName: string;
  skillName: (id: string) => string;
  ruleLabel: (rule: string) => string;
}) {
  const [logs, setLogs] = useState<Logs | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE);
  // The clock day headers are read against, moved on with each read.
  const [now, setNow] = useState(() => Date.now());

  // The filter last used, kept in this browser.
  useEffect(() => {
    try {
      const kept = localStorage.getItem(FILTER_KEY);
      if (kept === "all" || KINDS.some((k) => k.kind === kept)) setFilter(kept as Filter);
    } catch {
      // No storage here; All it is.
    }
  }, []);
  const choose = (f: Filter) => {
    setFilter(f);
    setShown(PAGE);
    try {
      localStorage.setItem(FILTER_KEY, f);
    } catch {
      // Not kept; fine.
    }
  };

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(`/api/logs/${encodeURIComponent(agentId)}`, { cache: "no-store" });
        const body = await readJson(res);
        if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
        if (!alive) return;
        setLogs(body as Logs);
        setNow(Date.now());
        setError(null);
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : "Could not read the logs");
      }
    };
    // The first read always goes, so a page opened behind another window is
    // not left reading; after that, only while the page is in view, and once
    // more the moment it comes back.
    void load();
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_MS);
    const onShow = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener("visibilitychange", onShow);
    return () => {
      alive = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [agentId]);

  const rows = useMemo(() => (logs ? buildRows(logs, skillName, ruleLabel) : []), [logs, skillName, ruleLabel]);
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: 0, xp: 0, items: 0, trades: 0, watchdog: 0, switches: 0 };
    for (const r of rows) {
      c[r.kind] += 1;
      if (r.inAll) c.all += 1;
    }
    return c;
  }, [rows]);

  const q = query.trim().toLowerCase();
  const picked = rows.filter((r) => (filter === "all" ? r.inAll : r.kind === filter) && (!q || r.text.includes(q)));
  const page = picked.slice(0, shown);

  const chip = (f: Filter, label: string, dot?: string) => (
    <button
      key={f}
      type="button"
      onClick={() => choose(f)}
      aria-pressed={filter === f}
      className={`inline-flex h-8 items-center gap-1.5 rounded border px-2.5 sign text-[13px] transition-colors ${
        filter === f ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/70 text-ink-soft hover:border-forest hover:text-ink"
      }`}
    >
      {dot ? <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${dot}`} /> : null}
      {label}
      <span className="tabular-nums text-ink-soft/80">{counts[f].toLocaleString()}</span>
    </button>
  );

  return (
    <Panel
      title="Timeline"
      subtitle="Newest first"
      right={
        <input
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setShown(PAGE);
          }}
          placeholder={`Search ${agentName}'s logs`}
          aria-label={`Search ${agentName}'s logs`}
          className="h-8 w-40 rounded border border-rule bg-panel px-2 text-[14px] focus:border-forest focus:outline-none sm:w-52"
        />
      }
    >
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Which log">
        {chip("all", "All")}
        {KINDS.map((k) => chip(k.kind, k.label, k.dot))}
      </div>
      <p className="mt-1.5 text-[13px] leading-snug text-ink-soft">
        {filter === "all"
          ? "Levels gained, the bag, trades and the watchdog. Every experience gain is under Experience, and what the switches did under Switches."
          : filter === "xp"
            ? "Every gain, a line a skill each time the agent was read."
            : filter === "items"
              ? "What came into the bag and went out; runs of the same fold into one line."
              : filter === "trades"
                ? "Trades, crystal sent and quests delivered, with the ones the game refused."
                : filter === "watchdog"
                  ? "What the watchdog noticed, and when it stopped applying."
                  : "What the switches did, and what they chose not to."}
      </p>

      {error && !logs ? (
        <p className="mt-3 text-[14px] text-danger">{error}</p>
      ) : !logs ? (
        <Empty>Reading the logs…</Empty>
      ) : page.length ? (
        <>
          <ol className="mt-3">
            {page.map((r, i) => {
              const day = dayLabel(r.atMs, now);
              const newDay = i === 0 || dayLabel(page[i - 1].atMs, now) !== day;
              return (
                <li key={r.key}>
                  {newDay ? (
                    <p className={`mb-0.5 font-mono text-[12px] uppercase tracking-[0.14em] text-ink-soft ${i === 0 ? "" : "mt-4"}`}>
                      {day}
                    </p>
                  ) : null}
                  <div className={`flex items-start gap-2.5 py-1.5 ${newDay ? "" : "border-t border-rule/30"}`}>
                    <time
                      dateTime={new Date(r.atMs).toISOString()}
                      title={new Date(r.atMs).toLocaleString()}
                      className="w-[4.25rem] shrink-0 pt-0.5 font-mono text-[12px] tabular-nums text-ink-soft"
                    >
                      {clock(r.atMs)}
                    </time>
                    <span
                      title={KIND[r.kind].label}
                      className="flex w-2 shrink-0 items-center gap-1.5 pt-1.5 font-mono text-[11px] uppercase tracking-wider text-ink-soft sm:w-[5.25rem] sm:pt-0.5"
                    >
                      <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${KIND[r.kind].dot}`} />
                      {/* On a phone the dot alone says which log; the filters name them. */}
                      <span className="hidden sm:inline">{KIND[r.kind].tag}</span>
                    </span>
                    <div className="min-w-0 flex-1 text-[14.5px] leading-snug">{r.node}</div>
                  </div>
                </li>
              );
            })}
          </ol>
          {picked.length > shown ? (
            <button
              type="button"
              onClick={() => setShown((s) => s + PAGE)}
              className="mt-3 font-mono text-[12px] uppercase tracking-wider text-ink-soft hover:text-forest-deep"
            >
              Show {Math.min(PAGE, picked.length - shown)} more of {picked.length.toLocaleString()}
            </button>
          ) : null}
        </>
      ) : (
        <Empty>{q ? "Nothing in this log matches." : "Nothing logged yet."}</Empty>
      )}

      <p className="mt-3 text-[13px] italic text-ink-soft">Kept on this machine, so a restart keeps it. Longer stretches are under Charts.</p>
    </Panel>
  );
}

function buildRows(logs: Logs, skillName: (id: string) => string, ruleLabel: (rule: string) => string): Row[] {
  const rows: Row[] = [];

  for (const e of logs.xp) {
    const name = skillName(e.skillId);
    rows.push({
      key: `xp-${e.atMs}-${e.skillId}`,
      atMs: e.atMs,
      kind: "xp",
      inAll: e.leveledUp,
      text: `xp experience ${name} ${e.gained} ${e.leveledUp ? `level ${e.level}` : ""}`.toLowerCase(),
      node: (
        <p className="flex flex-wrap items-center gap-x-2">
          <span>
            {name} <span className="text-forest-deep">+{n(e.gained)} xp</span>
          </span>
          {e.leveledUp ? <Pill tone="good">now level {e.level}</Pill> : null}
        </p>
      ),
    });
  }

  for (const l of logs.items) {
    const span = l.atMs - l.firstAtMs;
    rows.push({
      key: `items-${l.key}`,
      atMs: l.atMs,
      kind: "items",
      inAll: true,
      text: `items ${l.label} ${l.changes.map((c) => c.name).join(" ")}${l.with ? ` ${l.with}` : ""}`.toLowerCase(),
      node: (
        <span className="flex flex-wrap items-center gap-1.5">
          <Pill tone={l.away ? "muted" : l.label === "Loot" ? "good" : l.label === "Tool broke" ? "danger" : ITEM_TONE[l.direction]}>{l.away ? "Unwatched" : l.label}</Pill>
          {l.changes.map((c) => (
            <span
              key={c.id}
              title={`${c.name} — ${c.total.toLocaleString()} now`}
              className="inline-flex items-center gap-1 rounded border border-rule/50 px-1.5 py-px text-[13px]"
            >
              <ItemSprite icon={c.icon} name={c.name} size={16} />
              <span className={c.delta > 0 ? "text-forest-deep" : "text-amber"}>
                {c.delta > 0 ? "+" : "−"}
                {n(Math.abs(c.delta))}
              </span>
              {c.name}
            </span>
          ))}
          {l.with ? <span className="text-[13px] text-ink-soft">with {l.with}</span> : null}
          {span > 60_000 ? <span className="text-[13px] text-ink-soft">over {Math.round(span / 60_000)} min</span> : null}
        </span>
      ),
    });
  }

  for (const t of logs.transactions) {
    rows.push({
      key: `trade-${t.atMs}-${t.kind}-${t.detail}`,
      atMs: t.atMs,
      kind: "trades",
      inAll: true,
      text: `trade ${TRADE_LABEL[t.kind]} ${t.detail} ${t.status}`.toLowerCase(),
      node: (
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-mono text-[12px] uppercase tracking-wider text-ink-soft">{TRADE_LABEL[t.kind] ?? cap(t.kind)}</span>
          <span className={t.status === "failed" ? "text-danger" : ""}>{t.detail}</span>
          {t.status === "failed" ? <Pill tone="danger">refused</Pill> : t.status === "pending" ? <Pill tone="warn">unconfirmed</Pill> : null}
        </p>
      ),
    });
  }

  for (const w of logs.watchdog) {
    rows.push({
      key: `watch-${w.atMs}-${w.code}-${w.kind}`,
      atMs: w.atMs,
      kind: "watchdog",
      inAll: true,
      text: `watchdog ${w.kind} ${w.text}`.toLowerCase(),
      node:
        w.kind === "raised" ? (
          <p className="text-amber">{w.text}</p>
        ) : (
          <p className="text-ink-soft">
            Cleared — <span className="line-through decoration-rule">{w.text}</span>
          </p>
        ),
    });
  }

  for (const a of logs.automation) {
    rows.push({
      key: `switch-${a.atMs}-${a.rule}-${a.text}`,
      atMs: a.atMs,
      kind: "switches",
      inAll: false,
      text: `switch ${ruleLabel(a.rule)} ${a.text}`.toLowerCase(),
      node: (
        <p>
          <span className="mr-1.5 font-mono text-[12px] uppercase tracking-wider text-ink-soft">{ruleLabel(a.rule)}</span>
          <span className={a.kind === "acted" ? "text-forest-deep" : a.kind === "stopped" ? "text-amber" : "text-ink-soft"}>{a.text}</span>
          {a.repeats && a.repeats > 1 ? <span className="ml-1.5 font-mono text-[12px] text-ink-soft/70">×{a.repeats}</span> : null}
        </p>
      ),
    });
  }

  return rows.sort((a, b) => b.atMs - a.atMs);
}
