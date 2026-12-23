"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ResolvedSkill } from "@/lib/mcity/snapshot";
import { readJson } from "@/lib/http";

/**
 * One skill's level table, opened from its card on the Progress tab (2026-12-22): the skill's experience; its whole
 * climb, level 1 to the top, and where the agent is on it; the level it is in now, with a bar to the next; and the
 * levels ahead, with the experience each starts at, how far off it is from here and, at the pace this skill is
 * earning, about how long.
 *
 * The climb is a bar a level, growing with what that level costs, so what is behind the agent and what is ahead read
 * at a glance. The pace is the last 15 minutes or hour of the xp log, each gain where it landed, so it reads what the
 * skill earns while it trains; the last day, spread over every hour of it, idle ones included, is the longer view.
 *
 * The table is the game's (`xpThresholds`, one curve for every skill), carried on the snapshot. The pace is the app's
 * own logs, the ones the History tab draws: every gain of the last hour with its time, and the day's hourly sums.
 */

const HOUR = 3_600_000;
/** Levels shown ahead of the current one until the whole table is asked for. */
const AHEAD = 10;
const PACE_KEY = "mcity:skill-levels-pace";
/** `source` is the History route's range: its last hour carries every gain with its time, its day hourly sums. */
const PACES = {
  "15m": { ms: 15 * 60_000, label: "15 min", over: "15 minutes", source: "1h" },
  "1h": { ms: HOUR, label: "1 h", over: "hour", source: "1h" },
  "24h": { ms: 24 * HOUR, label: "24 h", over: "24 hours", source: "24h" },
} as const;
type PaceRange = keyof typeof PACES;
const FIRST_PACE: PaceRange = "15m";
/** The pace is read again this often while the table is open: the short ones move, the day hardly. */
const REREAD_MS = { "1h": 60_000, "24h": 5 * 60_000 } as const;

type Hourly = { hourMs: number; bySkill: Record<string, number> }[];
/** One gain from the xp log: it landed somewhere between `sinceMs`, the look before, and `atMs`. */
type Gain = { atMs: number; sinceMs?: number; skill: string; xp: number };

