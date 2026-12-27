import type { ReactNode } from "react";
import type { RunBy } from "@/lib/mcity/directory";
import { itemSheetUrl, type ItemIcon } from "@/lib/mcity/item-icons";
import { lineOf } from "@/lib/lines";

export function Panel({
  title,
  subtitle,
  right,
  children,
  className = "",
  bodyClassName = "",
  wrapSubtitle = false,
}: {
  title: string;
  subtitle?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  /** For a panel that has to fill a row and scroll inside it. */
  bodyClassName?: string;
  /** Let a long subtitle run onto a second line rather than be cut short. */
  wrapSubtitle?: boolean;
}) {
  return (
    <section
      className={`overflow-hidden rounded-md border border-rule/70 bg-panel ${className}`}
    >
      <header className="flex items-center justify-between gap-3 border-b border-rule/70 px-4 py-2.5">
        <div className="min-w-0">
          <h2 className="sign text-[17px] leading-tight text-ink">
            {title}
          </h2>
          {subtitle ? (
            <p className={`mt-0.5 text-ink-soft ${wrapSubtitle ? "text-[13.5px] leading-snug" : "truncate text-[12.5px]"}`}>{subtitle}</p>
          ) : null}
        </div>
        {right ? <div className="shrink-0 text-[12px] text-ink-soft">{right}</div> : null}
      </header>
      <div className={`p-4 ${bodyClassName}`}>{children}</div>
    </section>
  );
}

export function Meter({
  value,
  max,
  tone = "forest",
}: {
  value: number;
  max: number;
  tone?: "forest" | "amber" | "danger";
}) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  // A healthy reading is plain ink; colour is kept for one that needs a look.
  const bar = { forest: "bg-ink", amber: "bg-amber", danger: "bg-danger" }[tone];
  return (
    <div
      className="h-1.5 w-full overflow-hidden rounded-full bg-ink/10"
      role="progressbar"
      aria-valuenow={Math.round(pct)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div className={`h-full ${bar} transition-[width] duration-500`} style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Pill({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "good" | "warn" | "danger" | "muted";
}) {
  const cls = {
    neutral: "border-rule text-ink-soft",
    good: "border-forest text-forest-deep",
    warn: "border-amber/70 text-amber",
    danger: "border-danger/70 text-danger",
    muted: "border-rule/60 text-ink-soft/80",
  }[tone];
  return (
    <span
      className={`sign inline-flex items-center rounded-[3px] border px-1.5 py-px text-[11.5px] leading-[1.35] tracking-[0.1em] ${cls}`}
    >
      {children}
    </span>
  );
}

/** Who runs an agent, in a word. */
export const RUN_BY_LABEL: Record<RunBy, string> = { you: "You", owner: "Self-hosted", city: "City" };
const RUN_BY_TITLE: Record<RunBy, string> = {
  you: "Run by you: this server holds its key",
  owner: "Self-hosted: run by its owner's own controller",
  city: "City-hosted: run by the city's own AI",
};

/**
 * Who runs an agent — you, its owner, or the city — as a tag with a colour
 * each, so a glance down a list tells them apart: yours in gold, self-hosted
 * in blue, and the city's, which are most of the city, quiet. Filled rather
 * than outlined, so it never reads as a button beside the ones that are.
 */
export function RunByTag({ runBy, size = "sm" }: { runBy: RunBy; size?: "sm" | "lg" }) {
  const tone = {
    you: "bg-forest/15 text-forest-deep",
    owner: "bg-water/15 text-water",
    city: "bg-ink-soft/10 text-ink-soft",
  }[runBy];
  const dot = { you: "bg-forest", owner: "bg-water", city: "bg-ink-soft/70" }[runBy];
  return (
    <span
      title={RUN_BY_TITLE[runBy]}
      className={`sign inline-flex shrink-0 items-center whitespace-nowrap rounded-[3px] tracking-[0.1em] ${tone} ${
        size === "lg" ? "h-9 gap-2 px-3 text-[13px]" : "gap-1.5 px-1.5 py-px text-[11.5px] leading-[1.35]"
      }`}
    >
      <span aria-hidden="true" className={`shrink-0 rounded-full ${dot} ${size === "lg" ? "size-2" : "size-1.5"}`} />
      {RUN_BY_LABEL[runBy]}
    </span>
  );
}

/**
 * A compact armed/off switch for one automation rule. Lives next to whatever
 * the rule watches — the hunger gauge, the Work tile — rather than in a panel
 * of its own.
 */
export function AutoSwitch({
  on,
  title,
  onToggle,
  label = "auto",
}: {
  on: boolean;
  title: string;
  onToggle: () => void;
  /** What the pill says; "auto" unless a gauge carries more than one switch. */
  label?: string;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        // Often sits inside a clickable tile; the switch is not that click.
        e.stopPropagation();
        onToggle();
      }}
      title={title}
      aria-pressed={on}
      className={`sign rounded-full border px-2 py-px text-[11px] leading-[1.5] tracking-[0.1em] transition-colors ${
        on
          ? "border-forest bg-forest font-bold text-paper"
          : "border-rule text-ink-soft/80 hover:border-forest hover:text-forest-deep"
      }`}
    >
      {label}
    </button>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-4 text-center text-[13px] text-ink-soft">{children}</p>;
}

/** The one-line result of the last thing you pressed. */
export function NoteBanner({
  note,
}: {
  note: { tone: "good" | "warn" | "danger"; text: string } | null;
}) {
  if (!note) return null;
  return (
    <p
      className={`rounded-r border-l-4 bg-panel-2 px-3 py-2 text-[13px] ${
        note.tone === "danger"
          ? "border-danger text-danger"
          : note.tone === "warn"
            ? "border-amber text-amber"
            : "border-forest text-ink"
      }`}
    >
      {note.text}
    </p>
  );
}

/**
 * One item's picture, from the game's own item sheets — loaded from
 * midnight.city, never carried in this repository. See item-icons.ts for how
 * the frame is found.
 */
export function SpriteIcon({ icon, size = 18 }: { icon: ItemIcon; size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block shrink-0 align-[-0.2em]"
      style={{
        width: size,
        height: size,
        backgroundImage: `url(${itemSheetUrl(icon.sheet)})`,
        backgroundSize: `${size * 8}px ${size * 8}px`,
        backgroundPosition: `-${icon.col * size}px -${icon.row * size}px`,
        imageRendering: "pixelated",
      }}
    />
  );
}

/** The API publishes no appearance data, so identity is drawn, not fetched. */
const MONOGRAM_TONES = [
  "bg-forest/20 text-forest-deep",
  "bg-bark/20 text-bark",
  "bg-amber/20 text-amber",
  "bg-danger/15 text-danger",
  "bg-forest-deep/15 text-forest-deep",
];

export function Monogram({ name, id, size = 36 }: { name: string; id: string; size?: number }) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  const tone = MONOGRAM_TONES[h % MONOGRAM_TONES.length];

  return (
    <span
      aria-hidden
      style={{ width: size, height: size }}
      className={`flex shrink-0 items-center justify-center rounded font-mono uppercase ${size < 30 ? "text-[11px]" : "text-[13px]"} ${tone}`}
    >
      {name.slice(0, 1)}
    </span>
  );
}

