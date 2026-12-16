"use client";

import { useEffect, useState, type ReactNode } from "react";

/**
 * The controls the Setup, Map and Social views are built from, so that a
 * choice looks and works the same wherever it is made: every option on show,
 * one press to pick, and the pick saved as it is made.
 *
 * Colour is the theme's: the accent marks what is on or picked, and nothing
 * here relies on colour alone — a picked option is also heavier and lined.
 */

/** Small capitals over a value or beside a control. */
export const small = "font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft";

export const field =
  "w-full rounded border border-rule bg-paper px-2.5 py-2 text-[15px] leading-relaxed placeholder:text-ink-soft/60 focus:border-forest focus:outline-none";

/** A small press beside a row: Edit, Change, Details. */
export const mini =
  "inline-flex min-h-7 items-center rounded border border-rule/70 px-2 sign text-[12px] text-ink-soft transition-colors hover:border-forest hover:text-forest-deep disabled:opacity-50";
export const miniDanger =
  "inline-flex min-h-7 items-center rounded border border-rule/70 px-2 sign text-[12px] text-ink-soft transition-colors hover:border-danger hover:text-danger disabled:opacity-50";

/** One thing in a list, set apart from its neighbours. */
export const card = "rounded-md border border-rule/60 bg-panel-2/30";

/** A choice among several, as a pill: picked, or there to be picked. */
export const chip = (on: boolean) =>
  `inline-flex min-h-8 items-center rounded-full border px-2.5 text-[14px] leading-tight transition-colors disabled:opacity-50 ${
    on ? "border-forest bg-forest/20 font-medium text-forest-deep" : "border-rule/70 text-ink hover:border-forest hover:bg-forest/10"
  }`;

/** A few options side by side, one of them picked. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  size = "md",
  disabled = false,
}: {
  value: T | null;
  /** A label is a word as a rule; a sign — ∞ — may come styled. */
  options: { id: T; label: ReactNode; hint?: string }[];
  onChange: (v: T) => void;
  /** What is being chosen, for a screen reader. */
  label: string;
  size?: "sm" | "md";
  disabled?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="grid overflow-hidden rounded border border-rule/70 bg-paper"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((o, i) => {
        const on = value === o.id;
        return (
          <button
            key={o.id}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            title={o.hint}
            onClick={() => {
              if (!on) onChange(o.id);
            }}
            className={`${size === "sm" ? "min-h-8 px-1.5 text-[13.5px]" : "min-h-9 px-2 text-[14.5px]"} leading-tight transition-colors disabled:opacity-60 ${
              i ? "border-l border-rule/70" : ""
            } ${on ? "bg-forest/20 font-medium text-forest-deep shadow-[inset_0_-2px_0_var(--color-forest)]" : "text-ink-soft hover:bg-panel-2 hover:text-ink"}`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** On or off, said in a word beside the switch as well as by its colour. */
export function Switch({ on, onChange, label, disabled = false }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="group inline-flex items-center gap-2 disabled:opacity-50"
    >
      <span className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${on ? "border-forest bg-forest" : "border-rule bg-panel-2 group-hover:border-forest"}`}>
        <span className={`inline-block h-4 w-4 rounded-full transition-transform ${on ? "translate-x-[22px] bg-paper" : "translate-x-[3px] bg-ink-soft"}`} />
      </span>
      <span className={`sign w-7 text-left text-[13px] ${on ? "text-forest-deep" : "text-ink-soft"}`}>{on ? "On" : "Off"}</span>
    </button>
  );
}

/** A small whole number, one press up or down. */
export function Stepper({ value, min, max, onChange, label }: { value: number; min: number; max: number; onChange: (v: number) => void; label: string }) {
  const press = "h-9 w-9 text-[18px] leading-none text-ink-soft transition-colors hover:bg-panel-2 hover:text-ink disabled:opacity-40";
  return (
    <div role="group" aria-label={label} className="inline-flex items-center overflow-hidden rounded border border-rule/70 bg-paper">
      <button type="button" aria-label="One fewer" disabled={value <= min} onClick={() => onChange(Math.max(min, value - 1))} className={press}>
        −
      </button>
      <span aria-live="polite" className="min-w-[3rem] border-x border-rule/70 px-2 text-center font-mono text-[15px] leading-9 tabular-nums">
        {value}
      </span>
      <button type="button" aria-label="One more" disabled={value >= max} onClick={() => onChange(Math.min(max, value + 1))} className={press}>
        +
      </button>
    </div>
  );
}

/**
 * A press that undoes something: asks once more in place, and lets go of the
 * question by itself after a few seconds.
 */
export function Confirm({
  label,
  sure,
  onConfirm,
  disabled = false,
  title,
  className = miniDanger,
}: {
  label: string;
  /** The second press: "Remove it". */
  sure: string;
  onConfirm: () => void;
  disabled?: boolean;
  title?: string;
  className?: string;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 5_000);
    return () => clearTimeout(t);
  }, [armed]);
  if (!armed) {
    return (
      <button type="button" disabled={disabled} title={title} onClick={() => setArmed(true)} className={className}>
        {label}
      </button>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5">
      <button
        type="button"
        onClick={() => {
          setArmed(false);
          onConfirm();
        }}
        className="inline-flex min-h-7 items-center rounded border border-danger bg-danger/10 px-2 sign text-[12px] text-danger hover:bg-danger/20"
      >
        {sure}
      </button>
      <button type="button" onClick={() => setArmed(false)} className={mini}>
        Keep
      </button>
    </span>
  );
}

/** Whether the last choice has been kept. */
export type Saving = "saving" | "saved" | null;

export function SaveMark({ state }: { state: Saving }) {
  // Its room is kept when it has nothing to say, so the heading beside it does not shift.
  return (
    <span role="status" className={`sign inline-block min-w-[4.25rem] text-right text-[12.5px] ${state === "saved" ? "text-forest-deep" : "text-ink-soft"}`}>
      {state === "saving" ? "Saving…" : state === "saved" ? "✓ Saved" : ""}
    </span>
  );
}

/** A panel that stays shut until asked for, with its gist said on the shut lid. */
export function Fold({
  title,
  summary,
  tone = "default",
  defaultOpen = false,
  children,
}: {
  title: string;
  summary: ReactNode;
  tone?: "default" | "danger";
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="overflow-hidden rounded-md border border-rule/70 bg-panel">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-panel-2/60">
        <span className="min-w-0 flex-1">
          <span className="sign block text-[17px] leading-tight text-ink">{title}</span>
          <span className={`mt-0.5 block text-[13.5px] leading-snug ${tone === "danger" ? "text-danger" : "text-ink-soft"}`}>{summary}</span>
        </span>
        <span className={`${mini} shrink-0`}>{open ? "Hide" : "Show"}</span>
      </button>
      {open ? <div className="border-t border-rule/70 p-4">{children}</div> : null}
    </section>
  );
}