export function SkillLevels({
  agentId,
  skill,
  thresholds,
  training,
  onClose,
}: {
  agentId: string;
  skill: ResolvedSkill;
  /** The game's table: index 0 is level 1 at nothing, index L is where level L + 1 starts. */
  thresholds: number[] | undefined;
  training: boolean;
  onClose: () => void;
}) {
  const [range, setRange] = useState<PaceRange>(FIRST_PACE);
  const [whole, setWhole] = useState(false);
  const [log, setLog] = useState<{ key: string; now: number; sinceMs: number; hourly: Hourly; gains: Gain[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const here = useRef<HTMLTableRowElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      const kept = localStorage.getItem(PACE_KEY);
      if (kept && kept in PACES) setRange(kept as PaceRange);
    } catch {
      // No storage here; the first pace it is.
    }
  }, []);
  const choose = (next: PaceRange) => {
    setRange(next);
    try {
      localStorage.setItem(PACE_KEY, next);
    } catch {
      // Not kept; fine.
    }
  };

  // Opened below the card's row, which may be off the bottom of the screen.
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [skill.id]);

  // The whole table opens on the current level, not on level one — scrolled
  // inside its own box: scrollIntoView would move the page too, and take the
  // table's heading and Close button off the top of the screen.
  useEffect(() => {
    const box = scroller.current;
    const row = here.current;
    if (!whole || !box || !row) return;
    const gap = row.getBoundingClientRect().top - box.getBoundingClientRect().top;
    box.scrollTop += gap - (box.clientHeight - row.offsetHeight) / 2;
  }, [whole]);

  // 15 minutes and an hour read the same hour of gains: switching between them reads nothing new.
  const source = PACES[range].source;
  const key = `${agentId}:${source}`;
  useEffect(() => {
    let live = true;
    const read = async () => {
      try {
        const res = await fetch(`/api/history/${encodeURIComponent(agentId)}?range=${source}`, { cache: "no-store" });
        const body = await readJson(res);
        if (!res.ok) throw new Error(body?.error ?? `Could not read the pace (${res.status}).`);
        if (!live) return;
        setLog({ key, now: body.now, sinceMs: body.sinceMs, hourly: body.hourly ?? [], gains: body.gains ?? [] });
        setError(null);
      } catch (err) {
        if (live) setError(err instanceof Error ? err.message : "Could not read the pace.");
      }
    };
    void read();
    const t = setInterval(read, REREAD_MS[source]);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [agentId, source, key]);

  // Earned in this skill over the window, and so an hour. The short windows count each gain where it landed; the day
  // is whole clock hours, and its first can reach back up to an hour before the range, so it is measured from there.
  const pace = useMemo(() => {
    if (!log || log.key !== key) return null;
    const { ms } = PACES[range];
    if (source === "1h") {
      const xp = earned(log.gains, skill.id, log.now - ms, log.now);
      return { xp, perHour: xp / (ms / HOUR) };
    }
    const xp = log.hourly.reduce((n, h) => n + (h.bySkill[skill.id] ?? 0), 0);
    const from = Math.floor(log.sinceMs / HOUR) * HOUR;
    return { xp, perHour: xp / Math.max(1, (log.now - from) / HOUR) };
  }, [log, key, range, source, skill.id]);

  const close = (
    <button
      type="button"
      onClick={onClose}
      className="h-7 rounded-full border border-rule/70 px-2.5 sign text-[12px] text-ink-soft transition-colors hover:border-forest hover:text-ink"
    >
      Close
    </button>
  );

  if (!thresholds || thresholds.length < 2) {
    return (
      <div ref={box} id={`levels-${skill.id}`} className="rounded border border-forest/60 bg-panel px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[14px] text-ink-soft">The game&apos;s level table hasn&apos;t come in yet — it rides on the next reading.</span>
          {close}
        </div>
      </div>
    );
  }

  const top = thresholds.length;
  const startOf = (L: number) => thresholds[L - 1] ?? NaN;
  const atTop = skill.level >= top || skill.nextLevelXp === null;
  const next = Math.min(top, skill.level + 1);
  const toNext = Math.max(0, startOf(next) - skill.xp);
  const perHour = pace && pace.perHour > 0 ? pace.perHour : null;
  const through = atTop ? 1 : skill.progress;
  // Never "100%" while there is still some of the level to go.
  const inPct = atTop ? 100 : Math.min(99, Math.round(through * 100));
  const over = PACES[range].over;

  const first = whole ? 1 : skill.level + 1;
  const last = whole ? top : Math.min(top, skill.level + AHEAD);
  const levels = last >= first ? Array.from({ length: last - first + 1 }, (_, i) => first + i) : [];

  return (
    <div ref={box} id={`levels-${skill.id}`} className="rounded border border-forest/60 bg-panel px-3 py-2.5 sm:px-4 sm:py-3">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-[16px]">{skill.name}</span>
            <span className="font-mono text-[13px] text-forest-deep">lv {skill.level}</span>
            {training ? <span className="font-mono text-[11px] uppercase tracking-wider text-forest-deep">training now</span> : null}
          </div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="font-cond text-[36px] font-bold leading-none tabular-nums text-forest">{skill.xp.toLocaleString()}</span>
            <span className="sign text-[15px] text-forest-deep">xp</span>
          </div>
        </div>
        <div className="flex flex-col items-end gap-1.5">
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <span className="text-[12px] text-ink-soft">Pace</span>
            {(Object.keys(PACES) as PaceRange[]).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => choose(r)}
                aria-pressed={range === r}
                className={`h-7 rounded-full border px-2.5 sign text-[12px] transition-colors ${
                  range === r ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/70 text-ink-soft hover:border-forest hover:text-ink"
                }`}
              >
                {PACES[r].label}
              </button>
            ))}
            <span className="ml-1.5">{close}</span>
          </div>
          <div className="text-right text-[13px] tabular-nums text-ink-soft">
            {error ? (
              error
            ) : !pace ? (
              "reading the pace…"
            ) : perHour ? (
              <>
                <span className="font-mono text-[15px] text-ink">{Math.round(perHour).toLocaleString()}</span> xp an hour
                {range === "1h" ? " over the last hour" : ` · +${Math.round(pace.xp).toLocaleString()} in the last ${over}`}
              </>
            ) : (
              `nothing earned in the last ${over}`
            )}
          </div>
        </div>
      </div>

      <Climb thresholds={thresholds} level={skill.level} through={through} inPct={inPct} xp={skill.xp} perHour={perHour} />

      {/* The level it is in, out of the table: where it started, how far through, what is left. */}
      <div className="mt-4 rounded border border-forest/50 bg-forest/8 px-3 py-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[11px] uppercase tracking-wider text-forest-deep">now</span>
            <span className="font-cond text-[24px] font-semibold leading-none">Level {skill.level}</span>
            {atTop ? null : <span className="font-mono text-[13px] text-ink-soft">→ {next}</span>}
          </div>
          <div className="flex items-baseline gap-2 tabular-nums">
            <span className="font-cond text-[24px] font-bold leading-none text-forest">{atTop ? "Top" : `${inPct}%`}</span>
            <span className="text-[13px] text-ink-soft">
              {atTop ? (
                "nothing higher to reach"
              ) : (
                <>
                  {toNext.toLocaleString()} to go
                  {perHour ? (
                    <>
                      {" "}
                      · <span className="text-ink">{eta(toNext / perHour)}</span> at this pace
                    </>
                  ) : null}
                </>
              )}
            </span>
          </div>
        </div>
        <div
          className="mt-2 h-3 overflow-hidden rounded-full bg-ink/10"
          role="progressbar"
          aria-label={atTop ? `Level ${skill.level}, the top` : `Through level ${skill.level} to ${next}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={inPct}
        >
          <div className="h-full rounded-full bg-forest" style={{ width: `${through * 100}%` }} />
        </div>
        {atTop ? null : (
          <div className="mt-1 flex justify-between gap-2 font-mono text-[12px] tabular-nums text-ink-soft">
            <span>
              lv {skill.level} · {startOf(skill.level).toLocaleString()}
            </span>
            <span>
              lv {next} · {startOf(next).toLocaleString()}
            </span>
          </div>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft">
          {whole ? `Every level, 1 to ${top}` : levels.length ? `The next ${levels.length === 1 ? "level" : `${levels.length} levels`}` : "Nothing ahead"}
        </span>
        <button
          type="button"
          onClick={() => setWhole((w) => !w)}
          aria-pressed={whole}
          className={`h-7 rounded-full border px-2.5 sign text-[12px] transition-colors ${
            whole ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/70 text-ink-soft hover:border-forest hover:text-ink"
          }`}
        >
          {whole ? `Next ${AHEAD} only` : `All ${top} levels`}
        </button>
      </div>

      {levels.length ? (
        <div ref={scroller} className={`mt-1.5 overflow-auto ${whole ? "max-h-[26rem]" : ""}`}>
          <table className="w-full border-collapse text-[13px] tabular-nums">
            <thead className="sticky top-0 z-[1] bg-panel">
              <tr className="border-b border-rule/70 text-left font-mono text-[11px] uppercase tracking-[0.1em] text-ink-soft">
                <th scope="col" className="py-1 pr-2 font-normal">Level</th>
                <th scope="col" className="py-1 pr-2 text-right font-normal">Starts at</th>
                <th scope="col" className="py-1 pr-2 text-right font-normal">From here</th>
                <th scope="col" className="py-1 text-right font-normal">At this pace</th>
              </tr>
            </thead>
            <tbody>
              {levels.map((L) => {
                const starts = startOf(L);
                // Only the whole table has the current level in it: a marker to scroll to, between the reached and the ahead.
                const now = L === skill.level;
                const passed = L < skill.level;
                const left = Math.max(0, starts - skill.xp);
                return (
                  <tr
                    key={L}
                    ref={now ? here : undefined}
                    aria-current={now ? "step" : undefined}
                    className={`border-b border-rule/30 ${now ? "bg-forest/10" : ""} ${passed ? "text-ink-soft/60" : ""} ${L % 10 === 0 ? "border-b-rule/70" : ""}`}
                  >
                    <th scope="row" className="py-1 pr-2 text-left font-mono font-normal">
                      {L}
                      {now ? <span className="ml-1.5 text-[11px] uppercase tracking-wider text-forest-deep">now</span> : null}
                    </th>
                    <td className="py-1 pr-2 text-right font-mono">{starts.toLocaleString()}</td>
                    <td className="py-1 pr-2 text-right font-mono">{passed ? "reached" : now ? `${inPct}% in` : left.toLocaleString()}</td>
                    <td className="py-1 text-right font-mono">{passed || now ? "" : perHour ? eta(left / perHour) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      <p className="mt-2 text-[12px] leading-relaxed text-ink-soft">
        Starting points are the game&apos;s own table. The times are a guess:{" "}
        {source === "1h"
          ? `what this skill earned in the last ${over}, from the app's xp log, kept up without a break.`
          : "this skill's experience over the last 24 hours spread across every hour of it, idle ones included, from the app's hourly log. What came in after a stretch nobody was watching counts evenly over that stretch, however long."}
      </p>
    </div>
  );
}

