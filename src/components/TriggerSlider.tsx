"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

/**
 * A Setup tile's gauge as a slider (since 2026-11-27): click and slide to
 * adjust, with the number still there to type.
 *
 * It draws what the gauge drew — where the switch acts hatched, the agent's
 * reading a dot — and the threshold, and a keep switch's stock to make up to,
 * are handles. Drag one; press the line and the nearer one comes there; or
 * focus one and step it with the arrow keys (Page Up and Down ten steps, Home
 * and End the ends). Nothing is saved while a handle moves — the tile shows
 * each step in its number boxes, lamp and words — and it saves once: on letting
 * go, or a moment after the last key. Escape, or a touch that turns into a
 * scroll, puts it back. The number boxes beside it stay, for an exact number.
 *
 * Shares (health, hunger, work speed) run straight from 0 to 100. Counts run
 * on a log line to 500, the most a keep switch makes up to, so one to five
 * salves get room beside fifty food, and a pile of food past 500 sits at the
 * end. A drag rounds counts to whole numbers below 100, to fives below 200 and
 * to tens above; a typed number lands anywhere.
 */

export type Field = "threshold" | "amount";

/** A switch's threshold, and a keep switch's stock to make up to. */
export interface Pair {
  threshold: number;
  amount?: number;
}

/** What the server keeps them to: the control route clamps every save to these. */
export const LIMITS = { threshold: { min: 1, max: 100 }, amount: { min: 1, max: 500 } } as const;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The pair as the engine reckons it: the stock a keep switch makes up to is
 * never under its threshold. Food fishes to one past it (`gap` 1); salves make
 * up to it at least (`gap` 0).
 */
export function steady(p: Pair, gap: number): Pair {
  return p.amount === undefined ? p : { threshold: p.threshold, amount: Math.max(p.amount, p.threshold + gap) };
}

/**
 * One number moved, and the other with it when it is passed: a threshold
 * raised past the stock lifts the stock, and a stock lowered past the
 * threshold lowers the threshold. What the handles show is what is saved.
 */
export function settle(base: Pair, field: Field, value: number, gap: number): Pair {
  if (field === "threshold" || base.amount === undefined) {
    const threshold = clamp(Math.round(value), LIMITS.threshold.min, LIMITS.threshold.max);
    return steady({ threshold, amount: base.amount }, gap);
  }
  const amount = clamp(Math.round(value), LIMITS.amount.min + gap, LIMITS.amount.max);
  return { threshold: Math.min(base.threshold, amount - gap), amount };
}

export type Scale = "share" | "count";

const COUNT_TOP = LIMITS.amount.max;
const LOG_TOP = Math.log1p(COUNT_TOP);

/** Where a value sits along the line, from 0 to 1. */
export function placeOf(scale: Scale, v: number): number {
  return clamp(scale === "share" ? v / 100 : Math.log1p(Math.max(0, v)) / LOG_TOP, 0, 1);
}

/** A count as a drag sets it. */
const roundCount = (v: number) => (v < 100 ? Math.round(v) : v < 200 ? Math.round(v / 5) * 5 : Math.round(v / 10) * 10);

/** The value at a point along the line, from 0 to 1. */
function valueAt(scale: Scale, p: number): number {
  const at = clamp(p, 0, 1);
  return scale === "share" ? Math.round(at * 100) : roundCount(Math.expm1(at * LOG_TOP));
}

/** One step on from a value: one on a share, and on a count the next value a drag can set. */
function stepFrom(scale: Scale, v: number, dir: 1 | -1): number {
  let n = v + dir;
  if (scale === "count") while (n > 0 && n < COUNT_TOP && roundCount(n) !== n) n += dir;
  return n;
}

/** How near a handle a press takes hold of it where it stands, rather than bringing it to the press. */
const GRAB_PX = 9;
/** How long after the last key a handle stepped by keys saves. */
const KEY_SAVE_MS = 700;

export interface Handle {
  field: Field;
  /** Where it stands as the tile shows it, mid-move included. */
  value: number;
  min: number;
  max: number;
  /** "Heal: below", for a screen reader. */
  label: string;
  /** "below 60%": said as it moves, and shown on hover. */
  text: string;
}

