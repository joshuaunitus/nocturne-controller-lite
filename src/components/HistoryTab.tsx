"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Sample, WatchEvent } from "@/lib/mcity/history";
import { readJson } from "@/lib/http";
import { shareOut, type Gain } from "@/lib/xp-buckets";
import { Empty, Panel } from "./primitives";

/**
 * An agent's charts, from what this server has kept on disk: its crystal and
 * the experience it gained and in what, reaching back past a restart. Points
 * exist wherever the switches or an open page were reading the agent; a stretch
 * nobody read is a gap, not a guess. Each event itself is on the Timeline.
 */

type Range = "1h" | "24h" | "7d" | "14d";
interface HistoryData {
  range: Range;
  sinceMs: number;
  now: number;
  samples: Sample[];
  hourly: { hourMs: number; bySkill: Record<string, number> }[];
  watch: WatchEvent[];
  /** The last hour only: every gain the xp log holds, and each crystal total the bag log saw. */
  gains?: Gain[];
  crystal?: { atMs: number; crystal: number }[];
}

const HOUR = 3_600_000;
const RANGES: { id: Range; label: string; bucketMs: number; bucketWord: string }[] = [
  { id: "1h", label: "1 hour", bucketMs: 5 * 60_000, bucketWord: "5 minutes" },
  { id: "24h", label: "24 hours", bucketMs: HOUR, bucketWord: "hour" },
  { id: "7d", label: "7 days", bucketMs: 6 * HOUR, bucketWord: "6 hours" },
  { id: "14d", label: "14 days", bucketMs: 24 * HOUR, bucketWord: "day" },
];
const REFRESH_MS = 60_000;
/** Samples further apart than this have a stretch nobody read between them. */
const GAP_MS = 35 * 60_000;

const skillName = (id: string) => id.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
const whole = (n: number) => Math.round(n).toLocaleString();
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const day = (ms: number) => new Date(ms).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
const when = (ms: number, range: Range) => (range === "24h" || range === "1h" ? clock(ms) : `${day(ms)}, ${clock(ms)}`);

/**
 * An axis label as precise as its step needs and no more: thousands as K when
 * the steps are thousands, but every digit when they are finer — five ticks
 * a few hundred apart, all reading "20K", say nothing.
 */
function tickLabel(t: number, step: number): string {
  if (Math.abs(t) >= 1e6 && step >= 1e5) return `${(t / 1e6).toFixed(step >= 1e6 ? 0 : 1)}M`;
  if (Math.abs(t) >= 1e4 && step >= 1e3) return `${Math.round(t / 1e3).toLocaleString()}K`;
  return whole(t);
}

/**
 * Clean axis steps — 1, 2 or 5 times a power of ten — covering lo to hi. The
 * first tick is at or below lo and the last at or above hi: the charts take
 * their frame from the ticks, and a last tick short of the highest value drew
 * the line out over the top of it.
 */
function niceTicks(lo: number, hi: number, count = 4): number[] {
  if (hi <= lo) hi = lo + 1;
  const raw = (hi - lo) / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? raw;
  const first = Math.floor(lo / step) * step;
  const last = Math.ceil(hi / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let t = first; t <= last + step * 0.001; t += step) ticks.push(Math.round(t * 1e6) / 1e6);
  return ticks;
}

/** The start of the bucket a moment falls in, by the clock on this computer. */
function bucketStart(ms: number, bucketMs: number): number {
  if (bucketMs < HOUR) return Math.floor(ms / bucketMs) * bucketMs;
  const hours = bucketMs / HOUR;
  const d = new Date(ms);
  d.setMinutes(0, 0, 0);
  if (hours === 24) d.setHours(0);
  else if (hours > 1) d.setHours(Math.floor(d.getHours() / hours) * hours);
  return d.getTime();
}

/** A container's width, kept current. */
function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