/**
 * The whole climb, level 1 to the top: a bar a level, growing with what it costs to get through, lit as far as the
 * agent has come. The levels are evenly spaced, so the marker says how many are behind it, and the steep part ahead
 * shows for what it is. The bars grow with the square root of the cost: in proportion, the first half of the levels
 * is one flat line a pixel tall and what is behind the agent hardly shows (the share in xp is written above instead).
 */
function Climb({
  thresholds,
  level,
  through,
  inPct,
  xp,
  perHour,
}: {
  thresholds: number[];
  level: number;
  through: number;
  inPct: number;
  xp: number;
  perHour: number | null;
}) {
  const top = thresholds.length;
  const steps = top - 1;
  const startOf = (L: number) => thresholds[L - 1] ?? NaN;
  // The climb out of each level, 1 to the one below the top.
  const cost = Array.from({ length: steps }, (_, i) => Math.max(0, startOf(i + 2) - startOf(i + 1)) || 0);
  const most = Math.sqrt(Math.max(1, ...cost));
  // Levels behind the agent, its part of this one included.
  const done = level >= top ? steps : Math.min(steps, Math.max(0, level - 1 + through));
  const at = done / steps;
  const end = startOf(top);
  const toTop = Math.max(0, end - xp);
  const ticks = [1, ...Array.from({ length: Math.floor(top / 10) }, (_, i) => (i + 1) * 10).filter((L) => L < top - 3), top];
  // A label at either end stays inside the box.
  const anchor = (f: number, room: number) => (f < room ? "translate-x-0" : f > 1 - room ? "-translate-x-full" : "-translate-x-1/2");

  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <span className="font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft">The climb · level 1 to {top}</span>
        <span className="text-[13px] tabular-nums text-ink-soft">
          {toTop > 0 ? (
            <>
              <span className="text-ink">{pct(xp, end)}</span> of the xp to {top} · {toTop.toLocaleString()} to go
              {perHour ? (
                <>
                  {" "}
                  · <span className="text-ink">{eta(toTop / perHour)}</span> at this pace
                </>
              ) : null}
            </>
          ) : (
            `level ${top} reached: the climb is done`
          )}
        </span>
      </div>
      <div className="relative mt-7">
        <svg
          viewBox={`0 0 ${steps} 100`}
          preserveAspectRatio="none"
          className="block h-16 w-full"
          role="img"
          aria-label={`Level ${level} of ${top}: ${pct(xp, end)} of the experience to level ${top}`}
        >
          {cost.map((c, i) => {
            const h = Math.max(3, (Math.sqrt(c) / most) * 100);
            const lit = Math.min(1, Math.max(0, done - i));
            const inIt = lit > 0 && lit < 1;
            return (
              <g key={i}>
                <rect x={i + 0.12} y={100 - h} width={0.76} height={h} className={inIt ? "fill-forest/30" : "fill-ink/15"} />
                {lit > 0 ? <rect x={i + 0.12} y={100 - h} width={0.76 * lit} height={h} className="fill-forest" /> : null}
              </g>
            );
          })}
        </svg>
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-ink/10">
          <div className="h-full rounded-full bg-forest" style={{ width: `${at * 100}%` }} />
        </div>
        {/* Where the agent is: a line down through the bars to the track, its level above. */}
        <div className="pointer-events-none absolute inset-y-0 w-px bg-forest-deep" style={{ left: `${at * 100}%` }} />
        <span
          className={`pointer-events-none absolute -top-6 whitespace-nowrap rounded-sm bg-forest-deep px-1.5 py-px font-mono text-[11px] leading-[1.4] text-panel ${anchor(at, 0.07)}`}
          style={{ left: `${at * 100}%` }}
        >
          {level >= top ? `lv ${level}` : `lv ${level} · ${inPct}%`}
        </span>
      </div>
      <div className="relative mt-1 h-4 font-mono text-[11px] tabular-nums">
        {ticks.map((L) => (
          <span
            key={L}
            className={`absolute top-0 ${anchor((L - 1) / steps, 0.02)} ${L <= level ? "text-forest-deep" : "text-ink-soft"}`}
            style={{ left: `${((L - 1) / steps) * 100}%` }}
          >
            {L}
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * What `skillId` earned between `fromMs` and `toMs`. A gain read after a gap landed somewhere in it, so it is spread
 * over the gap and only its share inside the window counts — as the hourly sums spread one (xplog.ts).
 */
function earned(gains: Gain[], skillId: string, fromMs: number, toMs: number): number {
  let xp = 0;
  for (const g of gains) {
    if (g.skill !== skillId) continue;
    const start = typeof g.sinceMs === "number" && g.sinceMs < g.atMs ? g.sinceMs : g.atMs;
    if (start === g.atMs) {
      if (g.atMs > fromMs && g.atMs <= toMs) xp += g.xp;
      continue;
    }
    const overlap = Math.min(toMs, g.atMs) - Math.max(fromMs, start);
    if (overlap > 0) xp += (g.xp * overlap) / (g.atMs - start);
  }
  return xp;
}

const pct = (part: number, whole: number) => {
  if (!(whole > 0)) return "—";
  const p = (part / whole) * 100;
  return p >= 100 ? "100%" : p >= 10 ? `${Math.floor(p)}%` : `${Math.floor(p * 10) / 10}%`;
};

/** About how long `hours` is, in the largest unit that keeps it a small number. */
function eta(hours: number): string {
  if (!Number.isFinite(hours) || hours < 0) return "—";
  const minutes = hours * 60;
  if (minutes < 1) return "any moment";
  if (minutes < 60) return `~${Math.round(minutes)} min`;
  if (hours < 10) return `~${Math.round(hours * 10) / 10} h`;
  if (hours < 48) return `~${Math.round(hours)} h`;
  const days = hours / 24;
  if (days < 365) return `~${Math.round(days)} d`;
  const years = days / 365;
  return `~${years < 10 ? Math.round(years * 10) / 10 : Math.round(years)} yr`;
}
