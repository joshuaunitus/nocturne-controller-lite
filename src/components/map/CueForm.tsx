"use client";

import { useEffect, useState, type ReactNode } from "react";
import { cleanTime, GAP_MAX, type CueStart, type CueThen } from "@/lib/mcity/cues";
import { chip, Segmented, small, Stepper } from "../controls";
import { nextMinute, smallInput, soonest, timeIn, wait, type CueDraft, type StagePath, type Tick } from "./shared";

/**
 * The terms of a walk along a path: what sets it off, how far it goes, how
 * it takes a corner, and what it does at the end. Every choice on show and
 * picked with one press, in a word or a sign; what each means is said when
 * pointed at. A time of day can also be typed, to the second.
 */

const LAPS: { id: string; label: ReactNode; laps: number | null; hint: string }[] = [
  { id: "1", label: "1", laps: 1, hint: "One lap" },
  { id: "2", label: "2", laps: 2, hint: "Two laps" },
  { id: "3", label: "3", laps: 3, hint: "Three laps" },
  { id: "5", label: "5", laps: 5, hint: "Five laps" },
  {
    id: "on",
    label: (
      <span aria-label="Until stopped" className="text-[19px] leading-none">
        ∞
      </span>
    ),
    laps: null,
    hint: "Until stopped",
  },
];

const THEN: { id: CueThen; label: string; hint: string }[] = [
  { id: "end", label: "Hold", hint: "Held where the walk ends, its switches waiting, until let go" },
  { id: "mark", label: "Return", hint: "Walked back to the tile it started from, and held there" },
  { id: "free", label: "Release", hint: "Given back: its switches as they were, so its work picks up again" },
];

/** Re-drawn this often while something on show counts down. */
export function useBeat(ms: number, on = true): void {
  const [, setBeat] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setBeat((b) => b + 1), ms);
    return () => clearInterval(t);
  }, [ms, on]);
}

/** A setting in one row: a word on the left, the choice beside it. */
function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.25rem_minmax(0,1fr)] items-center gap-x-2">
      <span className={small}>{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function CueForm({
  value,
  onChange,
  path,
  places,
  tick,
  disabled = false,
  once = false,
}: {
  value: CueDraft;
  onChange: (next: CueDraft) => void;
  /** The path it walks; a patrol's can be joined as the patrol passes. */
  path: StagePath | null;
  /** Every place on the path its mark falls. */
  places: number[];
  tick: Tick | null;
  disabled?: boolean;
  /** A one-off way, walked once: no laps. */
  once?: boolean;
}) {
  const start = value.start;
  const [typed, setTyped] = useState(start.kind === "time" ? start.at : "");
  const [badTime, setBadTime] = useState(false);
  useEffect(() => {
    if (start.kind === "time") setTyped(start.at);
  }, [start]);
  const patrol = path?.kind === "patrol";
  useBeat(500, start.kind === "pass" && !!path && !!tick);
  const set = (patch: Partial<CueDraft>) => onChange({ ...value, ...patch });
  const setStart = (kind: CueStart["kind"]) => {
    if (kind === start.kind) return;
    if (kind === "pass") set({ start: { kind, gap: 1 } });
    else if (kind === "hand") set({ start: { kind } });
    else {
      const at = nextMinute();
      setTyped(at);
      setBadTime(false);
      set({ start: { kind: "time", at } });
    }
  };
  const setTime = (raw: string) => {
    const at = cleanTime(raw);
    setBadTime(!at);
    if (!at) return;
    setTyped(at);
    set({ start: { kind: "time", at } });
  };
  const place = places[Math.min(value.pass, places.length - 1)];
  const passesIn = patrol && tick && place !== undefined ? soonest(tick, path!, [place]) : null;
  const starts: { id: CueStart["kind"]; label: string; hint: string }[] = [
    ...(patrol ? [{ id: "pass" as const, label: "Follow", hint: `When ${path!.name} passes its mark, it falls in behind` }] : []),
    { id: "time", label: "At time", hint: "At a time of day, to the second, by this machine's clock" },
    { id: "hand", label: "On press", hint: "When Start is pressed; walks started together set off on one tick" },
  ];

  return (
    <div className="space-y-2.5">
      <Line label="Start">
        <Segmented value={start.kind} options={starts} onChange={setStart} label="What sets it off" size="sm" disabled={disabled} />
      </Line>

      {start.kind === "pass" && path ? (
        <Line label="Behind">
          <div className="flex items-center gap-2">
            <Stepper value={start.gap} min={0} max={GAP_MAX} onChange={(gap) => !disabled && set({ start: { kind: "pass", gap } })} label={`Tiles behind ${path.name}`} />
            <span className="text-[12.5px] leading-tight text-ink-soft" title={`Tiles behind ${path.name}; 0 walks on its tile`}>
              {passesIn !== null ? `passes in ${wait(passesIn)}` : "tiles"}
            </span>
          </div>
        </Line>
      ) : null}

      {start.kind === "time" ? (
        <Line label="At">
          <div className="flex flex-wrap items-center gap-1">
            <input
              value={typed}
              disabled={disabled}
              onChange={(e) => setTyped(e.target.value)}
              onBlur={() => setTime(typed)}
              onKeyDown={(e) => {
                if (e.key === "Enter") setTime(typed);
              }}
              placeholder="21:30:00"
              aria-label="Time of day it starts, to the second"
              aria-invalid={badTime}
              className={`${smallInput} w-[6.25rem]`}
            />
            {[
              { label: "+30s", at: () => timeIn(30) },
              { label: "+1m", at: () => timeIn(60) },
              { label: ":00", at: nextMinute, hint: "The next whole minute" },
            ].map((o) => (
              <button key={o.label} type="button" disabled={disabled} title={o.hint} onClick={() => setTime(o.at())} className={`${chip(false)} min-h-7 px-2 text-[12.5px]`}>
                {o.label}
              </button>
            ))}
          </div>
          {badTime ? <p className="mt-1 text-[12.5px] text-danger">A time of day, as 21:30:00.</p> : null}
        </Line>
      ) : null}

      {!once && path?.lap.loop !== false ? (
        <Line label="Laps">
          <Segmented
            value={LAPS.find((l) => l.laps === value.laps)?.id ?? null}
            options={LAPS}
            onChange={(id) => set({ laps: LAPS.find((l) => l.id === id)!.laps })}
            label="How many laps it walks"
            size="sm"
            disabled={disabled}
          />
        </Line>
      ) : null}

      <Line label="Corners">
        <Segmented
          value={value.tiles}
          options={[
            { id: "prefer", label: "Keep time", hint: "Stays on its tick; a corner the game could round two ways may be rounded on the other side of the street" },
            { id: "exact", label: "Exact tiles", hint: "The path's own tiles at every corner; an order that lands late there costs a tick" },
          ]}
          onChange={(v) => set({ tiles: v })}
          label="Which comes first at a corner"
          size="sm"
          disabled={disabled}
        />
      </Line>

      <Line label="Then">
        <Segmented value={value.then} options={THEN} onChange={(v) => set({ then: v })} label="What it does when the walk ends" size="sm" disabled={disabled} />
      </Line>

      {places.length > 1 ? (
        <Line label="Pass">
          <Segmented
            value={String(Math.min(value.pass, places.length - 1))}
            options={places.map((p, i) => ({ id: String(i), label: `${i + 1}`, hint: `The path's pass number ${i + 1} over its mark: step ${p}` }))}
            onChange={(v) => set({ pass: Number(v) })}
            label="Which pass of the mark it joins on"
            size="sm"
            disabled={disabled}
          />
        </Line>
      ) : null}
    </div>
  );
}
