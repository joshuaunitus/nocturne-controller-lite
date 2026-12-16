"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { dotFor, healthPct, type StatusAgent } from "./agentStatus";
import { LineBadge } from "./primitives";

/**
 * Our agents along the top of an agent's page, a tab each in the roster's
 * order. As many as the row holds are shown; the rest wait behind a "+N" at
 * its end, which opens to a list of them with what each is doing, and which
 * wears the lowest health among them when it is low, so a hurt agent never
 * goes unseen. The agent on the page always has its tab in view: one that
 * would fall past the edge takes the row's last place. `[` and `]` step
 * through every agent, in view or not (AgentDesk).
 *
 * What fits is measured rather than guessed: every tab is drawn once more out
 * of sight at its own width, and the row takes as many as its width allows,
 * so it holds ten agents or forty, on a phone or a wide screen.
 */

/** Health under this share is called out, on a tab and on the "+N". */
const LOW_HEALTH = 40;
/** A list behind the "+N" longer than this gets a box to find a name in. */
const FIND_FROM = 8;
/** Width kept spare at the row's end, so a pixel's rounding never tips a tab out and back. */
const SLACK = 2;

/** The lowest health among the agents out of sight, as the "+N" wears it, and who is hurt, for its label. */
type Alarm = { text: string; why: string };

interface Metrics {
  /** The row's width after "All": the tabs, and the "+N" when some do not fit. */
  room: number;
  /** The gap between two tabs. */
  gap: number;
  /** Each tab's width, by agent id. */
  tabs: Record<string, number>;
  /** The "+N" at its widest: bare, and with the low health it can wear. */
  more: { plain: number; hurt: number };
  /** The `[` `]` hint, shown at the row's end when every tab fits with room to spare. */
  hint: number;
}

/** Health as a share when it is low enough to call out, else null. */
function lowHealth(a: StatusAgent): number | null {
  const pct = healthPct(a);
  return pct !== null && pct < LOW_HEALTH ? pct : null;
}

/** The worst among the agents out of sight: the lowest health, when any is low enough to call out. */
function alarmOf(list: StatusAgent[]): Alarm | null {
  const hurt = list
    .map((a) => ({ name: a.name, pct: lowHealth(a) }))
    .filter((h): h is { name: string; pct: number } => h.pct !== null)
    .sort((x, y) => x.pct - y.pct);
  if (!hurt.length) return null;
  return { text: `${hurt[0].pct}%`, why: hurt.map((h) => `${h.name} at ${h.pct}% health`).join(", ") };
}

/**
 * The agents with a tab in the row, and those behind the "+N": as many as fit
 * in order, with the agent on the page always among them. When all fit there
 * is no "+N", and the hint has a place if room is left.
 */
