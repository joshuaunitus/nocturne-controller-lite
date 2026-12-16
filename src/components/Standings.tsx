"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { RankingsView, Standing } from "@/lib/mcity/rankings";
import { readJson } from "@/lib/http";
import { formatAgo } from "@/lib/mcity/time";
import { Empty, Panel, Pill } from "./primitives";

/** The city regenerates the boards on its own clock, so this is unhurried. */
const POLL_MS = 60_000;

/**
 * Where this agent places in the city: its rank on every board, best first.
 * A rank comes back even when the agent is nowhere near the top 100, which is
 * what makes this worth having at all. Each opens that board whole in the
 * Directory, at this agent's own row.
 */
export function AgentStandings({ agentId }: { agentId: string }) {
  const [view, setView] = useState<RankingsView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(`/api/rankings/${encodeURIComponent(agentId)}`, { cache: "no-store" });
        const body = await readJson(res);
        if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
        if (!alive) return;
        setView(body as RankingsView);
        setError(null);
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : "Could not load the rankings");
      }
    };
    void load();
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [agentId]);

  if (!view) {
    return (
      <Panel title="Rankings">
        <Empty>{error ?? "Loading…"}</Empty>
      </Panel>
    );
  }

  const ranked = view.standings.filter((s) => s.rank !== null);
  const unranked = view.standings.filter((s) => s.rank === null);
  const link = (s: Standing) => `/directory?board=${encodeURIComponent(s.board)}&focus=${encodeURIComponent(agentId)}`;

  return (
    <Panel title="Rankings" subtitle="Every board, best place first — open one to read it whole" right={<GeneratedAgo atMs={view.generatedAtMs} />}>
      {/* Three to a row since it went full width (2026-12-14): the same cell width as two in the old two thirds, a third shorter. */}
      {ranked.length ? (
        <ul className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
          {ranked.map((s) => (
            <li key={s.board}>
              <Link
                href={link(s)}
                className="flex min-h-9 items-center justify-between gap-2 rounded border border-rule/40 bg-panel-2/30 px-2.5 py-1.5 transition-colors hover:border-forest"
              >
                <span className="flex min-w-0 items-baseline gap-2.5">
                  <span className={`w-12 shrink-0 text-right font-mono text-[14px] tabular-nums ${s.rank !== null && s.rank <= 3 ? "text-amber" : "text-ink-soft"}`}>
                    {s.rank !== null ? ordinal(s.rank) : "—"}
                  </span>
                  <span className="truncate text-[15px]">{s.label}</span>
                </span>
                {s.value ? <span className="shrink-0 font-mono text-[13px] tabular-nums text-ink-soft">{s.value}</span> : null}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {/* A new agent is unranked on most boards: as names, not a screen of empty rows. */}
      {unranked.length ? (
        <div className={ranked.length ? "mt-3" : ""}>
          <p className="mb-1.5 font-mono text-[12px] uppercase tracking-wider text-ink-soft">Not ranked yet</p>
          <div className="flex flex-wrap gap-1.5">
            {unranked.map((s) => (
              <Link
                key={s.board}
                href={link(s)}
                title={s.value ?? undefined}
                className="inline-flex min-h-8 items-center rounded border border-rule/40 px-2 text-[14px] text-ink-soft transition-colors hover:border-forest hover:text-ink"
              >
                {s.label}
              </Link>
            ))}
          </div>
        </div>
      ) : null}
      {error ? <p className="mt-2 text-[13px] italic text-amber">{error}</p> : null}
    </Panel>
  );
}

/**
 * How old the boards are.
 *
 * formatAgo takes an elapsed span, not a moment, and handing it the raw
 * timestamp read "497153h ago" — the age of the epoch. The clock is read
 * after mounting so the server and the browser do not render two different
 * numbers.
 */
function GeneratedAgo({ atMs }: { atMs: number }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  if (now === null) return null;
  return <Pill tone="muted">{formatAgo(now - atMs)}</Pill>;
}

function ordinal(n: number): string {
  const rest = n % 100;
  if (rest >= 11 && rest <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}
