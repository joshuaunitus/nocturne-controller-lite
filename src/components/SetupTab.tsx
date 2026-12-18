"use client";

import { useEffect, useRef, useState } from "react";
import type { AutomationConfig, AutomationEvent } from "@/lib/mcity/automation";
import type { AgentSnapshot } from "@/lib/mcity/snapshot";
import { formatAgo } from "@/lib/mcity/time";
import { Panel } from "./primitives";
import { SaveMark, Switch, chip, type Saving } from "./controls";
import { LIMITS, TriggerSlider, settle, steady, type Field, type Handle, type Pair } from "./TriggerSlider";

/**
 * The Setup tab: an agent's automation switches, on one screen — all but
 * Keep tool, which is set per tool on the Inventory tab.
 *
 * Tiles, not a row a switch (since 2026-11-25): a whole line was too much for
 * just a switch and a number field. The six that act on a
 * reading stand in the three groups of the gauges at the top of the page —
 * health, hunger, load — and each draws its trigger as a gauge: where it acts
 * hatched, its threshold a handle, where the agent is now a dot. Since
 * 2026-11-27 the gauge is a slider too: drag a handle, or type its number in
 * the box beside it, and the two follow each other (TriggerSlider). The nine
 * job switches, only one of which is ever on, are one row of choices.
 *
 * The health switches are upkeep only: heal uses a carried salve, and keep
 * salves makes sure there is one to use.
 */

type RuleKey = keyof AutomationConfig;
/** Saves a change to one switch; false when it did not take. */
export type SetRule = (rule: string, patch: Record<string, unknown>) => Promise<boolean>;
type WorkZone = { spaceId: string; name: string; total: number; free: number };

/** Names for the switches, as the History tab tags their lines — those set on other tabs too. */
export const RULE_LABEL: Record<string, string> = {
  eat: "Eat",
  work: "Keep working",
  sell: "Sell the load off",
  craft: "Craft the load off",
  chop: "Keep chopping",
  mine: "Keep mining",
  hack: "Keep hacking",
  fish: "Keep fishing",
  scavenge: "Keep scavenging",
  farm: "Keep farming",
  energy: "Keep tapping energy",
  agility: "Keep training agility",
  infiltration: "Keep infiltrating",
  heal: "Heal",
  food: "Food",
  salves: "Salves",
  system: "Engine",
  queue: "Craft queue",
  tools: "Tools",
};

/** A switch that acts on a reading: once it passes the threshold. */
interface Trigger {
  key: "heal" | "salves" | "eat" | "food" | "craft" | "sell";
  name: string;
  hint: string;
  /** Hunger acts at or above its threshold; everything else below it. */
  fires: "atOrAbove" | "below";
  /** What it watches, now, or null when that is not known. */
  reading: (s: AgentSnapshot) => { value: number; words: string } | null;
  /** A share out of 100, or a count carried. */
  scale: "share" | "count";
  /** Its threshold's word, and the unit after the box. */
  at: string;
  unit?: string;
  /** The engine's own default, for a switch saved before it had one (DEFAULT_CONFIG). */
  fallback: number;
  /** A keep switch also makes up to a number: its default. */
  amount?: number;
  /** How far past the threshold that stock sits at least, as the engine reckons it: food fishes to one past it, salves make up to it. */
  stockGap?: number;
}

const healthShare = (s: AgentSnapshot) =>
  s.vitals.maxHealth > 0 ? Math.round((s.vitals.health / s.vitals.maxHealth) * 100) : null;