export function HistoryTab({ agentId }: { agentId: string }) {
  const [range, setRange] = useState<Range>("24h");
  const [data, setData] = useState<HistoryData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/history/${encodeURIComponent(agentId)}?range=${range}`, { cache: "no-store" });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      setData(body as HistoryData);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read the history");
    } finally {
      setLoading(false);
    }
  }, [agentId, range]);
  useEffect(() => {
    void load();
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  const spec = RANGES.find((r) => r.id === range)!;

  // Experience per bucket, by skill, over the whole range — empty buckets
  // included, so a quiet stretch shows as one.
  const buckets = useMemo(() => {
    if (!data) return [];
    let out = new Map<number, Record<string, number>>();
    for (let b = bucketStart(data.sinceMs, spec.bucketMs); b <= data.now; b = bucketStart(b + spec.bucketMs + Math.min(HOUR, spec.bucketMs) / 2, spec.bucketMs)) {
      out.set(b, {});
    }
    // The last hour from each gain; longer ranges from the hourly sums.
    if (data.gains) {
      out = shareOut(data.gains, [...out.keys()], spec.bucketMs, data.sinceMs);
    } else {
      for (const h of data.hourly) {
        const into = out.get(bucketStart(h.hourMs, spec.bucketMs));
        if (!into) continue;
        for (const [skill, xp] of Object.entries(h.bySkill)) into[skill] = (into[skill] ?? 0) + xp;
      }
    }
    return [...out.entries()].map(([startMs, bySkill]) => ({
      startMs,
      bySkill,
      total: Object.values(bySkill).reduce((n, v) => n + v, 0),
    }));
  }, [data, spec.bucketMs]);

  const bySkill = useMemo(() => {
    const totals = new Map<string, number>();
    for (const b of buckets) for (const [s, v] of Object.entries(b.bySkill)) totals.set(s, (totals.get(s) ?? 0) + v);
    return [...totals.entries()].filter(([, v]) => v >= 1).sort((a, b) => b[1] - a[1]);
  }, [buckets]);

  const gained = bySkill.reduce((n, [, v]) => n + v, 0);
  const series = useMemo(() => seriesFor(bySkill), [bySkill]);
  const colorOf = (skill: string) => series.find((x) => x.key === skill)?.color ?? series.find((x) => x.key === OTHER)?.color ?? "transparent";
  // Every ten minutes it was read; in the last hour, every change the bag log saw as well.
  const crystalPoints = useMemo(() => {
    const pts = (data?.samples ?? []).filter((s) => typeof s.crystal === "number").map((s) => ({ atMs: s.atMs, crystal: s.crystal as number }));
    for (const c of data?.crystal ?? []) pts.push(c);
    return pts.sort((a, b) => a.atMs - b.atMs);
  }, [data]);
  const crystalNow = crystalPoints.at(-1)?.crystal ?? null;
  const crystalStart = crystalPoints[0]?.crystal ?? null;
  // Some of the last hour came in after a stretch nobody was reading it, and is spread over that (xp-buckets.ts).
  const spread = (data?.gains ?? []).some((g) => g.atMs - (g.sinceMs ?? g.atMs) > spec.bucketMs);
  const hoursSpan = data ? (data.now - data.sinceMs) / HOUR : 1;
  const raised = (data?.watch ?? []).filter((e) => e.kind === "raised").length;

  return (
    <div className="space-y-4">
      {/* One row of controls, above everything it scopes. */}
      <div className="flex flex-wrap items-center gap-2">
        <span role="group" aria-label="Range" className="flex rounded border border-rule/60">
          {RANGES.map((r) => (
            <button
              key={r.id}
              onClick={() => setRange(r.id)}
              aria-pressed={range === r.id}
              className={`h-8 px-3 font-mono text-[12px] uppercase tracking-wider first:rounded-l last:rounded-r ${
                range === r.id ? "bg-forest/15 text-forest-deep" : "text-ink-soft hover:text-ink"
              }`}
            >
              {r.label}
            </button>
          ))}
        </span>
        <span className="text-[13px] text-ink-soft">
          {error ? <span className="text-danger">{error}</span> : data ? `Read ${clock(data.now)} · kept on this machine` : "Reading…"}
        </span>
      </div>

      <div className={`space-y-4 transition-opacity ${loading && data ? "opacity-60" : ""}`}>
        {/* The headline numbers. */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Tile
            label="Crystal now"
            value={crystalNow === null ? "—" : whole(crystalNow)}
            delta={
              crystalNow !== null && crystalStart !== null && crystalPoints.length > 1
                ? { n: crystalNow - crystalStart, of: `since ${when(crystalPoints[0].atMs, range)}` }
                : null
            }
          />
          <Tile label="Experience gained" value={gained ? whole(gained) : "—"} note={`over ${spec.label}`} />
          <Tile label="Per hour" value={gained ? whole(gained / hoursSpan) : "—"} note="averaged over the range" />
          <Tile
            label="Watchdog"
            value={String(raised)}
            note={raised === 1 ? "thing noticed" : "things noticed"}
            tone={raised ? "warn" : undefined}
          />
        </div>

        <Panel title="Crystal" subtitle={range === "1h" ? "Every change seen over the last hour" : `Every ten minutes it was read, over ${spec.label}`}>
          {crystalPoints.length > 1 ? (
            <>
              <LineChart points={crystalPoints.map((p) => ({ t: p.atMs, v: p.crystal }))} from={data!.sinceMs} to={data!.now} range={range} unit="crystal" />
              <details className="mt-2">
                <summary className="cursor-pointer font-mono text-[12px] uppercase tracking-wider text-ink-soft">The numbers</summary>
                <HourlyTable points={crystalPoints.map((p) => ({ t: p.atMs, v: p.crystal }))} range={range} />
              </details>
            </>
          ) : (
            <Empty>Not enough readings yet — points come in as the switches or an open page read this agent.</Empty>
          )}
        </Panel>

        <Panel title="Experience gained" subtitle={`Per ${spec.bucketWord}, by skill — hover a column for each skill's share${spread ? ". Earned while nothing was reading it: spread over that time" : ""}`}>
          {gained ? (
            <>
              {series.length > 1 ? <SkillLegend series={series} /> : null}
              <StackedColumnChart buckets={buckets} bucketMs={spec.bucketMs} series={series} />
              <table className="mt-3 w-full text-[14px]">
                <thead>
                  <tr className="text-left font-mono text-[12px] uppercase tracking-wider text-ink-soft">
                    <th className="py-1 font-normal">Skill</th>
                    <th className="py-1 text-right font-normal">Gained</th>
                    <th className="py-1 text-right font-normal">Share</th>
                    <th className="py-1 text-right font-normal">Per hour</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {bySkill.map(([skill, v]) => (
                    <tr key={skill} className="border-t border-rule/30">
                      <td className="py-1">
                        <span className="flex items-center gap-1.5">
                          <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: colorOf(skill) }} />
                          {skillName(skill)}
                        </span>
                      </td>
                      <td className="py-1 text-right">{whole(v)}</td>
                      <td className="py-1 text-right text-ink-soft">{Math.round((v / gained) * 100)}%</td>
                      <td className="py-1 text-right text-ink-soft">{whole(v / hoursSpan)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <Empty>No experience recorded in this range.</Empty>
          )}
        </Panel>

      </div>
    </div>
  );
}

function Tile({
  label,
  value,
  note,
  delta,
  tone,
}: {
  label: string;
  value: string;
  note?: string;
  delta?: { n: number; of: string } | null;
  tone?: "warn";
}) {
  return (
    <div className="rounded border border-rule/70 bg-panel/60 px-3 py-2.5">
      <p className="font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft">{label}</p>
      <p className={`mt-1 text-[24px] leading-tight ${tone === "warn" && value !== "0" ? "text-amber" : ""}`}>{value}</p>
      <p className="mt-0.5 text-[13px] text-ink-soft">
        {delta ? (
          <>
            <span className={delta.n > 0 ? "text-forest-deep" : delta.n < 0 ? "text-danger" : ""}>
              {delta.n > 0 ? "+" : ""}
              {whole(delta.n)}
            </span>{" "}
            {delta.of}
          </>
        ) : (
          note
        )}
      </p>
    </div>
  );
}

const PAD = { left: 52, right: 64, top: 12, bottom: 26 };
const HEIGHT = 200;

/** Axis labels along the bottom: hours for a day, days for longer. */
function timeTicks(from: number, to: number, range: Range): { t: number; label: string }[] {
  const out: { t: number; label: string }[] = [];
  const stepMs = range === "1h" ? 15 * 60_000 : (range === "24h" ? 6 : range === "7d" ? 24 : 48) * HOUR;
  for (let t = bucketStart(from, Math.min(stepMs, 24 * HOUR)); t <= to; t += stepMs) {
    if (t < from) continue;
    out.push({
      t,
      label:
        range === "1h"
          ? clock(t)
          : range === "24h"
          ? new Date(t).toLocaleTimeString([], { hour: "numeric" })
          : new Date(t).toLocaleDateString([], { weekday: "short", day: "numeric" }),
    });
  }
  return out;
}

/** One series over time: a 2px line over a faint wash, a crosshair and readout on hover. */
function LineChart({
  points,
  from,
  to,
  range,
  unit,
}: {
  points: { t: number; v: number }[];
  from: number;
  to: number;
  range: Range;
  unit: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const w = Math.max(240, width);
  const plotW = w - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const vs = points.map((p) => p.v);
  const vMin = Math.min(...vs);
  const vMax = Math.max(...vs);
  // A run that never moved is drawn mid-height, with room either side.
  const flat = vMax === vMin ? Math.max(1, Math.abs(vMax) * 0.05) : 0;
  const ticks = niceTicks(vMin - flat, vMax + flat);
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const step = ticks.length > 1 ? ticks[1] - ticks[0] : 1;
  const x = (t: number) => PAD.left + ((t - from) / Math.max(1, to - from)) * plotW;
  const y = (v: number) => PAD.top + plotH - ((v - lo) / Math.max(1e-9, hi - lo)) * plotH;

  // A stretch nobody read breaks the line rather than drawing across it.
  let line = "";
  let area = "";
  let runStart = 0;
  points.forEach((p, i) => {
    const gap = i > 0 && p.t - points[i - 1].t > GAP_MS;
    if (i === 0 || gap) {
      if (gap) area += `L${x(points[i - 1].t)},${y(lo)}L${x(points[runStart].t)},${y(lo)}Z`;
      line += `M${x(p.t)},${y(p.v)}`;
      area += `M${x(p.t)},${y(p.v)}`;
      runStart = i;
    } else {
      line += `L${x(p.t)},${y(p.v)}`;
      area += `L${x(p.t)},${y(p.v)}`;
    }
  });
  area += `L${x(points[points.length - 1].t)},${y(lo)}L${x(points[runStart].t)},${y(lo)}Z`;

  const last = points[points.length - 1];
  const at = hover !== null ? points[hover] : null;
  const nearest = (clientX: number, rect: DOMRect) => {
    const t = from + ((clientX - rect.left - PAD.left) / plotW) * (to - from);
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(points[i].t - t) < Math.abs(points[best].t - t)) best = i;
    return best;
  };

  return (
    <div ref={ref} className="relative">
      <svg
        width={w}
        height={HEIGHT}
        role="img"
        aria-label={`${unit} over time, now ${whole(last.v)}`}
        tabIndex={0}
        className="block touch-none outline-none focus-visible:ring-1 focus-visible:ring-forest"
        onPointerMove={(e) => setHover(nearest(e.clientX, e.currentTarget.getBoundingClientRect()))}
        onPointerLeave={() => setHover(null)}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") setHover((h) => Math.max(0, (h ?? points.length) - 1));
          if (e.key === "ArrowRight") setHover((h) => Math.min(points.length - 1, (h ?? -1) + 1));
        }}
        onBlur={() => setHover(null)}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={w - PAD.right} y1={y(t)} y2={y(t)} stroke="var(--color-rule)" strokeOpacity={0.5} strokeWidth={1} />
            <text x={PAD.left - 8} y={y(t) + 3.5} textAnchor="end" className="fill-ink-soft font-mono text-[12px]">
              {tickLabel(t, step)}
            </text>
          </g>
        ))}
        {timeTicks(from, to, range).map((tk) => (
          <text key={tk.t} x={x(tk.t)} y={HEIGHT - 8} textAnchor="middle" className="fill-ink-soft font-mono text-[12px]">
            {tk.label}
          </text>
        ))}
        <path d={area} fill="var(--color-series)" fillOpacity={0.1} />
        <path d={line} fill="none" stroke="var(--color-series)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {/* The latest value, labelled at the end of the line. */}
        <circle cx={x(last.t)} cy={y(last.v)} r={4} fill="var(--color-series)" stroke="var(--color-panel)" strokeWidth={2} />
        <text x={x(last.t) + 8} y={y(last.v) + 3.5} className="fill-ink text-[13px]">
          {whole(last.v)}
        </text>
        {at ? (
          <g pointerEvents="none">
            <line x1={x(at.t)} x2={x(at.t)} y1={PAD.top} y2={PAD.top + plotH} stroke="var(--color-ink-soft)" strokeWidth={1} />
            <circle cx={x(at.t)} cy={y(at.v)} r={4} fill="var(--color-series)" stroke="var(--color-panel)" strokeWidth={2} />
          </g>
        ) : null}
      </svg>
      {at ? (
        <div
          className="pointer-events-none absolute top-1 rounded border border-rule/70 bg-panel px-2 py-1 text-[13px] shadow"
          style={{ left: Math.min(w - 150, Math.max(0, x(at.t) + 10)) }}
        >
          <p className="font-medium">
            {whole(at.v)} {unit}
          </p>
          <p className="text-ink-soft">{when(at.t, range)}</p>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The skills a chart draws, each its own colour. Every skill has a colour of its
 * own — the palette's eight slots, given so that skills trained together differ:
 * the four of a fight, the crafts, a gathering skill beside them — and keeps it
 * whatever the range (2026-12-01: cooking was yellow over a day and blue over an
 * hour when colours went by rank). Two on show wanting one slot: the later
 * skill, in SKILL_ORDER, takes the next free one. Seven at most are named and
 * the rest drawn as Other; the legend and the stack run in slot order, the
 * order the palette was checked for colour-blind separation in.
 */
const SKILL_ORDER = [
  "woodcutting", "mining", "hacking", "fishing", "farming", "scavenging", "energy", "agility", "infiltration",
  "crafting", "smithing", "engineering", "chemistry", "cooking", "bounty_hunting", "combat", "defence", "vitality", "ranged",
];
const HOME_SLOT: Record<string, number> = {
  woodcutting: 1, smithing: 1,
  bounty_hunting: 2, mining: 2,
  chemistry: 3, fishing: 3,
  crafting: 4, scavenging: 4, energy: 4,
  vitality: 5, agility: 5,
  cooking: 6, farming: 6, engineering: 6,
  defence: 7, hacking: 7, infiltration: 7,
  combat: 8, ranged: 8,
};
const OTHER = "other";
export interface SkillSeries {
  key: string;
  name: string;
  color: string;
}
function seriesFor(totals: [string, number][]): SkillSeries[] {
  const present = totals.filter(([, v]) => v >= 1);
  const named = present.length <= 8 ? present : [...present].sort((x, y) => y[1] - x[1]).slice(0, 7);
  const rank = (k: string) => (SKILL_ORDER.includes(k) ? SKILL_ORDER.indexOf(k) : SKILL_ORDER.length);
  const taken = new Set<number>();
  const slotted = named
    .map(([k]) => k)
    .sort((x, y) => rank(x) - rank(y) || x.localeCompare(y))
    .map((k) => {
      let slot = HOME_SLOT[k] ?? 1;
      for (let i = 0; i < 8 && taken.has(slot); i++) slot = (slot % 8) + 1;
      taken.add(slot);
      return { key: k, slot };
    })
    .sort((x, y) => x.slot - y.slot);
  const out: SkillSeries[] = slotted.map(({ key, slot }) => ({ key, name: skillName(key), color: `var(--color-skill-${slot})` }));
  if (present.length > named.length) out.push({ key: OTHER, name: "Other", color: "var(--color-ink-soft)" });
  return out;
}
/** A bucket's experience by series: skills not named go to Other. */
const bySeries = (bySkill: Record<string, number>, series: SkillSeries[]) => {
  const keys = new Set(series.map((x) => x.key));
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(bySkill)) {
    const key = keys.has(k) ? k : OTHER;
    out[key] = (out[key] ?? 0) + v;
  }
  return out;
};

/** The skills in a row above the chart: a swatch and a name each. */
function SkillLegend({ series }: { series: SkillSeries[] }) {
  return (
    <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-ink-soft" aria-label="Skills">
      {series.map((x) => (
        <li key={x.key} className="flex items-center gap-1.5">
          <span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm" style={{ background: x.color }} />
          {x.name}
        </li>
      ))}
    </ul>
  );
}

/**
 * Experience per bucket, a column each, stacked by skill: thin columns, a 2px
 * gap of the panel between the skills in one, the top rounded; the whole slot
 * answers the pointer, and the readout lists every skill in it.
 */
function StackedColumnChart({
  buckets,
  bucketMs,
  series,
}: {
  buckets: { startMs: number; total: number; bySkill: Record<string, number> }[];
  bucketMs: number;
  series: SkillSeries[];
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const w = Math.max(240, width);
  const plotW = w - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const ticks = niceTicks(0, Math.max(1, ...buckets.map((b) => b.total)));
  const hi = ticks[ticks.length - 1];
  const step = ticks.length > 1 ? ticks[1] - ticks[0] : 1;
  const slot = plotW / Math.max(1, buckets.length);
  const barW = Math.max(2, Math.min(24, slot - 2));
  const y = (v: number) => PAD.top + plotH - (v / hi) * plotH;
  const base = PAD.top + plotH;
  const GAP = 2;
  const at = hover !== null ? buckets[hover] : null;
  const label = (ms: number) =>
    bucketMs >= 24 * HOUR
      ? day(ms)
      : bucketMs > HOUR
        ? `${day(ms)}, ${clock(ms)}–${clock(ms + bucketMs)}`
        : `${clock(ms)}–${clock(ms + bucketMs)}`;
  const labelEvery = Math.max(1, Math.ceil(buckets.length / Math.max(1, Math.floor(plotW / 60))));
  /** Which columns carry a time along the axis. */
  const labelled = (startMs: number, i: number) =>
    bucketMs === 6 * HOUR ? new Date(startMs).getHours() === 0 : bucketMs < HOUR ? new Date(startMs).getMinutes() % 15 === 0 : i % labelEvery === 0;
  const axisLabel = (startMs: number) =>
    bucketMs >= 24 * HOUR
      ? new Date(startMs).toLocaleDateString([], { day: "numeric", month: "short" })
      : bucketMs > HOUR
        ? new Date(startMs).toLocaleDateString([], { weekday: "short" })
        : bucketMs < HOUR
          ? clock(startMs)
          : new Date(startMs).toLocaleTimeString([], { hour: "numeric" });

  return (
    <div ref={ref} className="relative">
      <svg width={w} height={HEIGHT} role="img" aria-label="Experience gained per period, by skill" className="block">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={w - PAD.right} y1={y(t)} y2={y(t)} stroke="var(--color-rule)" strokeOpacity={0.5} strokeWidth={1} />
            <text x={PAD.left - 8} y={y(t) + 3.5} textAnchor="end" className="fill-ink-soft font-mono text-[12px]">
              {tickLabel(t, step)}
            </text>
          </g>
        ))}
        {buckets.map((b, i) => {
          const cx = PAD.left + slot * i + slot / 2;
          const x0 = cx - barW / 2;
          const x1 = cx + barW / 2;
          const parts = bySeries(b.bySkill, series);
          // Bottom up, in the legend's order; a segment under the gap's height is drawn at its height, no gap.
          const segs: { key: string; color: string; top: number; bottom: number }[] = [];
          let acc = 0;
          for (const x of series) {
            const v = parts[x.key] ?? 0;
            if (v <= 0) continue;
            const bottom = y(acc);
            acc += v;
            segs.push({ key: x.key, color: x.color, top: y(acc), bottom });
          }
          return (
            <g key={b.startMs} opacity={hover === null || hover === i ? 1 : 0.55}>
              {segs.map((g, j) => {
                const last = j === segs.length - 1;
                const top = g.top;
                const bottom = j === 0 ? g.bottom : g.bottom - (g.bottom - g.top > GAP + 1 ? GAP : 0);
                const h = bottom - top;
                if (h <= 0) return null;
                if (!last) return <rect key={g.key} x={x0} y={top} width={barW} height={h} fill={g.color} />;
                const r = Math.min(4, barW / 2, h);
                return (
                  <path
                    key={g.key}
                    d={`M${x0},${bottom}L${x0},${top + r}Q${x0},${top} ${x0 + r},${top}L${x1 - r},${top}Q${x1},${top} ${x1},${top + r}L${x1},${bottom}Z`}
                    fill={g.color}
                  />
                );
              })}
              {labelled(b.startMs, i) ? (
                <text x={cx} y={HEIGHT - 8} textAnchor="middle" className="fill-ink-soft font-mono text-[12px]">
                  {axisLabel(b.startMs)}
                </text>
              ) : null}
              {/* The whole slot answers the pointer, not just the painted column. */}
              <rect
                x={PAD.left + slot * i}
                y={PAD.top}
                width={slot}
                height={plotH}
                fill="transparent"
                tabIndex={0}
                aria-label={`${label(b.startMs)}: ${whole(b.total)} experience`}
                onPointerEnter={() => setHover(i)}
                onPointerLeave={() => setHover(null)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                className="outline-none"
              />
            </g>
          );
        })}
        <line x1={PAD.left} x2={w - PAD.right} y1={base} y2={base} stroke="var(--color-rule)" strokeWidth={1} />
      </svg>
      {at ? (
        <div
          className="pointer-events-none absolute top-1 min-w-[170px] rounded border border-rule/70 bg-panel px-2 py-1 text-[13px] shadow"
          style={{ left: Math.min(w - 200, Math.max(0, PAD.left + slot * (hover ?? 0) + slot + 6)) }}
        >
          <p className="font-medium">{whole(at.total)} experience</p>
          <p className="text-ink-soft">{label(at.startMs)}</p>
          {(() => {
            const parts = bySeries(at.bySkill, series);
            // Top of the column first, as it is stacked.
            return [...series]
              .reverse()
              .filter((x) => (parts[x.key] ?? 0) >= 1)
              .map((x) => (
                <p key={x.key} className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-1.5 text-ink-soft">
                    <span aria-hidden="true" className="h-2 w-2 rounded-sm" style={{ background: x.color }} />
                    {x.name}
                  </span>
                  <span className="tabular-nums">{whole(parts[x.key] ?? 0)}</span>
                </p>
              ));
          })()}
        </div>
      ) : null}
    </div>
  );
}

/** The chart's readings as a table: the last one in each hour. */
function HourlyTable({ points, range }: { points: { t: number; v: number }[]; range: Range }) {
  const rows = new Map<number, { t: number; v: number }>();
  for (const p of points) rows.set(bucketStart(p.t, 1), p);
  const list = [...rows.values()].reverse();
  return (
    <div className="mt-1 max-h-60 overflow-y-auto">
      <table className="w-full text-[14px]">
        <tbody className="tabular-nums">
          {list.map((p) => (
            <tr key={p.t} className="border-t border-rule/30">
              <td className="py-0.5 text-ink-soft">{when(p.t, range)}</td>
              <td className="py-0.5 text-right">{whole(p.v)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