function fitRow(agents: StatusAgent[], current: string, m: Metrics): { shown: StatusAgent[]; hidden: StatusAgent[]; hint: boolean } {
  const width = (list: StatusAgent[]) =>
    list.reduce((sum, a) => sum + (m.tabs[a.id] ?? 0), 0) + m.gap * Math.max(0, list.length - 1);
  const room = m.room - SLACK;
  const whole = width(agents);
  if (whole <= room) return { shown: agents, hidden: [], hint: whole + m.hint <= room };
  const at = agents.findIndex((a) => a.id === current);
  for (let k = agents.length - 1; k >= 1; k--) {
    const shown = at < k ? agents.slice(0, k) : [...agents.slice(0, k - 1), agents[at]];
    const hidden = agents.filter((a) => !shown.includes(a));
    if (width(shown) + m.more[alarmOf(hidden) ? "hurt" : "plain"] <= room) return { shown, hidden, hint: false };
  }
  const only = agents[Math.max(0, at)];
  return { shown: [only], hidden: agents.filter((a) => a !== only), hint: false };
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.5;

function sameMetrics(a: Metrics, b: Metrics): boolean {
  const ids = Object.keys(a.tabs);
  return (
    near(a.room, b.room) &&
    near(a.gap, b.gap) &&
    near(a.hint, b.hint) &&
    near(a.more.plain, b.more.plain) &&
    near(a.more.hurt, b.more.hurt) &&
    ids.length === Object.keys(b.tabs).length &&
    ids.every((id) => id in b.tabs && near(a.tabs[id], b.tabs[id]))
  );
}

export function AgentTabs({
  agents,
  current,
  onPick,
}: {
  agents: StatusAgent[];
  current: string;
  onPick: (id: string) => void;
}) {
  const navRef = useRef<HTMLElement>(null);
  const allRef = useRef<HTMLAnchorElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [open, setOpen] = useState(false);

  const measure = useCallback(() => {
    const nav = navRef.current;
    const all = allRef.current;
    const box = measureRef.current;
    if (!nav || !all || !box) return;
    const next: Metrics = {
      room: nav.clientWidth - all.getBoundingClientRect().width,
      gap: parseFloat(getComputedStyle(box).columnGap) || 0,
      tabs: {},
      more: { plain: 0, hurt: 0 },
      hint: 0,
    };
    for (const el of Array.from(box.children) as HTMLElement[]) {
      const width = el.getBoundingClientRect().width;
      const { tab, more, hint } = el.dataset;
      if (tab) next.tabs[tab] = width;
      else if (more === "plain" || more === "hurt") next.more[more] = width;
      else if (hint !== undefined) next.hint = width;
    }
    setMetrics((prev) => (prev && sameMetrics(prev, next) ? prev : next));
  }, []);

  // Measured again when the row's width changes, and when the tabs' own do, as a font arrives…
  useLayoutEffect(() => {
    const ro = new ResizeObserver(measure);
    if (navRef.current) ro.observe(navRef.current);
    if (measureRef.current) ro.observe(measureRef.current);
    return () => ro.disconnect();
  }, [measure]);
  // …and whenever what a tab says changes, which can leave all of them together as wide as before.
  const said = agents.map((a) => `${a.id}\t${a.name}\t${a.district ?? ""}\t${dotFor(a).glyph}\t${lowHealth(a) ?? ""}`).join("\n");
  useLayoutEffect(measure, [said, measure]);

  // Until measured — the page as the server drew it — every tab, the row clipping what will not fit.
  const row = metrics ? fitRow(agents, current, metrics) : { shown: agents, hidden: [] as StatusAgent[], hint: false };
  const alarm = alarmOf(row.hidden);
  const showPanel = open && row.hidden.length > 0;

  // The list closes on a press anywhere else, or Escape; and stays shut once everyone fits.
  useEffect(() => {
    if (!row.hidden.length) setOpen(false);
  }, [row.hidden.length]);
  useEffect(() => {
    if (!showPanel) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!panelRef.current?.contains(t) && !moreRef.current?.contains(t)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      moreRef.current?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [showPanel]);

  const pick = (id: string) => {
    setOpen(false);
    onPick(id);
  };

  return (
    // Under the top bar, so both stay in view as the page scrolls.
    <div className="sticky top-[var(--appbar-h)] z-20 border-b border-rule/70 bg-panel-2/95 backdrop-blur">
      {/* The window's whole width, as the bar above it, so as many agents as can fit do. */}
      <div className="flex h-[var(--agenttabs-h)] items-center px-3 sm:px-6">
        <nav ref={navRef} aria-label="Agents" className="relative flex h-full min-w-0 flex-1 items-stretch">
          <Link
            ref={allRef}
            href="/agents"
            title="Our agents, a card each"
            className="sign flex shrink-0 items-center pr-3 text-[15px] text-ink-soft hover:text-ink"
          >
            All
          </Link>
          <div className="flex min-w-0 items-stretch gap-0.5 overflow-hidden">
            {row.shown.map((a) => (
              <Tab key={a.id} agent={a} on={a.id === current} onPick={onPick} />
            ))}
          </div>
          {row.hidden.length ? (
            <More
              count={row.hidden.length}
              alarm={alarm}
              names={row.hidden.map((a) => a.name).join(", ")}
              open={showPanel}
              buttonRef={moreRef}
              panelId={panelId}
              onToggle={() => setOpen((o) => !o)}
            />
          ) : row.hint ? (
            <Hint />
          ) : null}
          {showPanel ? (
            <MorePanel
              id={panelId}
              panelRef={panelRef}
              agents={row.hidden}
              total={agents.length}
              onPick={pick}
              onClose={() => {
                setOpen(false);
                moreRef.current?.focus();
              }}
            />
          ) : null}
          {/* Every tab again, out of sight at its own width: what the row is fitted from. */}
          <div aria-hidden="true" inert className="pointer-events-none invisible absolute left-0 top-0 h-0 w-0 overflow-hidden">
            <div ref={measureRef} className="flex w-max items-stretch gap-0.5">
              {agents.map((a) => (
                <Tab key={a.id} agent={a} on={false} measure />
              ))}
              <More count={agents.length} alarm={null} measure="plain" />
              <More count={agents.length} alarm={{ text: `${LOW_HEALTH - 1}%`, why: "" }} measure="hurt" />
              <Hint measure />
            </div>
          </div>
        </nav>
      </div>
    </div>
  );
}

/** One agent's tab: its district's badge, its name, what it is doing, and its health when low. */
function Tab({
  agent: a,
  on,
  onPick,
  measure = false,
}: {
  agent: StatusAgent;
  on: boolean;
  onPick?: (id: string) => void;
  /** The unseen copy the row is measured from. */
  measure?: boolean;
}) {
  const dot = dotFor(a);
  const pct = healthPct(a);
  const low = lowHealth(a);
  return (
    <button
      type="button"
      data-tab={measure ? a.id : undefined}
      tabIndex={measure ? -1 : undefined}
      onClick={onPick ? () => onPick(a.id) : undefined}
      aria-current={on ? "page" : undefined}
      title={
        measure
          ? undefined
          : [a.name, a.place, dot.label, pct !== null ? `health ${a.health}/${a.maxHealth}` : ""].filter(Boolean).join(" · ")
      }
      className={`sign flex shrink-0 items-center gap-1.5 border-b-[3px] px-2.5 pt-[3px] text-[15px] transition-colors ${
        on ? "border-forest bg-panel text-ink" : "border-transparent text-ink-soft hover:text-ink"
      }`}
    >
      <LineBadge district={a.district} />
      {a.name}
      <span aria-hidden="true" className={`text-[11px] ${dot.className}`}>
        {dot.glyph}
      </span>
      {low !== null ? <span className="font-mono text-[11px] tracking-normal text-danger">{low}%</span> : null}
    </button>
  );
}

/** The "+N" at the row's end: how many more, and the lowest health among them when it is low. */
function More({
  count,
  alarm,
  names,
  open = false,
  buttonRef,
  panelId,
  onToggle,
  measure,
}: {
  count: number;
  alarm: Alarm | null;
  names?: string;
  open?: boolean;
  buttonRef?: RefObject<HTMLButtonElement | null>;
  panelId?: string;
  onToggle?: () => void;
  /** The unseen copy the row is measured from, and which of its widths it gives. */
  measure?: "plain" | "hurt";
}) {
  const label = `${count} more agent${count === 1 ? "" : "s"}${names ? `: ${names}` : ""}${alarm?.why ? `. ${alarm.why}` : ""}`;
  return (
    <span data-more={measure} className="flex shrink-0 items-stretch pl-0.5">
      <button
        ref={buttonRef}
        type="button"
        tabIndex={measure ? -1 : undefined}
        onClick={onToggle}
        aria-expanded={measure ? undefined : open}
        aria-controls={open ? panelId : undefined}
        aria-label={measure ? undefined : label}
        title={measure ? undefined : label}
        className={`sign flex items-center gap-1.5 border-b-[3px] px-2.5 pt-[3px] text-[15px] transition-colors ${
          open ? "border-rule bg-panel text-ink" : "border-transparent text-ink-soft hover:text-ink"
        }`}
      >
        {alarm ? (
          <span aria-hidden="true" className="font-mono text-[11px] tracking-normal text-danger">
            {alarm.text}
          </span>
        ) : null}
        +{count}
        <svg
          viewBox="0 0 12 12"
          width="10"
          height="10"
          aria-hidden="true"
          className={`transition-transform ${open ? "rotate-180" : ""}`}
        >
          <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </span>
  );
}

function Key({ children }: { children: string }) {
  return <kbd className="rounded-[3px] border border-b-2 border-rule px-1.5 text-ink">{children}</kbd>;
}

/** The keys that step along the agents, at the row's end when there is room for them. */
function Hint({ measure = false }: { measure?: boolean }) {
  return (
    <span
      aria-hidden="true"
      data-hint={measure ? "" : undefined}
      className={`shrink-0 items-center gap-1 pl-3 font-mono text-[11px] text-ink-soft ${measure ? "flex" : "ml-auto hidden sm:flex"}`}
    >
      <Key>[</Key>
      <Key>]</Key>
      to switch
    </span>
  );
}

/** The agents behind the "+N", each with where it is and what it is doing; a box to find one when there are many. */
function MorePanel({
  id,
  panelRef,
  agents,
  total,
  onPick,
  onClose,
}: {
  id: string;
  panelRef: RefObject<HTMLDivElement | null>;
  agents: StatusAgent[];
  total: number;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const [find, setFind] = useState("");
  const listRef = useRef<HTMLUListElement>(null);
  const q = find.trim().toLowerCase();
  const list = q
    ? agents.filter((a) => [a.name, a.place, a.district, dotFor(a).label].some((s) => s?.toLowerCase().includes(q)))
    : agents;

  // Opened: the keys go to the find box, or else to the first agent.
  useEffect(() => {
    panelRef.current?.querySelector<HTMLElement>("input, [data-pick]")?.focus();
  }, [panelRef]);

  // Up and down through the agents; up from the first goes back to the find box.
  const step = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const items = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-pick]") ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "ArrowDown"
        ? items[Math.min(items.length - 1, at + 1)]
        : at > 0
          ? items[at - 1]
          : panelRef.current?.querySelector<HTMLElement>("input");
    if (!next) return;
    e.preventDefault();
    next.focus();
  };

  return (
    <div
      ref={panelRef}
      id={id}
      onKeyDown={step}
      className="absolute right-0 top-full z-40 mt-1.5 w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-md border border-rule bg-panel text-left shadow-[0_12px_40px_rgba(0,0,0,0.35)]"
    >
      <div className="flex items-baseline justify-between gap-2 px-3.5 pt-3">
        <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-ink-soft">
          {agents.length} more of {total}
        </p>
        <button type="button" onClick={onClose} className="font-mono text-[10px] uppercase tracking-wider text-ink-soft hover:text-ink">
          Close
        </button>
      </div>
      {agents.length > FIND_FROM ? (
        <div className="px-3.5 pt-2">
          <input
            type="search"
            value={find}
            onChange={(e) => setFind(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && list[0]) {
                e.preventDefault();
                onPick(list[0].id);
              }
            }}
            placeholder="Find an agent, a place, a job"
            aria-label="Find an agent by name, place or what it is doing"
            className="h-9 w-full rounded border border-rule bg-paper px-2.5 text-[13px] text-ink placeholder:text-ink-soft focus:border-forest focus:outline-none"
          />
        </div>
      ) : null}
      <ul ref={listRef} className="mt-1.5 max-h-[min(26rem,calc(100dvh-var(--appbar-h)-var(--agenttabs-h)-8rem))] overflow-y-auto pb-1.5">
        {list.map((a) => (
          <li key={a.id}>
            <AgentRow agent={a} onPick={onPick} />
          </li>
        ))}
        {!list.length ? <li className="px-3.5 py-2 text-[13px] italic text-ink-soft">No agent matches that.</li> : null}
      </ul>
      <p className="hidden items-center gap-1 border-t border-rule/70 px-3.5 py-2 font-mono text-[11px] text-ink-soft sm:flex">
        <Key>[</Key>
        <Key>]</Key>
        step through all {total}, these too
      </p>
    </div>
  );
}

