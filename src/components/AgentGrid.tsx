"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { SkillStatus } from "@/lib/mcity/skill-version";
import type { WatchFlag } from "@/lib/mcity/watchdog";
import { readJson } from "@/lib/http";
import type { AgentLook } from "@/lib/mcity/look-rules";
import type { AgentCard } from "@/lib/mcity/roster-cards";
import { dotFor, GLYPH_KEY, healthPct, type StatusAgent } from "./agentStatus";
import { AgentPortrait } from "./AgentPortrait";
import { LineBadge } from "./primitives";
import { unitColor } from "@/lib/mcity/unit-colors";

/**
 * Our agents, a small card each and all together: its face, what it is doing
 * and where, its health, the skill in hand, its crystal and the switches it
 * has on — hunger and load only when they need a look — kept current from
 * what this server already holds, so it costs the city nothing. A card opens
 * that agent. The faces are the game's own figures, from how each agent looks
 * in the game: read once for every card, when the page opens.
 *
 * Above them, what the watchdog has noticed, and the fleet's orders: tick
 * agents, then switch them all on or off, wake, heal or feed them, or hand
 * them back, in one press instead of a page each.
 */

const POLL_MS = 5_000;

type CardAgent = StatusAgent & { profession: string | null } & Partial<Omit<AgentCard, keyof StatusAgent | "profession">>;
type FleetOp = "resume" | "pause" | "wake" | "heal" | "eat" | "release";

const ORDERS: { op: FleetOp; label: string; title: string; twice?: boolean }[] = [
  { op: "resume", label: "Switches on", title: "Put back the switches each had on before it was last switched off (All On)" },
  { op: "pause", label: "Switches off", title: "Switch everything off, remembering what was on (All Off)" },
  { op: "wake", label: "Wake", title: "Bring any that dropped out of the world back in" },
  { op: "heal", label: "Heal", title: "A salve now — the smallest that covers the damage" },
  { op: "eat", label: "Eat now", title: "A meal now, whatever the hunger" },
  { op: "release", label: "Release", title: "Hand them back, their switches off and their craft queues dropped", twice: true },
];

const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const day = (iso: string) => new Date(iso).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });

export function AgentGrid({ agents: first }: { agents: CardAgent[] }) {
  const [agents, setAgents] = useState<CardAgent[]>(first);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<FleetOp | null>(null);
  const [armed, setArmed] = useState<FleetOp | null>(null);
  const [results, setResults] = useState<{ op: FleetOp; lines: { agentId: string; ok: boolean; text: string }[] } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [watchedAt, setWatchedAt] = useState<number | null>(null);
  const [skill, setSkill] = useState<SkillStatus | null>(null);
  const [looks, setLooks] = useState<Record<string, AgentLook | null>>({});

  const look = async () => {
    if (document.hidden) return;
    try {
      const res = await fetch("/api/roster/cards", { cache: "no-store" });
      const body = await readJson(res);
      if (!res.ok || !Array.isArray(body.agents)) return;
      const status = new Map((body.agents as AgentCard[]).map((a) => [a.id, a]));
      setWatchedAt(typeof body.watchdogAt === "number" ? body.watchdogAt : null);
      if (body.skill) setSkill(body.skill as SkillStatus);
      setAgents((cur) => cur.map((a) => ({ ...a, ...status.get(a.id), name: status.get(a.id)?.name ?? a.name })));
    } catch {
      // The next look will do.
    }
  };
  useEffect(() => {
    void look();
    const t = setInterval(() => void look(), POLL_MS);
    return () => clearInterval(t);
  }, []);

  // How every card's agent looks in the game, in one read for them all: the
  // parts each face is stacked from. One the game draws from a sheet of its
  // own comes back null, and keeps its letter.
  useEffect(() => {
    const ids = first.map((a) => a.id);
    if (!ids.length) return;
    let gone = false;
    fetch(`/api/looks?ids=${ids.map(encodeURIComponent).join(",")}`)
      .then(async (res) => {
        const body = await readJson(res);
        if (!gone && res.ok && body?.looks && typeof body.looks === "object") setLooks(body.looks as Record<string, AgentLook | null>);
      })
      .catch(() => {
        // The letters stay: the next visit to the page asks again.
      });
    return () => {
      gone = true;
    };
  }, [first]);

  // A press left armed lapses on its own.
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(null), 6000);
    return () => clearTimeout(t);
  }, [armed]);

  const awake = agents.filter((a) => a.live).length;
  const busyCount = agents.filter((a) => a.live && a.activity).length;
  const flagged = agents.filter((a) => a.flags?.length);
  const nameOf = (id: string) => {
    const a = agents.find((x) => x.id === id);
    return !a || a.name === a.id ? id.replace(/^user-agent-/, "") : a.name;
  };
  const all = picked.size === agents.length && agents.length > 0;

  const toggle = (id: string) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const order = async (op: FleetOp) => {
    const spec = ORDERS.find((o) => o.op === op)!;
    if (spec.twice && armed !== op) return setArmed(op);
    setArmed(null);
    setBusy(op);
    setError(null);
    try {
      const res = await fetch("/api/fleet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op, agentIds: [...picked] }),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      setResults({ op, lines: body.results });
    } catch (err) {
      setError(err instanceof Error ? err.message : "The order failed");
    } finally {
      setBusy(null);
      void look();
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 id="our-agents" className="sign text-[24px] tracking-[0.04em]">
          Our agents
        </h2>
        <p className="text-[14px] text-ink-soft">
          {agents.length} {agents.length === 1 ? "agent" : "agents"}
          {agents.some((a) => a.live !== undefined) ? ` · ${awake} on the map · ${busyCount} busy` : ""}
          {flagged.length ? (
            <span className="text-danger">
              {" "}
              · {flagged.length} {flagged.length === 1 ? "needs" : "need"} attention
            </span>
          ) : null}
          {watchedAt ? (
            <span title="It looks at every agent once a minute: dropped out of the world, lost control, idle with work on, failing the same thing, or stopped by the engine">
              {" "}
              · watchdog looked {time(watchedAt)}
              {flagged.length ? "" : ", all clear"}
            </span>
          ) : null}
        </p>
      </div>

      {/* The game moved its agent rules on since this controller was written
          for them: worth a read before something stops working. */}
      {skill?.newer && skill.latest ? (
        <div className="mt-5 flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-r border-l-4 border-forest bg-panel-2 px-3.5 py-2.5 text-[13.5px]">
          <span className="min-w-0 flex-1">
            <span className="font-medium">The game's agent skill has a new version</span>{" "}
            <span className="text-ink-soft">
              — {day(skill.latest.version)}; this controller was built for {day(skill.builtFor)}. Game updates have
              changed how actions work before, so it is worth reviewing.
            </span>
          </span>
          {skill.latest.updateUrl ? (
            <a
              href={skill.latest.updateUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-mono text-[10px] uppercase tracking-wider text-forest-deep underline"
            >
              Read it
            </a>
          ) : null}
          <button
            onClick={async () => {
              const res = await fetch("/api/roster", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ acknowledge: skill.latest?.version }),
              }).catch(() => null);
              const body = res?.ok ? await readJson(res) : null;
              if (body?.skill) setSkill(body.skill as SkillStatus);
            }}
            className="font-mono text-[10px] uppercase tracking-wider text-ink-soft hover:text-ink"
          >
            Seen it
          </button>
        </div>
      ) : null}

      {/* What the watchdog has noticed, worst first. */}
      {flagged.length ? (
        <ul className="mt-5 space-y-1 rounded-r border-l-4 border-danger bg-panel-2 px-3.5 py-2.5">
          {flagged.flatMap((a) =>
            (a.flags as WatchFlag[]).map((f) => (
              <li key={`${a.id}:${f.code}`} className="flex items-baseline gap-2 text-[12px]">
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 shrink-0 translate-y-[-1px] rounded-full ${f.level === "danger" ? "bg-danger" : "bg-amber"}`}
                />
                <Link href={`/agent/${encodeURIComponent(a.id)}`} className="shrink-0 font-medium hover:underline">
                  {nameOf(a.id)}
                </Link>
                <span className="min-w-0 flex-1 text-ink-soft">{f.text}</span>
                <span className="shrink-0 font-mono text-[10px] text-ink-soft">since {time(f.sinceMs)}</span>
              </li>
            )),
          )}
        </ul>
      ) : null}

      {/* The fleet's orders, for the ticked agents. */}
      <div className="mt-4 flex flex-wrap items-center gap-2 rounded-md border border-rule/70 bg-panel px-3.5 py-2.5">
        <label className="mr-auto flex cursor-pointer items-center gap-2 font-mono text-[11.5px] uppercase tracking-[0.1em] text-ink-soft">
          <input
            type="checkbox"
            checked={all}
            onChange={() => setPicked(all ? new Set() : new Set(agents.map((a) => a.id)))}
            className="h-4 w-4 accent-[var(--color-forest)]"
          />
          {picked.size ? `${picked.size} picked` : "Pick agents"}
        </label>
        {ORDERS.map((o) => (
          <button
            key={o.op}
            onClick={() => void order(o.op)}
            disabled={!picked.size || busy !== null}
            title={o.title}
            className={`min-h-9 rounded border px-3 sign text-[13px] disabled:opacity-40 ${
              armed === o.op
                ? "border-danger bg-danger font-bold text-paper"
                : o.op === "release"
                  ? "border-danger/70 text-danger hover:border-danger"
                  : "border-rule text-ink hover:border-forest"
            }`}
          >
            {busy === o.op ? "…" : armed === o.op ? `Confirm — release ${picked.size}` : o.label}
          </button>
        ))}
      </div>
      {error ? <p className="mt-1.5 text-[12px] text-danger">{error}</p> : null}
      {results ? (
        <div className="mt-3 rounded-md border border-rule/70 bg-panel px-4 py-3">
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-mono text-[10px] uppercase tracking-wider text-ink-soft">
              {ORDERS.find((o) => o.op === results.op)?.label}
            </span>
            <button
              onClick={() => setResults(null)}
              aria-label="Dismiss"
              className="font-mono text-[10px] uppercase tracking-wider text-ink-soft hover:text-ink"
            >
              Close
            </button>
          </div>
          <ul className="mt-1 space-y-0.5">
            {results.lines.map((r) => (
              <li key={r.agentId} className="flex gap-2 text-[12px]">
                <span className="w-24 shrink-0 truncate">{nameOf(r.agentId)}</span>
                <span className={r.ok ? "text-ink-soft" : "text-danger"}>{r.text}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* All of them together, each in the place its name gives it, so a card stays where it was. */}
      <ul className="mt-5 grid gap-2.5 md:grid-cols-2 xl:grid-cols-3">
        {agents.map((a, i) => (
          <Card key={a.id} a={a} tone={a.tone ?? unitColor(i)} look={looks[a.id] ?? null} picked={picked.has(a.id)} anyPicked={picked.size > 0} onPick={() => toggle(a.id)} />
        ))}
      </ul>
      <p className="mt-2.5 text-[11.5px] text-ink-soft">
        The bar by the skill is how far into its level; the highlighted switch is the one that occupies it; the strip under a face is
        its health, and the slim line its last 24 hours of experience. In an agent, <kbd className="font-mono">[</kbd> and{" "}
        <kbd className="font-mono">]</kbd> step to the next. {GLYPH_KEY}
      </p>
    </>
  );
}

const fmt = (n: number) =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
    : n >= 10_000
      ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`
      : n.toLocaleString();

/** A thin bar, filled to `share`. */
function Bar({ share, className, color }: { share: number; className?: string; color?: string }) {
  return (
    <span className="block h-1.5 flex-1 overflow-hidden rounded-full bg-ink/10">
      <span
        className={`block h-full rounded-full ${className ?? ""}`}
        style={{ width: `${Math.max(0, Math.min(100, share * 100))}%`, background: color }}
      />
    </span>
  );
}

/**
 * The last day's experience as a slim line, an hour a point, the current hour
 * last: the History tab's 24h chart, drawn thin. The hour still under way is
 * fainter, since it is not over; a day with none lies flat along the bottom.
 */
function XpLine({ hours: day, tone }: { hours: number[] | undefined; tone: string }) {
  const values = day?.length ? day : new Array<number>(24).fill(0);
  const top = Math.max(1, ...values);
  const total = values.reduce((n, v) => n + v, 0);
  const w = 240;
  const h = 14;
  const x = (i: number) => ((i / Math.max(1, values.length - 1)) * w).toFixed(1);
  const y = (v: number) => (h - 1.5 - (v / top) * (h - 3)).toFixed(1);
  const pts = values.map((v, i) => `${x(i)},${y(v)}`);
  // The hours over, as one line and the area under it; the hour under way, its own fainter step.
  const done = `M${pts.slice(0, -1).join("L")}`;
  const now = `M${pts.slice(-2).join("L")}`;
  const under = `${done}L${x(values.length - 2)},${h}L0,${h}Z`;
  return (
    <span className="flex h-3.5 items-center gap-2" title={`Experience, hour by hour, over the last 24 hours: ${total.toLocaleString()} in all`}>
      <span className="shrink-0 font-mono text-[9.5px] uppercase leading-none tracking-wider text-ink-soft">24h</span>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true" className="block h-full min-w-0 flex-1 overflow-visible text-ink-soft">
        <line x1={0} y1={h - 0.5} x2={w} y2={h - 0.5} stroke="currentColor" strokeOpacity={0.25} vectorEffect="non-scaling-stroke" />
        <path d={under} fill={tone} fillOpacity={0.16} />
        <path d={done} fill="none" stroke={tone} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        <path d={now} fill="none" stroke={tone} strokeOpacity={0.45} strokeWidth={1.5} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="shrink-0 font-mono text-[10.5px] leading-none text-ink-soft">{total ? `+${fmt(total)}` : "none"}</span>
    </span>
  );
}

/** How many switches show before the rest fold into a count: one short line, on every card. */
const SWITCHES_SHOWN = 3;
/** The health strip along the bottom of a face, in pixels. */
const HEALTH_STRIP = 5;

/**
 * One agent, small, every card the same size with the same rows in the same
 * places: its face on the left, the figure the game draws for it, with its
 * health along the bottom of it; beside it its name, calling and rank, what it is at,
 * where and its crystal, the skill in hand, the last day's experience as a
 * slim line, and its switches. Hunger and load show only when they need a
 * look. A watchdog warning colours the border and puts a mark by the name;
 * the list above the cards says what it is.
 */
function Card({
  a,
  tone,
  look,
  picked,
  anyPicked,
  onPick,
}: {
  a: CardAgent;
  tone: string;
  look: AgentLook | null;
  picked: boolean;
  /** Some are picked: every tick shows, not just the one pointed at. */
  anyPicked: boolean;
  onPick: () => void;
}) {
  const dot = dotFor(a);
  const pct = healthPct(a);
  // A name only exists while an agent is awake — the city 404s a dormant one —
  // so a name learned earlier is used when there is one, and the ID loses its
  // prefix when there is not.
  const asleep = a.name === a.id;
  const name = asleep ? a.id.replace(/^user-agent-/, "") : a.name;
  const flags = a.flags ?? [];
  const flag = flags[0];
  const hungry = a.live && a.hunger?.state && a.hunger.state !== "normal" ? a.hunger : null;
  const slowed = a.live && a.load?.speed != null && a.load.speed < 100 ? a.load : null;
  const switches = a.switches ?? [];
  const shown = switches.slice(0, SWITCHES_SHOWN);
  const folded = switches.slice(SWITCHES_SHOWN);
  const border = flag
    ? flag.level === "danger"
      ? "border-danger"
      : "border-amber"
    : picked
      ? "border-forest"
      : "border-rule/70 hover:border-forest";

  return (
    <li className="group relative min-w-0">
      {/* The tick sits over the face's corner, outside the link it would otherwise follow — shown when pointed at,
          once any is picked, or always on a touch screen, which has no pointing. */}
      <input
        type="checkbox"
        checked={picked}
        onChange={onPick}
        aria-label={`Pick ${name}`}
        className={`absolute left-3 top-3 z-10 h-3.5 w-3.5 cursor-pointer accent-[var(--color-forest)] transition-opacity ${
          anyPicked ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
        }`}
      />
      <Link
        href={`/agent/${encodeURIComponent(a.id)}`}
        className={`flex h-[132px] gap-3 overflow-hidden rounded-md border bg-panel p-2 transition-colors ${border}`}
      >
        {/* Its face, and its health along the bottom of it: the figure stands just above the strip. */}
        <span
          className="relative block w-[90px] shrink-0 overflow-hidden rounded-[5px] bg-[#0a0d1f]"
          title={pct !== null ? `Health ${a.health}/${a.maxHealth}` : "Health not read yet"}
        >
          <AgentPortrait name={name} tone={tone} look={look} footroom={HEALTH_STRIP + 1} />
          {a.emoji ? (
            <span aria-hidden="true" className="absolute right-1 top-1 text-[13px] drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)]">
              {a.emoji}
            </span>
          ) : null}
          <span className="absolute inset-x-0 bottom-0 block bg-[#07090c]/90" style={{ height: HEALTH_STRIP }}>
            {pct !== null ? (
              <span
                className="block h-full"
                style={{ width: `${Math.max(0, Math.min(100, pct))}%`, backgroundColor: pct > 60 ? "#3fbf4a" : pct > 30 ? "#d9b53a" : "#d8402f" }}
              />
            ) : null}
          </span>
        </span>

        <span className="flex min-w-0 flex-1 flex-col justify-between py-px">
          {/* Name, calling and rank, and the watchdog's mark. */}
          <span className="flex items-center gap-2">
            <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ background: tone }} />
            <span className="min-w-0 flex-1 truncate text-[15.5px] font-semibold leading-5">{name}</span>
            {flag ? (
              <span
                className={`shrink-0 rounded-[3px] px-1.5 font-mono text-[10.5px] font-semibold ${flag.level === "danger" ? "bg-danger text-paper" : "bg-amber text-paper"}`}
                title={flags.map((f) => f.text).join("\n")}
              >
                ⚠{flags.length > 1 ? ` ${flags.length}` : ""}
              </span>
            ) : null}
            <span className="sign shrink-0 text-[11px] tracking-[0.1em] text-ink-soft">
              {asleep ? "asleep" : [a.profession, a.rank].filter((x) => x != null && x !== "").join(" ") || "—"}
            </span>
          </span>

          {/* What it is at. */}
          <span className="block truncate text-[13px] leading-[18px]" title={[a.doing, a.doingNote].filter(Boolean).join(" — ")}>
            {a.live === undefined ? (
              <span className="text-ink-soft">Looking…</span>
            ) : a.live ? (
              <>
                <span className={dot.className}>{dot.glyph}</span> {a.doing ?? (dot.label === "idle" ? "Idle" : dot.label)}
                {a.doingNote ? <span className="text-ink-soft"> · {a.doingNote}</span> : null}
              </>
            ) : (
              <span className="text-ink-soft">◌ Not on the map — open to wake</span>
            )}
          </span>

          {/* Where, and its crystal. */}
          <span className="flex items-center gap-1.5 text-[12px] leading-4 text-ink-soft">
            {a.live && a.district ? <LineBadge district={a.district} size={14} /> : null}
            <span className="min-w-0 flex-1 truncate">
              {a.live && a.place ? [a.place, a.district && a.district !== a.place ? a.district : null].filter(Boolean).join(" · ") : "—"}
            </span>
            {a.live && a.crystal != null ? (
              <span className="shrink-0 font-mono text-[11px]" title={`${a.crystal.toLocaleString()} crystal`}>
                {fmt(a.crystal)} cr
              </span>
            ) : null}
          </span>

          {/* The skill in hand, how far into its level, and the last hour's experience. */}
          <span
            className="flex items-center gap-2 text-[12px] leading-4"
            title={a.focus?.share != null ? `${Math.round(a.focus.share * 100)}% of the way to ${a.focus.name} ${a.focus.level + 1}` : undefined}
          >
            {a.focus ? (
              <>
                <span className="shrink-0 font-medium">
                  {a.focus.name} {a.focus.level}
                </span>
                {a.focus.share != null ? <Bar share={a.focus.share} color={tone} /> : <span className="flex-1" />}
                <span className="shrink-0 font-mono text-[11px] text-ink-soft">
                  {a.focus.share != null ? `${Math.round(a.focus.share * 100)}%` : ""}
                  {a.xpHour != null ? ` · ${a.xpHour ? `+${fmt(a.xpHour)}` : "0"}/h` : ""}
                </span>
              </>
            ) : (
              <span className="text-ink-soft">—</span>
            )}
          </span>

          {/* The last day's experience. */}
          <XpLine hours={a.xpDay} tone={tone} />

          {/* Its switches on one line, what occupies it picked out — after hunger or load, when either needs a look. */}
          <span className="flex h-4 items-center gap-1 overflow-hidden">
            {hungry ? (
              <span className="shrink-0 font-mono text-[10px] uppercase leading-4 tracking-wider text-amber" title={`Hunger ${hungry.value}, ${hungry.state}`}>
                {hungry.state}
              </span>
            ) : null}
            {slowed ? (
              <span className="shrink-0 font-mono text-[10px] uppercase leading-4 tracking-wider text-amber" title={slowed.heaviest ? `Heaviest: ${slowed.heaviest.replace(/_/g, " ")}` : undefined}>
                load {slowed.speed}%
              </span>
            ) : null}
            {switches.length ? (
              <>
                {shown.map((sw) => (
                  <span
                    key={sw.label}
                    className={`shrink-0 rounded-[3px] border px-1 font-mono text-[9.5px] uppercase leading-[14px] tracking-wider ${
                      sw.occupation ? "border-forest/60 bg-forest/10 text-forest-deep" : "border-rule/70 text-ink-soft"
                    }`}
                  >
                    {sw.label}
                  </span>
                ))}
                {folded.length ? (
                  <span className="shrink-0 font-mono text-[10px] leading-4 text-ink-soft" title={folded.map((s) => s.label).join(", ")}>
                    +{folded.length}
                  </span>
                ) : null}
              </>
            ) : (
              <span className="font-mono text-[10px] uppercase tracking-wider text-ink-soft/70">{a.switches ? "No switches on" : ""}</span>
            )}
          </span>
        </span>
      </Link>
    </li>
  );
}