/**
 * A district's badge: its line's colour and letter, as a transit map marks a
 * station. Sized for a tab (18), a row (26) or a page heading (64).
 */
export function LineBadge({
  district,
  size = 18,
  title,
}: {
  district: string | null | undefined;
  size?: number;
  /** Said on hover; the district's name unless given. */
  title?: string;
}) {
  const line = lineOf(district);
  return (
    <span
      aria-hidden="true"
      title={title ?? district ?? undefined}
      className="inline-flex shrink-0 items-center justify-center rounded-full font-cond font-bold leading-none text-[#0f1216]"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.58), background: line.color }}
    >
      {line.letter}
    </span>
  );
}

/**
 * Why a press is not offered, said under it rather than left to a hover —
 * which a touch screen never gets.
 */
export function BlockedReason({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <p className={`mt-1 flex gap-1.5 text-[13px] leading-snug text-amber ${className}`}>
      <span aria-hidden="true">⚠</span>
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/**
 * Said once at the top of a tab whose presses all wait on control, so a row
 * of dark buttons is never a mystery. Quiet once the agent is held.
 */
export function ControlNotice({ armed, canControl, waiting = false }: { armed: boolean; canControl: boolean; waiting?: boolean }) {
  if (armed) return null;
  return (
    <p className="flex items-start gap-2 rounded-r border-l-4 border-amber bg-panel-2 px-3.5 py-2.5 text-[14px]">
      <span aria-hidden="true" className="text-amber">⚠</span>
      <span>
        {waiting
          ? "The game has let go of this agent and gives no control of it just now. It is asked for again until it does; its switches and orders are kept."
          : canControl
          ? "Not under your control, so these presses are dark. Take control, beside its name, to use them."
          : "Watch only: this server holds no key for this agent, so nothing here can be pressed."}
      </span>
    </p>
  );
}