export function TriggerSlider({
  scale,
  fires,
  reading,
  handles,
  on,
  disabled,
  label,
  onMove,
  onCommit,
  onCancel,
}: {
  scale: Scale;
  /** Hunger acts at or above its threshold; the rest below it. */
  fires: "below" | "atOrAbove";
  /** The agent's reading now, or null when it is not known. */
  reading: number | null;
  /** The threshold, then a keep switch's stock. */
  handles: Handle[];
  /** The switch is on: drawn in colour, and the dot orange once past the trigger. */
  on: boolean;
  /** Someone else's agent: drawn, not moved. */
  disabled: boolean;
  /** The line in words, for a screen reader. */
  label: string;
  /** A handle moved: show it, save nothing yet. */
  onMove: (field: Field, value: number) => void;
  /** Let go, or the keys paused: save it. */
  onCommit: (field: Field, value: number) => void;
  /** Put back what is saved. */
  onCancel: () => void;
}) {
  const area = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLDivElement>(null);
  const knobs = useRef<(HTMLSpanElement | null)[]>([]);
  const drag = useRef<{ index: number; pointer: number; offset: number; last: number; moved: boolean } | null>(null);
  const keyed = useRef<{ field: Field; value: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const [held, setHeld] = useState<number | null>(null);

  // The key timer, and a tile closing, save through the newest onCommit, not
  // the one of the render that set them going.
  const latest = useRef(onCommit);
  useEffect(() => {
    latest.current = onCommit;
  });

  /** A handle stepped by keys and waiting to save: saved now. */
  const flushKeys = () => {
    const k = keyed.current;
    if (!k) return;
    clearTimeout(k.timer);
    keyed.current = null;
    latest.current(k.field, k.value);
  };
  // Leaving the tab with a step still waiting keeps the step.
  useEffect(
    () => () => {
      const k = keyed.current;
      if (!k) return;
      clearTimeout(k.timer);
      keyed.current = null;
      latest.current(k.field, k.value);
    },
    [],
  );

  const measure = () => {
    const r = line.current?.getBoundingClientRect();
    return r && r.width > 0 ? r : null;
  };

  const moveTo = (clientX: number) => {
    const d = drag.current;
    const r = measure();
    if (!d || !r) return;
    const h = handles[d.index];
    const v = clamp(valueAt(scale, (clientX - r.left - d.offset) / r.width), h.min, h.max);
    if (v === d.last) return;
    d.last = v;
    d.moved = true;
    onMove(h.field, v);
  };

  /** A drag over: saved, or put back. A press that moved nothing does neither. */
  const end = (keep: boolean) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setHeld(null);
    if (!d.moved) return;
    if (keep) onCommit(handles[d.index].field, d.last);
    else onCancel();
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0 || drag.current) return;
    const r = measure();
    if (!r) return;
    flushKeys();
    const x = e.clientX - r.left;
    const xs = handles.map((h) => placeOf(scale, h.value) * r.width);
    let index = 0;
    if (xs.length > 1) {
      const d0 = Math.abs(x - xs[0]);
      const d1 = Math.abs(x - xs[1]);
      // Where the two meet, the side pressed: the left takes the threshold, the right the stock.
      index = Math.abs(d0 - d1) < 1 ? (x < xs[0] ? 0 : 1) : d0 < d1 ? 0 : 1;
    }
    const near = Math.abs(x - xs[index]) <= GRAB_PX;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Not a live pointer: the drag still follows it inside the line.
    }
    knobs.current[index]?.focus({ preventScroll: true });
    drag.current = { index, pointer: e.pointerId, offset: near ? x - xs[index] : 0, last: handles[index].value, moved: false };
    setHeld(index);
    if (!near) moveTo(e.clientX);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer === e.pointerId) moveTo(e.clientX);
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer === e.pointerId) end(true);
  };
  // A touch the browser took for a scroll, or capture lost: nothing changes.
  const onPointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer === e.pointerId) end(false);
  };

  const onKeyDown = (index: number) => (e: KeyboardEvent<HTMLSpanElement>) => {
    if (e.key === "Escape") {
      const d = drag.current;
      if (d) {
        end(false);
        if (area.current?.hasPointerCapture(d.pointer)) area.current.releasePointerCapture(d.pointer);
      } else if (keyed.current) {
        clearTimeout(keyed.current.timer);
        keyed.current = null;
        onCancel();
      } else return;
      e.preventDefault();
      return;
    }
    if (e.key === "Enter") {
      if (keyed.current) {
        e.preventDefault();
        flushKeys();
      }
      return;
    }
    const h = handles[index];
    let v: number;
    switch (e.key) {
      case "ArrowRight":
      case "ArrowUp":
        v = stepFrom(scale, h.value, 1);
        break;
      case "ArrowLeft":
      case "ArrowDown":
        v = stepFrom(scale, h.value, -1);
        break;
      case "PageUp":
      case "PageDown": {
        const dir = e.key === "PageUp" ? 1 : -1;
        v = h.value;
        for (let i = 0; i < 10; i++) v = stepFrom(scale, v, dir);
        break;
      }
      case "Home":
        v = h.min;
        break;
      case "End":
        v = h.max;
        break;
      default:
        return;
    }
    e.preventDefault();
    if (drag.current) return;
    v = clamp(v, h.min, h.max);
    if (v === h.value) return;
    if (keyed.current && keyed.current.field !== h.field) flushKeys();
    onMove(h.field, v);
    if (keyed.current) clearTimeout(keyed.current.timer);
    const field = h.field;
    const value = v;
    keyed.current = {
      field,
      value,
      timer: setTimeout(() => {
        keyed.current = null;
        latest.current(field, value);
      }, KEY_SAVE_MS),
    };
  };

  const tick = placeOf(scale, handles[0].value) * 100;
  const zone = fires === "below" ? { left: 0, width: tick } : { left: tick, width: 100 - tick };
  const due = reading !== null && (fires === "below" ? reading < handles[0].value : reading >= handles[0].value);
  const hatch = on ? "var(--color-amber)" : "var(--color-ink-soft)";
  // It glides to where a press or a key puts it, and follows a held pointer exactly.
  const glide = held === null ? "ease-out motion-reduce:transition-none" : "";

  return (
    <div
      ref={area}
      role={disabled ? "img" : "group"}
      aria-label={label}
      onPointerDown={disabled ? undefined : onPointerDown}
      onPointerMove={disabled ? undefined : onPointerMove}
      onPointerUp={disabled ? undefined : onPointerUp}
      onPointerCancel={disabled ? undefined : onPointerCancel}
      onLostPointerCapture={disabled ? undefined : onPointerCancel}
      // Taller than it looks, so a press near the line still lands: the margins give the room back.
      // Isolated, so the handles' and dot's layers stay inside it — not over the sticky tab bar.
      className={`relative isolate -my-1.5 select-none py-1.5 ${disabled ? "" : `touch-pan-y ${held === null ? "cursor-pointer" : "cursor-grabbing"}`}`}
    >
      <div ref={line} className="relative h-3">
        <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden rounded-full bg-ink/10">
          <div
            className={`absolute inset-y-0 ${held === null ? "transition-[left,width]" : ""} ${glide}`}
            style={{
              left: `${zone.left}%`,
              width: `${zone.width}%`,
              backgroundImage: `repeating-linear-gradient(135deg, color-mix(in srgb, ${hatch} 55%, transparent) 0 2px, transparent 2px 5px)`,
            }}
          />
        </div>
        {handles.map((h, i) => {
          // The threshold a solid bar, the stock to make up to a hollow one.
          const look = i > 0 ? "h-3.5 w-1.5 border-[1.5px] border-ink-soft bg-panel" : `h-4 w-1.5 border border-panel ${on ? "bg-forest" : "bg-ink-soft"}`;
          const feel = disabled
            ? ""
            : `focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-forest/60 focus-visible:ring-offset-1 focus-visible:ring-offset-panel ${
                held === i ? "scale-125 cursor-grabbing" : "cursor-grab hover:scale-125"
              }`;
          const slider = disabled
            ? { "aria-hidden": true as const }
            : {
                role: "slider",
                tabIndex: 0,
                "aria-label": h.label,
                "aria-valuemin": h.min,
                "aria-valuemax": h.max,
                "aria-valuenow": h.value,
                "aria-valuetext": h.text,
                "aria-orientation": "horizontal" as const,
                title: h.text,
                onKeyDown: onKeyDown(i),
                onBlur: flushKeys,
              };
          return (
            <span
              key={h.field}
              ref={(el) => {
                knobs.current[i] = el;
              }}
              {...slider}
              className={`absolute top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-full ${look} ${feel} ${
                held === null ? "transition-[left,scale]" : "transition-[scale]"
              } ${glide}`}
              style={{ left: `${placeOf(scale, h.value) * 100}%` }}
            />
          );
        })}
        {/* Over the handles, and let through to them: where the agent stands stays in sight. */}
        {reading !== null ? (
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute top-1/2 z-20 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-panel ${
              due && on ? "bg-amber" : on ? "bg-ink" : "bg-ink-soft"
            }`}
            style={{ left: `${placeOf(scale, reading) * 100}%` }}
          />
        ) : null}
      </div>
    </div>
  );
}