/** In the order of the gauges at the top of the page, with the same switches. */
const GROUPS: { name: string; triggers: Trigger[] }[] = [
  {
    name: "Health",
    triggers: [
      {
        key: "heal",
        name: "Heal",
        hint: "Uses the smallest carried salve that covers the damage, once health drops below this.",
        fires: "below",
        reading: (s) => {
          const pct = healthShare(s);
          return pct === null ? null : { value: pct, words: `health ${pct}%` };
        },
        scale: "share",
        at: "below",
        unit: "%",
        fallback: 60,
      },
      {
        key: "salves",
        name: "Keep salves",
        hint: "Below this many healing items carried, makes up to the second number: crafted when this agent can make one, bought from the cheapest seller when it cannot, with only the crystal over the amount kept (below the switches), and on at most four buying trips a day.",
        fires: "below",
        reading: (s) => (s.stock ? { value: s.stock.salves, words: `${s.stock.salves.toLocaleString()} carried` } : null),
        scale: "count",
        at: "below",
        fallback: 1,
        amount: 5,
        stockGap: 0,
      },
    ],
  },
  {
    name: "Hunger",
    triggers: [
      {
        key: "eat",
        name: "Eat",
        hint: "Eats once hunger reaches this — which clears the hunger that set it off, so it settles itself.",
        fires: "atOrAbove",
        reading: (s) => ({ value: s.vitals.hunger, words: `hunger ${s.vitals.hunger}` }),
        scale: "share",
        at: "at",
        fallback: 80,
      },
      {
        key: "food",
        name: "Keep food",
        hint: "Below this much food carried, goes fishing at the Canal Eddy until the second number is carried, then back to work. Selling and crafting the load off leave that much food alone.",
        fires: "below",
        reading: (s) => (s.stock ? { value: s.stock.food, words: `${s.stock.food.toLocaleString()} carried` } : null),
        scale: "count",
        at: "below",
        fallback: 5,
        amount: 50,
        stockGap: 1,
      },
    ],
  },
  {
    name: "Load",
    triggers: [
      {
        key: "craft",
        name: "Craft",
        hint: "Once the load slows work below this speed, turns the heaviest thing carried into something lighter — logs into planks. Goes before selling.",
        fires: "below",
        reading: (s) => ({ value: s.load.workSpeedPercent, words: `speed ${s.load.workSpeedPercent}%` }),
        scale: "share",
        at: "below",
        unit: "%",
        fallback: 100,
      },
      {
        key: "sell",
        name: "Sell",
        hint: "Once the load slows work below this speed, sells the heaviest thing carried, or when nobody buys it, the next biggest pile. Never anything that heals, and food only when it is the heaviest, keeping what Keep food or Eat needs.",
        fires: "below",
        reading: (s) => ({ value: s.load.workSpeedPercent, words: `speed ${s.load.workSpeedPercent}%` }),
        scale: "share",
        at: "below",
        unit: "%",
        fallback: 100,
      },
    ],
  },
];

/** The switches that occupy the agent. The engine keeps one on at a time: turning one on turns the rest off (OCCUPATIONS). */
const JOBS: { key: RuleKey; name: string; hint: string }[] = [
  { key: "work", name: "Work", hint: "Keeps its profession's job running: restarts it when it stops, and stands aside while you do something by hand." },
  { key: "chop", name: "Chop", hint: "Keeps chopping at the wood sources it is aimed at, or whichever has the most room. Unlike Work it holds to the source, and any agent can chop." },
  { key: "mine", name: "Mine", hint: "Keeps mining at the ore sources it is aimed at, or whichever has the most room. Unlike Work it holds to the source, and any agent can mine." },
  { key: "hack", name: "Hack", hint: "Keeps hacking at the terminals it is aimed at, or whichever has the most room. Unlike Work it holds to the source, and any agent can hack a crypto terminal; Sell sells the coins." },
  { key: "fish", name: "Fish", hint: "Keeps fishing on whichever source has the most room." },
  { key: "scavenge", name: "Scavenge", hint: "Keeps scavenging on whichever source has the most room." },
  { key: "farm", name: "Farm", hint: "Keeps farming on whichever plot has the most room." },
  { key: "energy", name: "Energy", hint: "Keeps working the energy taps in the Central Workshops, on whichever has the most room." },
  { key: "agility", name: "Agility", hint: "Keeps running the agility obstacles, on whichever has the most room." },
  { key: "infiltration", name: "Infiltration", hint: "Keeps working the secure caches, on whichever has the most room." },
];

const SWITCH_COUNT = GROUPS.reduce((n, g) => n + g.triggers.length, 0) + JOBS.length;