function AgentRow({ agent: a, onPick }: { agent: StatusAgent; onPick: (id: string) => void }) {
  const dot = dotFor(a);
  const pct = healthPct(a);
  const low = lowHealth(a) !== null;
  const doing = [dot.label, a.place].filter(Boolean).join(" · ");
  return (
    <button
      type="button"
      data-pick
      onClick={() => onPick(a.id)}
      className="flex w-full items-center gap-3 px-3.5 py-2 text-left transition-colors hover:bg-panel-2 focus-visible:bg-panel-2 focus-visible:outline-none"
    >
      <LineBadge district={a.district} size={24} />
      <span className="min-w-0 flex-1">
        <span className="sign block text-[15px] leading-tight text-ink">{a.name}</span>
        <span className="flex min-w-0 items-baseline gap-1.5 text-[12px] leading-snug text-ink-soft">
          <span aria-hidden="true" className={`shrink-0 text-[11px] ${dot.className}`}>
            {dot.glyph}
          </span>
          <span className="truncate">{doing || "Waiting for the live feed"}</span>
        </span>
      </span>
      {pct !== null ? (
        <span className={`shrink-0 font-mono text-[11px] ${low ? "text-danger" : "text-ink-soft"}`}>{pct}%</span>
      ) : null}
    </button>
  );
}