/** The newest line a switch has logged — the log is newest first. */
const lastFor = (log: AutomationEvent[], rule: string) => log.find((e) => e.rule === rule) ?? null;

/** When, against the read it came with — so the server and the browser draw the same words. */
const lastWords = (e: AutomationEvent, now: number) => `${formatAgo(now - e.atMs)} · ${e.text}${e.repeats && e.repeats > 1 ? ` ×${e.repeats}` : ""}`;

export function SetupTab({
  snap,
  onSetRule,
  readOnly = false,
}: {
  snap: AgentSnapshot;
  onSetRule: SetRule;
  /** Someone else's agent: shown, not changed. */
  readOnly?: boolean;
}) {
  // Where each job switch can work, and how busy each place is: read on
  // opening the tab and every minute after, not on every poll.
  const [zones, setZones] = useState<Record<string, WorkZone[]> | null>(null);
  const [here, setHere] = useState<string | null>(null);
  const agentId = snap.identity.id;
  useEffect(() => {
    let live = true;
    const read = () =>
      fetch(`/api/work-zones/${encodeURIComponent(agentId)}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((v: { here?: string; rules?: Record<string, WorkZone[]> } | null) => {
          if (!live || !v?.rules) return;
          setZones(v.rules);
          setHere(v.here ?? null);
        })
        .catch(() => null);
    void read();
    const t = setInterval(() => {
      if (!document.hidden) void read();
    }, 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [agentId]);

  const [saving, setSaving] = useState<Saving>(null);
  useEffect(() => {
    if (saving !== "saved") return;
    const t = setTimeout(() => setSaving(null), 1500);
    return () => clearTimeout(t);
  }, [saving]);
  const save = async (rule: RuleKey, patch: Record<string, unknown>) => {
    setSaving("saving");
    const ok = await onSetRule(rule, patch);
    setSaving(ok ? "saved" : null);
    return ok;
  };

  const onCount =
    GROUPS.reduce((n, g) => n + g.triggers.filter((t) => snap.automation[t.key].enabled).length, 0) +
    JOBS.filter((j) => snap.automation[j.key].enabled).length;

  return (
    <Panel
      title="Automation"
      subtitle="Saved as you change them: drag a handle or type its number · the switches beside the gauges at the top are these same switches"
      right={
        <span className="flex items-center gap-3">
          <SaveMark state={saving} />
          <span className="font-mono text-[12.5px] tabular-nums">
            <span className={onCount ? "text-forest-deep" : ""}>{onCount}</span> of {SWITCH_COUNT} on
          </span>
        </span>
      }
    >
      {readOnly ? (
        <p className="mb-3 text-[13.5px] text-ink-soft">Read only — this server holds no key for {snap.identity.name}, so its switches cannot be changed here.</p>
      ) : null}
      <div className="@container">
        {/* Columns of minmax(0, 1fr) at every width: left to size themselves,
            they grew to fit a tile's one-line log, past a phone's edge. */}
        <div className="grid grid-cols-1 gap-x-4 gap-y-4 @2xl:grid-cols-3">
          {GROUPS.map((g) => (
            <section key={g.name} aria-label={g.name} className="min-w-0">
              <GroupHead name={g.name} />
              <div className="grid grid-cols-1 gap-2 @md:grid-cols-2 @2xl:grid-cols-1">
                {g.triggers.map((t) => (
                  <TriggerTile key={t.key} t={t} snap={snap} onSave={save} readOnly={readOnly} />
                ))}
              </div>
            </section>
          ))}
        </div>

        <CrystalKept snap={snap} onSave={save} readOnly={readOnly} />

        <section aria-label="Job" className="mt-5 border-t border-rule/50 pt-4">
          <JobPicker snap={snap} zones={zones} here={here} onSave={save} readOnly={readOnly} />
        </section>
      </div>

      {/* Fixed rails, not settings: a line, where they were a panel of their own. */}
      <p className="mt-4 border-t border-rule/50 pt-3 text-[12.5px] leading-relaxed text-ink-soft">
        Runs on the server, so it keeps going with this tab closed · holding control parks the agent&apos;s own AI while a switch is on · stops itself, and says why,
        on an event lock, lost control or the agent leaving the world · a few actions a minute at most.
      </p>
    </Panel>
  );
}

/** automation.ts CRYSTAL_KEPT: what the buying switches keep when it has not been set. */
const CRYSTAL_KEPT = 100;

/**
 * The crystal Keep salves and Keep a tool leave alone: one number for both, saved on both. They bought as long as
 * the purse covered the price until 2026-12-17, and a peer review watched 1,000 crystal go on salves in one buy.
 */
function CrystalKept({
  snap,
  onSave,
  readOnly,
}: {
  snap: AgentSnapshot;
  onSave: (rule: RuleKey, patch: Record<string, unknown>) => Promise<boolean>;
  readOnly: boolean;
}) {
  const saved = snap.automation.salves.floor ?? CRYSTAL_KEPT;
  // Shown from the moment it is typed until the snapshot after the save has it.
  const [sent, setSent] = useState<number | null>(null);
  const commit = async (value: number) => {
    setSent(value);
    await onSave("salves", { floor: value });
    await onSave("tools", { floor: value });
    setSent(null);
  };
  return (
    <p className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-ink-soft">
      <span>Keep salves and Keep a tool buy only with the crystal over</span>
      <NumberBox
        value={sent ?? saved}
        min={0}
        max={1_000_000}
        wide
        label="Crystal Keep salves and Keep a tool leave alone"
        disabled={readOnly}
        lit={false}
        onDraft={() => undefined}
        onCommit={(v) => void commit(v)}
      />
      <span>carried, and salves on at most four trips a day.</span>
    </p>
  );
}

function GroupHead({ name, note }: { name: string; note?: string }) {
  return (
    <h3 className="mb-1.5 flex items-baseline gap-2 font-mono text-[12px] uppercase tracking-[0.14em] text-forest-deep">
      {name}
      {note ? <span className="normal-case tracking-normal text-ink-soft">{note}</span> : null}
    </h3>
  );
}

/** On, off, or on and past its trigger — said in words beside it too, never by colour alone. */
function Lamp({ state }: { state: "off" | "on" | "due" }) {
  if (state === "off") return <span aria-hidden="true" className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border-2 border-rule" />;
  return (
    <span aria-hidden="true" className="relative inline-flex h-2.5 w-2.5 shrink-0">
      {state === "due" ? <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber opacity-60" /> : null}
      <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${state === "due" ? "bg-amber" : "bg-forest"}`} />
    </span>
  );
}

function TriggerTile({
  t,
  snap,
  onSave,
  readOnly,
}: {
  t: Trigger;
  snap: AgentSnapshot;
  onSave: (rule: RuleKey, patch: Record<string, unknown>) => Promise<boolean>;
  readOnly: boolean;
}) {
  const rule = snap.automation[t.key];
  const on = rule.enabled;
  const gap = t.stockGap ?? 0;
  const savedThreshold = rule.threshold ?? t.fallback;
  const savedAmount = t.amount !== undefined ? (rule.amount ?? t.amount) : undefined;

  // What the tile shows runs ahead of what is saved: a handle being moved or a
  // number being typed (edit), then that change on its way to the server
  // (sent) — so a handle let go stays where it was put through the save,
  // rather than jumping back and then forward. The save answers once a fresh
  // snapshot is in (setRule reads one), and from then the tile shows that:
  // what was kept, whatever the answer said.
  const [edit, setEdit] = useState<{ field: Field; value: number } | null>(null);
  const [sent, setSent] = useState<Pair | null>(null);
  const seq = useRef(0);
  const base: Pair = sent ?? { threshold: savedThreshold, amount: savedAmount };
  const shown = edit ? settle(base, edit.field, edit.value, gap) : steady(base, gap);
  const threshold = shown.threshold;
  // The stock a keep switch makes up to, as the engine reckons it: never under the threshold.
  const target = shown.amount;

  const commit = (field: Field, value: number) => {
    setEdit(null);
    const next = settle(base, field, value, gap);
    if (next.threshold === base.threshold && next.amount === base.amount) return;
    // Only what changed; with a save still on its way, the whole pair, so this one carries all that is shown.
    const patch: Record<string, number> = {};
    if (sent || next.threshold !== savedThreshold) patch.threshold = next.threshold;
    if (next.amount !== undefined && (sent || next.amount !== savedAmount)) patch.amount = next.amount;
    const id = ++seq.current;
    setSent(next);
    void onSave(t.key, patch).then(() => {
      if (seq.current === id) setSent(null);
    });
  };
  const draft = (field: Field) => (v: number | null) => setEdit(v === null ? null : { field, value: v });

  const reading = t.reading(snap);
  const due = reading !== null && (t.fires === "below" ? reading.value < threshold : reading.value >= threshold);
  const last = lastFor(snap.automationLog, t.key);
  const unit = t.unit ?? "";
  const handles: Handle[] = [{ field: "threshold", value: threshold, ...LIMITS.threshold, label: `${t.name}: ${t.at}`, text: `${t.at} ${threshold}${unit}` }];
  if (target !== undefined) {
    handles.push({
      field: "amount",
      value: target,
      min: LIMITS.amount.min + gap,
      max: LIMITS.amount.max,
      label: `${t.name}: make up to`,
      text: `make up to ${target}`,
    });
  }

  return (
    <div
      title={t.hint}
      className={`min-w-0 rounded-md border border-l-[3px] px-3 py-2.5 transition-colors ${
        on ? `border-rule/70 bg-panel ${due ? "border-l-amber" : "border-l-forest"}` : "border-rule/50 border-l-rule bg-panel-2/30"
      }`}
    >
      <div className="flex items-center gap-2">
        <Lamp state={!on ? "off" : due ? "due" : "on"} />
        <span className={`sign min-w-0 flex-1 truncate text-[15px] leading-none ${on ? "text-ink" : "text-ink-soft"}`}>{t.name}</span>
        <Switch on={on} onChange={(v) => void onSave(t.key, { enabled: v })} label={`${t.name}: ${on ? "on" : "off"}`} disabled={readOnly} />
      </div>

      <div className="mt-2.5">
        <TriggerSlider
          scale={t.scale}
          fires={t.fires}
          reading={reading?.value ?? null}
          handles={handles}
          on={on}
          disabled={readOnly}
          label={`${reading?.words ?? "Reading unknown"}; acts ${t.fires === "below" ? "below" : "at"} ${threshold}${unit}${target !== undefined ? `, making up to ${target}` : ""}`}
          onMove={(field, value) => setEdit({ field, value })}
          onCommit={commit}
          onCancel={() => setEdit(null)}
        />
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span className="font-mono text-[12.5px] tabular-nums text-ink-soft">
          {reading?.words ?? "—"}
          {on && due ? (
            <span className="text-amber" title="Past its trigger: it acts on its next pass, if it can">
              {" "}
              · due
            </span>
          ) : null}
        </span>
        <span className="flex items-center gap-1.5 text-[13px] text-ink-soft">
          {t.at}
          <NumberBox
            value={threshold}
            {...LIMITS.threshold}
            label={`${t.name}: ${t.at}`}
            disabled={readOnly}
            lit={edit?.field === "threshold"}
            onDraft={draft("threshold")}
            onCommit={(v) => commit("threshold", v)}
          />
          {t.unit ? <span className="-ml-1 font-mono text-[12.5px]">{t.unit}</span> : null}
          {target !== undefined ? (
            <>
              to
              <NumberBox
                value={target}
                min={LIMITS.amount.min + gap}
                max={LIMITS.amount.max}
                label={`${t.name}: make up to`}
                disabled={readOnly}
                lit={edit?.field === "amount"}
                onDraft={draft("amount")}
                onCommit={(v) => commit("amount", v)}
              />
            </>
          ) : null}
        </span>
      </div>

      <p className="mt-1.5 h-4 truncate font-mono text-[11.5px] leading-4 text-ink-soft/80" title={last?.text}>
        {last ? lastWords(last, snap.fetchedAt) : "nothing logged yet"}
      </p>
    </div>
  );
}

/**
 * A small whole number beside a slider: it shows each step of its handle as
 * the handle moves, and the handle follows a number as it is typed. Kept when
 * the box is left or Enter is pressed; Escape puts it back.
 */
function NumberBox({
  value,
  min,
  max,
  label,
  disabled,
  lit,
  wide = false,
  onDraft,
  onCommit,
}: {
  value: number;
  min: number;
  max: number;
  label: string;
  disabled: boolean;
  /** Room for a crystal amount, where the others hold three digits. */
  wide?: boolean;
  /** Its handle is being moved: lit with it. */
  lit: boolean;
  /** A number as it is typed, or null while the box holds none: the handle follows. */
  onDraft: (v: number | null) => void;
  onCommit: (v: number) => void;
}) {
  // What is typed, while the box has focus; the rest of the time it shows the
  // value as it is, read in the same render as the handle (not copied after).
  const [draft, setDraft] = useState<string | null>(null);
  // What it held when the typing began, and whether Escape left it: neither saves.
  const before = useRef(value);
  const dropped = useRef(false);
  const read = (s: string) => {
    const n = Math.round(Number(s));
    return s.trim() && Number.isFinite(n) && n >= min && n <= max ? n : null;
  };
  return (
    <input
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      value={draft ?? String(value)}
      aria-label={label}
      disabled={disabled}
      onFocus={() => {
        before.current = value;
        setDraft(String(value));
      }}
      onChange={(e) => {
        setDraft(e.target.value);
        onDraft(read(e.target.value));
      }}
      onBlur={() => {
        const n = dropped.current || draft === null ? null : read(draft);
        setDraft(null);
        dropped.current = false;
        if (n === null || n === before.current) onDraft(null);
        else onCommit(n);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          // Leaving with Escape keeps nothing typed. (It used to save it: the
          // blur ran before the reset reached the box.)
          dropped.current = true;
          e.currentTarget.blur();
        }
      }}
      className={`h-7 ${wide ? "w-20" : "w-12"} rounded border bg-paper px-1 text-center font-mono text-[13.5px] tabular-nums text-ink [appearance:textfield] focus:border-forest focus:outline-none disabled:opacity-50 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none ${
        lit ? "border-forest" : "border-rule"
      }`}
    />
  );
}

/**
 * The job switches as one row of choices, since only one is ever on — each
 * with how many of its nodes are free now — and, for the one on, where it
 * works: here, the quietest zone, or one named, each with how full it is.
 */
function JobPicker({
  snap,
  zones,
  here,
  onSave,
  readOnly,
}: {
  snap: AgentSnapshot;
  zones: Record<string, WorkZone[]> | null;
  here: string | null;
  onSave: (rule: RuleKey, patch: Record<string, unknown>) => Promise<boolean>;
  readOnly: boolean;
}) {
  const current = JOBS.find((j) => snap.automation[j.key].enabled) ?? null;
  const last = current ? lastFor(snap.automationLog, current.key) : null;
  const where = current ? (zones?.[current.key] ?? []) : [];
  const zone = current ? (snap.automation[current.key].zone ?? "") : "";
  const profession = snap.identity.profession.toLowerCase();

  return (
    <>
      <GroupHead name="Job" note="one at a time — turning one on turns the others off" />
      <div role="group" aria-label="Job switch" className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          aria-pressed={!current}
          disabled={readOnly}
          title="No job switch on"
          onClick={() => {
            if (current) void onSave(current.key, { enabled: false });
          }}
          className={chip(!current)}
        >
          Off
        </button>
        {JOBS.map((j) => {
          const z = zones?.[j.key];
          const free = z?.reduce((n, x) => n + x.free, 0) ?? 0;
          const total = z?.reduce((n, x) => n + x.total, 0) ?? 0;
          const picked = current?.key === j.key;
          const count = !z ? "" : !z.length ? " No node of it is open to this agent now." : ` ${free} of ${total} nodes free now${z.length > 1 ? `, across ${z.length} zones` : ""}.`;
          return (
            <button
              key={j.key}
              type="button"
              aria-pressed={picked}
              disabled={readOnly}
              title={`${j.hint}${count}`}
              onClick={() => {
                if (!picked) void onSave(j.key, { enabled: true });
              }}
              className={`${chip(picked)} gap-1.5`}
            >
              {picked ? <Lamp state="on" /> : null}
              {j.name}
              {j.key === "work" ? <span className="text-[12.5px] text-ink-soft">· {profession}</span> : null}
              {z ? (
                <span className={`font-mono text-[11.5px] tabular-nums ${!z.length ? "text-ink-soft/60" : free === 0 ? "text-amber" : "text-ink-soft"}`}>
                  {z.length ? free.toLocaleString() : "–"}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {current && (where.length > 1 || zone) ? (
        <ZoneChips value={zone} zones={where} here={here} disabled={readOnly} onPick={(z) => void onSave(current.key, { zone: z })} />
      ) : null}

      <p className="mt-2 h-4 truncate font-mono text-[11.5px] leading-4 text-ink-soft/80" title={last?.text}>
        {!current ? "No job switch on." : last ? lastWords(last, snap.fetchedAt) : "nothing logged yet"}
      </p>
    </>
  );
}

/** Where the job on works: here (the game's nearest free node), the quietest zone, or one named. */
function ZoneChips({
  value,
  zones,
  here,
  disabled,
  onPick,
}: {
  value: string;
  zones: WorkZone[];
  here: string | null;
  disabled: boolean;
  onPick: (zone: string) => void;
}) {
  const quietest = zones[0];
  const gone = value && value !== "quietest" && !zones.some((z) => z.spaceId === value) ? value : null;
  const pick = (z: string) => {
    if (z !== value) onPick(z);
  };
  return (
    <div role="group" aria-label="Where it works" className="mt-2.5 flex flex-wrap items-center gap-1.5">
      <span className="mr-1 font-mono text-[11.5px] uppercase tracking-[0.12em] text-ink-soft">Where</span>
      <button type="button" aria-pressed={!value} disabled={disabled} title="Wherever it stands: the game sends it to the nearest free node" onClick={() => pick("")} className={chip(!value)}>
        Here
      </button>
      <button
        type="button"
        aria-pressed={value === "quietest"}
        disabled={disabled}
        title="The zone with the most free nodes; it moves only when another is clearly quieter"
        onClick={() => pick("quietest")}
        className={`${chip(value === "quietest")} gap-1.5`}
      >
        Quietest
        {quietest ? <span className="text-[12.5px] text-ink-soft">· {quietest.name}</span> : null}
      </button>
      {zones.map((z) => (
        <button
          key={z.spaceId}
          type="button"
          aria-pressed={value === z.spaceId}
          disabled={disabled}
          title={`${z.free} of ${z.total} nodes free now${z.spaceId === here ? " — it is here" : ""}`}
          onClick={() => pick(z.spaceId)}
          className={`${chip(value === z.spaceId)} gap-2`}
        >
          {z.name}
          {z.spaceId === here ? <span className="font-mono text-[10.5px] uppercase tracking-wider text-ink-soft">here</span> : null}
          <Fullness free={z.free} total={z.total} />
        </button>
      ))}
      {gone ? <span className={chip(true)}>{gone} · nothing to work there now</span> : null}
    </div>
  );
}

/** How much of a zone is free: a short bar and the count. */
function Fullness({ free, total }: { free: number; total: number }) {
  const pct = total ? (free / total) * 100 : 0;
  return (
    <span className="inline-flex items-center gap-1 font-mono text-[11.5px] tabular-nums text-ink-soft">
      <span aria-hidden="true" className="relative h-1.5 w-8 overflow-hidden rounded-full bg-ink/15">
        <span className="absolute inset-y-0 left-0 bg-forest" style={{ width: `${pct}%` }} />
      </span>
      <span className={free === 0 ? "text-amber" : ""}>
        {free}/{total}
      </span>
    </span>
  );
}
