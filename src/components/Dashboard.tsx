"use client";

import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { AgentSnapshot, ResolvedSkill } from "@/lib/mcity/snapshot";
import { AutoSwitch, Empty, LineBadge, Meter, Panel, Pill, RunByTag } from "./primitives";
import { SkillLevels } from "./SkillLevels";
import { Control } from "./Control";
import { Crafting } from "./Crafting";
import { Trade } from "./Trade";
import { QuestsPanel } from "./Quests";
import { AgentStandings } from "./Standings";
import { AgentMap } from "./map/AgentMap";
import { SocialTab } from "./SocialTab";
import { Inventory, type BagAsk } from "./Inventory";
import { ART_ORIGIN } from "@/lib/mcity/item-icons";
import { HoskyTalk } from "./HoskyTalk";
import { HistoryTab } from "./HistoryTab";
import { AgentControls } from "./AgentControls";
import { RULE_LABEL, SetupTab } from "./SetupTab";
import { LogsTab } from "./LogsTab";
import { formatAgo } from "@/lib/mcity/time";
import { readJson } from "@/lib/http";
import type { BookAsk, TradeAsk } from "./trade/bits";

const TABS = [
  "Controller",
  "Trade",
  "Inventory",
  "Crafting",
  "Map",
  "Social",
  "Progress",
  "History",
  "Setup",
] as const;
export type DashboardTab = (typeof TABS)[number];

/** Tabs that became part of another; an old link still lands in the right place. */
const FOLDED_INTO: Record<string, DashboardTab> = {
  skills: "Progress",
  rankings: "Progress",
  logs: "History",
  settings: "Setup",
};

/** A tab named in an address — `?tab=setup` — or null when it names none. */
export const tabFromParam = (value: string | null | undefined): DashboardTab | null => {
  const asked = value?.trim().toLowerCase() ?? "";
  return FOLDED_INTO[asked] ?? TABS.find((t) => t.toLowerCase() === asked) ?? null;
};

const POLL_MS = 6000;

export function Dashboard({
  agentId,
  initial,
  tab,
  onTab: setTab,
  onSnapshot,
  district,
  watchOnly = false,
  ours,
  onOurs,
}: {
  agentId: string;
  initial: AgentSnapshot;
  /** The tab shown, held by the page around this, so switching agents keeps it. */
  tab: DashboardTab;
  onTab: (tab: DashboardTab) => void;
  /** Each fresh read, so a switch back to this agent can show it at once. */
  onSnapshot?: (agentId: string, snap: AgentSnapshot) => void;
  /** The district it is in, from the roster, for the line badge by its name. */
  district?: string | null;
  /** Not one of ours: this server holds no key for it, so its page is read only. */
  watchOnly?: boolean;
  /** Every agent this server holds a key for (the roster): the Trade tab keeps moves between them apart from trades. */
  ours?: { id: string; name: string }[];
  /** One of ours opened in place, keeping the tab. */
  onOurs?: (id: string) => void;
}) {
  const [snap, setSnap] = useState<AgentSnapshot>(initial);
  // Who the Pad asked to open a chat with, until Social has done it.
  const [chatWith, setChatWith] = useState<string | null>(null);
  const openChat = useCallback(
    (partnerId: string) => {
      setChatWith(partnerId);
      setTab("Social");
    },
    [setTab],
  );
  const chatOpened = useCallback(() => setChatWith(null), []);
  // A recipe or a material the Inventory or Trade tab asked the recipe book to
  // open, until it has; and an item the recipe book asked the Trade tab to
  // show, sell or buy, until it has. Each carries the way back.
  const [bookAsk, setBookAsk] = useState<BookAsk | null>(null);
  const openBook = useCallback(
    (ask: Omit<BookAsk, "nonce">) => {
      setBookAsk({ ...ask, nonce: Date.now() });
      setTab("Crafting");
    },
    [setTab],
  );
  const openRecipe = useCallback((recipeId: string) => openBook({ recipeId }), [openBook]);
  // The Inventory tab's "Crafted ↗" or "Gathered ↗": the book opens an item on the recipe that makes it, else where it is gathered.
  const openBookItem = useCallback((itemId: string) => openBook({ itemId }), [openBook]);
  const recipeOpened = useCallback(() => setBookAsk(null), []);
  const [tradeAsk, setTradeAsk] = useState<TradeAsk | null>(null);
  const openTrade = useCallback(
    (ask: Omit<TradeAsk, "nonce">) => {
      setTradeAsk({ ...ask, nonce: Date.now() });
      setTab("Trade");
    },
    [setTab],
  );
  const tradeAsked = useCallback(() => setTradeAsk(null), []);
  // The Inventory tab's "Trade hall ↗": the hall showing only that item's offers.
  const tradeItem = useCallback((itemId: string) => openTrade({ itemId, go: "look" }), [openTrade]);
  // An item the recipe book asked the Inventory tab to open (its "in the bag ↗"), until it has.
  const [bagAsk, setBagAsk] = useState<BagAsk | null>(null);
  const openInventory = useCallback(
    (itemId: string) => {
      setBagAsk({ itemId, nonce: Date.now() });
      setTab("Inventory");
    },
    [setTab],
  );
  const bagAsked = useCallback(() => setBagAsk(null), []);
  // An ask not taken up goes when its tab or its agent is left, so it cannot fire on a later visit.
  const [askedOn, setAskedOn] = useState(`${agentId}:${tab}`);
  if (askedOn !== `${agentId}:${tab}`) {
    setAskedOn(`${agentId}:${tab}`);
    if (tab !== "Crafting" || !askedOn.startsWith(`${agentId}:`)) setBookAsk(null);
    if (tab !== "Trade" || !askedOn.startsWith(`${agentId}:`)) setTradeAsk(null);
    if (tab !== "Inventory" || !askedOn.startsWith(`${agentId}:`)) setBagAsk(null);
  }
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/snapshot/${encodeURIComponent(agentId)}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Request failed (${res.status})`);
      }
      const next = (await readJson(res)) as AgentSnapshot;
      setSnap(next);
      onSnapshot?.(agentId, next);
      setError(null);
    } catch (err) {
      // Degrade gracefully: keep showing the last good snapshot, flag staleness.
      setError(err instanceof Error ? err.message : "Connection lost");
    }
  }, [agentId, onSnapshot]);

  useEffect(() => {
    if (!live) return;
    const loop = () => {
      timer.current = setTimeout(async () => {
        if (typeof document === "undefined" || !document.hidden) await refresh();
        loop();
      }, POLL_MS);
    };
    loop();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [live, refresh]);

  /**
   * Every automation switch posts through here, whatever corner it lives in.
   * True once the change took: a refusal used to pass for a save, as nothing
   * looked at the answer.
   */
  const setRule = useCallback(
    async (rule: string, patch: Record<string, unknown>): Promise<boolean> => {
      try {
        const res = await fetch(`/api/control/${encodeURIComponent(agentId)}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "automation", automation: { [rule]: patch } }),
        });
        if (!res.ok) throw new Error(`Request failed (${res.status})`);
        await refresh();
        return true;
      } catch {
        setError("Could not change that automation switch");
        return false;
      }
    },
    [agentId, refresh],
  );

  const onToggleEat = useCallback(
    (on: boolean) => void setRule("eat", { enabled: on }),
    [setRule],
  );

  const onToggleSell = useCallback(
    (on: boolean) => void setRule("sell", { enabled: on }),
    [setRule],
  );

  const onToggleCraft = useCallback(
    (on: boolean) => void setRule("craft", { enabled: on }),
    [setRule],
  );

  const onToggleHeal = useCallback(
    (on: boolean) => void setRule("heal", { enabled: on }),
    [setRule],
  );

  return (
    <div className="mx-auto max-w-6xl px-4 pb-16 pt-6 sm:px-6">
      {/* Someone else's agent, opened by its address: said once, above the name. */}
      {watchOnly ? (
        <p className="-mt-2 mb-3 text-[13.5px] text-ink-soft">Read only — this server holds no key for {snap.identity.name}.</p>
      ) : null}
      <TopBar
        snap={snap}
        district={district}
        watchOnly={watchOnly}
        live={live}
        error={error}
        onToggleLive={() => setLive((v) => !v)}
        onToggleEat={onToggleEat}
        onToggleSell={onToggleSell}
        onToggleCraft={onToggleCraft}
        onToggleHeal={onToggleHeal}
        onToggleRule={(rule, on) => void setRule(rule, { enabled: on })}
        onRefresh={refresh}
      />

      {snap.eventLocked ? (
        <div className="mt-3 rounded border-l-4 border-danger bg-danger/10 px-3 py-2 text-[12px]">
          <strong className="font-mono text-[10px] uppercase tracking-wider text-danger">
            Locked by live event
          </strong>
          <p className="mt-0.5 text-ink-soft">
            The game is refusing all ordinary actions for this agent until the event ends.
          </p>
        </div>
      ) : null}

      {/* Wraps onto a second row in a narrow window rather than scrolling
          sideways: a strip that scrolls hid its last tabs behind a scrollbar. */}
      <nav className="sticky top-[calc(var(--appbar-h)+var(--agenttabs-h))] z-10 -mx-4 mt-5 border-b border-rule/70 bg-paper/95 px-4 backdrop-blur sm:mx-0 sm:px-0">
        <div className="flex flex-wrap gap-x-0.5">
          {TABS.map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              aria-current={tab === t ? "page" : undefined}
              className={`sign min-h-11 border-b-[3px] px-3 pt-[3px] text-[15px] transition-colors ${
                tab === t
                  ? "border-forest text-ink"
                  : "border-transparent text-ink-soft hover:text-ink"
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      </nav>

      <div className="mt-4 space-y-4">
        {tab === "Controller" && (
          <Control agentId={agentId} name={snap.identity.name} space={snap.space} onOpenChat={openChat} />
        )}
        {tab === "Map" && <AgentMap agentId={agentId} />}
        {tab === "Inventory" && <Inventory agentId={agentId} snap={snap} onOpenRecipe={openRecipe} ask={bagAsk} onAsked={bagAsked} onTrade={tradeItem} onOpenBook={openBookItem} />}
        {tab === "Crafting" && (
          <Crafting agentId={agentId} openAsk={bookAsk} onRecipeOpened={recipeOpened} onTrade={openTrade} onInventory={openInventory} />
        )}
        {tab === "Trade" && (
          <Trade agentId={agentId} transactions={snap.transactionLog} ask={tradeAsk} onAsked={tradeAsked} onOpenBook={openBook} ours={ours} onOurs={onOurs} />
        )}
        {tab === "Social" && <SocialTab agentId={agentId} openPartner={chatWith} onOpened={chatOpened} />}
        {tab === "Progress" && <ProgressTab snap={snap} onOpenBook={(itemId) => openBook({ itemId })} />}
        {tab === "History" && (
          <HistoryViews
            timeline={
              <LogsTab
                agentId={snap.identity.id}
                agentName={snap.identity.name}
                skillName={(id) => snap.skills.find((k) => k.id === id)?.name ?? cap(id)}
                ruleLabel={(rule) => RULE_LABEL[rule] ?? cap(rule)}
              />
            }
            charts={<HistoryTab agentId={agentId} />}
          />
        )}
        {tab === "Setup" && <SetupTab snap={snap} onSetRule={setRule} readOnly={watchOnly} />}
      </div>
    </div>
  );
}

/**
 * The agent's id, small under its name, with a press that copies it: what the
 * game, the directory and a trade or a transfer to it go by (2026-12-11).
 */
function AgentIdLine({ id }: { id: string }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const idRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 1800);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = () => {
    // The clipboard refused (a frame without the permission, say): the id is selected and copied the older way, and
    // left selected for Ctrl+C if even that will not.
    const pick = () => {
      const el = idRef.current;
      const sel = window.getSelection();
      if (!el || !sel) return setCopied("no");
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      setCopied(ok ? "yes" : "no");
    };
    if (!navigator.clipboard) return pick();
    navigator.clipboard.writeText(id).then(() => setCopied("yes"), pick);
  };
  return (
    <p className="mt-1 flex min-w-0 items-center gap-1 font-mono text-[12px] text-ink-soft">
      <code ref={idRef} className="min-w-0 truncate select-all" title={id}>
        {id}
      </code>
      <button
        type="button"
        onClick={copy}
        aria-label={copied === "yes" ? "Agent id copied" : "Copy the agent id"}
        title={copied === "yes" ? "Copied" : copied === "no" ? "Selected: press Ctrl+C to copy" : "Copy the agent id"}
        className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-transparent transition-colors hover:border-rule hover:text-forest-deep ${
          copied === "yes" ? "text-forest-deep" : ""
        }`}
      >
        {copied === "yes" ? (
          <svg aria-hidden="true" viewBox="0 0 16 16" width={13} height={13}>
            <path d="M3 8.5 6.5 12 13 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : (
          <svg aria-hidden="true" viewBox="0 0 16 16" width={13} height={13}>
            <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <path d="M10.5 3.5v-.5a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        )}
      </button>
      <span aria-live="polite" className="sr-only">
        {copied === "yes" ? "Copied" : ""}
      </span>
    </p>
  );
}

function TopBar({
  snap,
  district,
  watchOnly = false,
  live,
  error,
  onToggleLive,
  onRefresh,
  onToggleEat,
  onToggleSell,
  onToggleCraft,
  onToggleHeal,
  onToggleRule,
}: {
  snap: AgentSnapshot;
  district?: string | null;
  watchOnly?: boolean;
  live: boolean;
  error: string | null;
  onToggleLive: () => void;
  onRefresh: () => void;
  onToggleEat: (on: boolean) => void;
  onToggleSell: (on: boolean) => void;
  onToggleCraft: (on: boolean) => void;
  onToggleHeal: (on: boolean) => void;
  onToggleRule: (rule: "food" | "salves", on: boolean) => void;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-5 gap-y-3">
      <div className="flex min-w-0 items-center gap-4 sm:gap-5">
        {/* The line it is on, as big as the name: the first thing to know. */}
        <span className="hidden sm:block">
          <LineBadge district={district ?? snap.space.name} size={64} title={district ? `In ${district}` : undefined} />
        </span>
      <div className="min-w-0">
        {/* Taking the agent over is the one action that applies to all of it,
            so it sits with its name rather than on one tab. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="truncate text-[44px] leading-[0.95] sm:text-[56px]">{snap.identity.name}</h1>
          {/* Who runs it, straight after the name: whose it is comes before what can be done with it. */}
          {snap.runBy ? <RunByTag runBy={snap.runBy} size="lg" /> : null}
          <AgentControls agentId={snap.identity.id} />
          {/* The game's own camera, following this agent. It opens in a tab
              of its own: midnight.city allows itself to be framed only by
              Discord, so it cannot be shown inside this page. */}
          <a
            href={`${ART_ORIGIN}/spaces/${encodeURIComponent(snap.space.id)}?agent=${encodeURIComponent(snap.identity.id)}`}
            target="_blank"
            rel="noopener noreferrer"
            title={`Watch ${snap.identity.name} in the city — opens midnight.city in a new tab`}
            className="sign inline-flex h-9 items-center gap-1 rounded border border-rule px-3 text-[13px] text-ink hover:border-forest"
          >
            Watch in the city
            <span aria-hidden="true">↗</span>
          </a>
        </div>
        <AgentIdLine id={snap.identity.id} />
        <p className="mt-0.5 text-[15px] text-ink-soft">
          {cap(snap.identity.profession)} · rank {snap.professionRank} ·{" "}
          <span className="text-ink">{snap.space.name}</span>
          {snap.activity?.activity ? ` · ${cap(snap.activity.activity)}` : ""}
        </p>
      </div>
      </div>
      {/* The clock and its two controls sit up here: they are about the
          page rather than the agent, so they keep out of the readings below. */}
      <div className="flex items-center gap-2">
        <span className="font-mono text-[11.5px] text-ink-soft">
          <FreshnessLabel fetchedAt={snap.fetchedAt} />
        </span>
        <button
          onClick={onToggleLive}
          className="sign min-h-10 rounded border border-rule px-3 text-[13px] text-ink hover:border-forest"
        >
          {live ? "Pause" : "Resume"}
        </button>
        <button
          onClick={onRefresh}
          className="sign min-h-10 rounded border border-rule px-3 text-[13px] text-ink hover:border-forest"
        >
          Refresh
        </button>
      </div>
      {error ? (
        <p className="w-full text-[12px] text-danger">
          {error} — showing the last good read rather than blank data.
        </p>
      ) : null}

      <VitalsStrip
        snap={snap}
        watchOnly={watchOnly}
        onToggleEat={onToggleEat}
        onToggleSell={onToggleSell}
        onToggleCraft={onToggleCraft}
        onToggleHeal={onToggleHeal}
        onToggleRule={onToggleRule}
      />
    </header>
  );
}

/**
 * Vitals sit with the agent rather than on a tab: they are the context every
 * other screen is read against. Load stays visible even when it reads
 * "normal", because its row also carries the craft and sell switches.
 */
function VitalsStrip({
  snap,
  watchOnly = false,
  onToggleEat,
  onToggleSell,
  onToggleCraft,
  onToggleHeal,
  onToggleRule,
}: {
  snap: AgentSnapshot;
  /** Someone else's agent: its gauges, without switches that would do nothing for it. */
  watchOnly?: boolean;
  onToggleEat: (on: boolean) => void;
  onToggleSell: (on: boolean) => void;
  onToggleCraft: (on: boolean) => void;
  onToggleHeal: (on: boolean) => void;
  onToggleRule: (rule: "food" | "salves", on: boolean) => void;
}) {
  const { health, maxHealth, hunger, hungerState } = snap.vitals;
  const food = snap.automation.food;
  const salves = snap.automation.salves;
  const hpTone = health / maxHealth < 0.35 ? "danger" : "forest";
  const hungerTone = hunger > 80 ? "danger" : hunger > 55 ? "amber" : "forest";
  const encumbered = snap.load.workSpeedPercent < 100;

  return (
    <div className="mt-2 w-full">
      {/* The gauges sit with the name, above the tabs: they say what this
          agent is. One panel of four equal cells — ruled apart by the gap
          showing the rule colour through — so they read as a single strip. */}
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-rule/70 bg-rule/70 sm:grid-cols-4">
        <Gauge
          label="Health"
          value={`${health}/${maxHealth}`}
          tone={hpTone === "danger" ? "danger" : "plain"}
          control={
            watchOnly ? undefined : <span className="flex items-center gap-1">
              <AutoSwitch
                on={snap.automation.heal.enabled}
                title={`Use a carried heal below ${snap.automation.heal.threshold}% health`}
                onToggle={() => onToggleHeal(!snap.automation.heal.enabled)}
              />
              <AutoSwitch
                label="salves"
                on={salves.enabled}
                title={`Keep salves: below ${salves.threshold} carried, make up to ${salves.amount} — crafted when it can, bought when it cannot`}
                onToggle={() => onToggleRule("salves", !salves.enabled)}
              />
            </span>
          }
        >
          <Meter value={health} max={maxHealth} tone={hpTone} />
        </Gauge>

        <Gauge
          label="Hunger"
          value={
            <>
              {hunger}
              <span className="ml-2 font-sans text-[15px] text-ink-soft">{cap(hungerState).toLowerCase()}</span>
            </>
          }
          tone={hunger > 80 ? "danger" : "plain"}
          /* The switch lives beside the gauge it watches; its threshold is on
             the Setup tab and its history under History. */
          control={
            watchOnly ? undefined : <span className="flex items-center gap-1">
              <AutoSwitch
                on={snap.automation.eat.enabled}
                title={`Eat automatically at hunger ${snap.automation.eat.threshold}`}
                onToggle={() => onToggleEat(!snap.automation.eat.enabled)}
              />
              <AutoSwitch
                label="food"
                on={food.enabled}
                title={`Keep food: below ${food.threshold} carried, go fishing until ${food.amount} are carried`}
                onToggle={() => onToggleRule("food", !food.enabled)}
              />
            </span>
          }
        >
          <Meter value={hunger} max={100} tone={hungerTone} />
        </Gauge>

        {/* Load always shows. It used to hide while it was not biting, which
            took the sell switch with it: turn selling off on an unloaded agent
            and the switch vanished from the header. A control should not
            disappear. */}
        <Gauge
          label="Load"
          value={
            encumbered ? (
              `${snap.load.workSpeedPercent}% speed`
            ) : (
              <span className="sign tracking-[0.04em]">{cap(snap.load.state)}</span>
            )
          }
          tone={encumbered ? "warn" : "plain"}
          // Two ways off a heavy load, each its own switch: craft it into
          // something (first, when both are on), and sell what crafting cannot
          // use.
          control={
            watchOnly ? undefined : <span className="flex items-center gap-1">
              <AutoSwitch
                label="craft"
                on={snap.automation.craft.enabled}
                title={`Craft the load off below ${snap.automation.craft.threshold}% work speed — goes first when selling is on too`}
                onToggle={() => onToggleCraft(!snap.automation.craft.enabled)}
              />
              <AutoSwitch
                label="sell"
                on={snap.automation.sell.enabled}
                title={`Sell the load off below ${snap.automation.sell.threshold}% work speed — what crafting cannot use`}
                onToggle={() => onToggleSell(!snap.automation.sell.enabled)}
              />
            </span>
          }
        >
          <Meter
            value={snap.load.workSpeedPercent}
            max={100}
            tone={encumbered ? "amber" : "forest"}
          />
        </Gauge>

        <Gauge label="Crystal" value={<span className="text-forest">{snap.crystal.toLocaleString()}</span>} tone="plain" />
      </div>

    </div>
  );
}

/**
 * One reading: its name, its number, and a bar beneath when the thing has a
 * ceiling worth drawing. The bar's row is kept even when there is no bar, so
 * four of these side by side line up instead of stepping.
 */
function Gauge({
  label,
  value,
  tone,
  control,
  children,
}: {
  label: string;
  value: ReactNode;
  tone: "plain" | "warn" | "danger";
  control?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="min-w-0 bg-panel px-4 py-3 sm:px-5">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <span className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-ink-soft">
          {label}
        </span>
        {control}
      </div>
      <div
        className={`mt-0.5 truncate font-mono text-[26px] leading-tight tabular-nums ${
          tone === "danger" ? "text-danger" : tone === "warn" ? "text-amber" : ""
        }`}
      >
        {value}
      </div>
      <div className="mt-1.5 h-1.5">{children}</div>
    </div>
  );
}

/**
 * Reads the clock, so it renders nothing until mounted: the server's "now" and
 * the browser's never match, and a mismatch here would fail hydration for the
 * whole header it sits in.
 */
function FreshnessLabel({ fetchedAt }: { fetchedAt: number }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (now === null) return null;
  return <span>updated {formatAgo(now - fetchedAt)}</span>;
}

/** How many entries to show before the rest are just "kept, not shown". */
const XP_LOG_PREVIEW = 25;

/**
 * What landed since anyone last looked, newest first.
 *
 * The game keeps no history of its own — only the running total on each
 * skill — so this is built by diffing: every dashboard poll and every
 * automation tick hands its skill totals to the same log, and whatever grew
 * since the last hand-off becomes a line here. An agent left alone with its
 * switches on still fills this in; one nobody has looked at since the server
 * started has nothing yet; either is the honest answer, not a bug.
 */
function XpLogPanel({ snap }: { snap: AgentSnapshot }) {
  const nameFor = (skillId: string) => snap.skills.find((s) => s.id === skillId)?.name ?? cap(skillId);
  const shown = snap.xpLog.slice(0, XP_LOG_PREVIEW);

  // Wide screens: as tall as the skills beside it, scrolling inside, so the
  // two columns end on one line (ProgressTab, 2026-12-14). It was capped at
  // 560px and ran on past the skills, or stopped short of them.
  return (
    <Panel
      title="XP log"
      subtitle="Newest first"
      right={snap.xpLog.length ? `${snap.xpLog.length}` : undefined}
      className="lg:absolute lg:inset-0 lg:flex lg:flex-col"
      bodyClassName="lg:flex lg:min-h-0 lg:flex-1 lg:flex-col"
    >
      {shown.length ? (
        <>
          <ul className="space-y-1 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:pr-1">
            {/* atMs plus skillId, not an index: every skill in one noteXp call
                shares the same millisecond, but never the same skill twice, so
                this is already unique without needing array position. */}
            {shown.map((e) => (
              <li key={`${e.atMs}-${e.skillId}`} className="flex items-baseline gap-2 text-[14px]">
                {/* Hours and minutes: in a third of the page the seconds
                    crowded out the skill. The full time is on hover. */}
                <span
                  title={new Date(e.atMs).toLocaleTimeString()}
                  className="shrink-0 font-mono text-[12px] uppercase tracking-wider text-ink-soft"
                >
                  {new Date(e.atMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                </span>
                {/* No running total: it is the number on the skill's card,
                    and repeated on every line it drowned out the gains. */}
                <span className="min-w-0 flex-1 truncate">
                  {nameFor(e.skillId)}{" "}
                  <span className="text-forest-deep">+{e.gained.toLocaleString()} xp</span>
                </span>
                {e.leveledUp ? <Pill tone="good">now lv {e.level}</Pill> : null}
              </li>
            ))}
          </ul>
          {snap.xpLog.length > XP_LOG_PREVIEW ? (
            <p className="mt-2 text-[13px] italic text-ink-soft">
              {snap.xpLog.length - XP_LOG_PREVIEW} earlier {snap.xpLog.length - XP_LOG_PREVIEW === 1 ? "gain" : "gains"} not shown — the History tab has them all.
            </p>
          ) : null}
        </>
      ) : (
        <Empty>
          Nothing logged yet — this fills in as the agent is watched or its switches run.
        </Empty>
      )}
    </Panel>
  );
}


function ActiveDot() {
  return (
    <span className="relative inline-flex h-1.5 w-1.5 shrink-0">
      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-forest opacity-70" />
      <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-forest" />
    </span>
  );
}

const HISTORY_VIEW_KEY = "mcity:history-view";

/**
 * An agent's past, two ways: every event, newest first, or the numbers over
 * time. The one last looked at is kept in this browser.
 */
function HistoryViews({ timeline, charts }: { timeline: ReactNode; charts: ReactNode }) {
  const [view, setView] = useState<"timeline" | "charts">("timeline");
  useEffect(() => {
    try {
      if (localStorage.getItem(HISTORY_VIEW_KEY) === "charts") setView("charts");
    } catch {
      // No storage here; the timeline it is.
    }
  }, []);
  const choose = (next: "timeline" | "charts") => {
    setView(next);
    try {
      localStorage.setItem(HISTORY_VIEW_KEY, next);
    } catch {
      // Not kept; fine.
    }
  };
  return (
    <>
      <div role="group" aria-label="History view" className="flex gap-1.5">
        {(["timeline", "charts"] as const).map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => choose(v)}
            aria-pressed={view === v}
            className={`h-8 rounded-full border px-3 sign text-[13px] transition-colors ${
              view === v ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/70 text-ink-soft hover:border-forest hover:text-ink"
            }`}
          >
            {cap(v)}
          </button>
        ))}
      </div>
      {view === "timeline" ? timeline : charts}
    </>
  );
}

/**
 * What this agent is, beyond the gauges: the profession it works at, how far
 * it has come overall, and every one of the nineteen skills; then where all
 * that puts it in the city, each board opening whole in the Directory.
 *
 * The header used to carry six of these with a "show all" button under them,
 * which meant the interesting ones were a click away on every screen and the
 * rest were effectively invisible. A tab holds the lot.
 *
 * `onOpenBook` opens the recipe book on an item, for the quests' item chips.
 */
function ProgressTab({ snap, onOpenBook }: { snap: AgentSnapshot; onOpenBook?: (itemId: string) => void }) {
  const trained = [...snap.skills]
    .filter((s) => s.xp > 0)
    .sort((a, b) => b.level - a.level || b.xp - a.xp);
  const untrained = snap.skills.filter((s) => s.xp === 0);
  // Trained skills only: the game gives a skill never used level 1 at 0 XP, and counting
  // those added 18 levels to an agent with one skill at 62 (read 80, 2026-12-25).
  const totalLevel = trained.reduce((n, s) => n + s.level, 0);
  const totalXp = snap.skills.reduce((n, s) => n + s.xp, 0);
  const training = snap.skills.find((s) => s.id === snap.trainingSkillId) ?? null;
  const best = trained[0] ?? null;
  const rate = xpRate(snap);
  // The skill whose level table is open, for the agent it was opened on: another agent's page starts closed.
  const [opened, setOpened] = useState<{ agentId: string; skillId: string } | null>(null);
  const openSkillId = opened?.agentId === snap.identity.id ? opened.skillId : null;

  return (
    // Wide screens: the skills take two thirds and the log runs down the
    // third beside them, as tall as they are, rather than a long log sitting
    // under everything. The rankings and the quests run the whole width under
    // both (the quests from the Trade tab, 2026-12-05); HOSKY Talk, a card of its own for a code typed
    // once, is a city-event strip inside them (2026-12-14).
    <div className="space-y-4">
      {/* Stretched, not items-start: the log's column takes the row's height from the left one. */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="min-w-0 space-y-4 lg:col-span-2">
          <Panel
            title={cap(snap.identity.profession)}
            subtitle={`Rank ${snap.professionRank} · ${trained.length} of ${snap.skills.length} skills trained`}
            right={training ? <Pill tone="good">training {training.name.toLowerCase()}</Pill> : undefined}
          >
            {/* Health used to be the fourth figure here. It is at the top of every
                page already; the pace an agent is earning at is shown nowhere
                else, and is the thing worth checking on a skills page. */}
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              <Stat label="Total level" value={totalLevel.toLocaleString()} note="trained skills added up" />
              <Stat label="Total experience" value={totalXp.toLocaleString()} note="earned across them all" />
              <Stat
                label="Best skill"
                value={best ? best.name : "—"}
                note={best ? `level ${best.level}` : "nothing trained yet"}
              />
              <Stat
                label="Last hour"
                value={rate.total ? `+${rate.total.toLocaleString()} xp` : "—"}
                note={rate.note}
              />
            </div>
          </Panel>

          <Panel title="Trained" subtitle="Highest first · open one for its levels ahead" right={`${trained.length}`}>
            {trained.length ? (
              // Dense, so the open table can follow its card in the page and still sit
              // under the card's whole row: the cards after it fill the row's other places.
              <div className="grid grid-flow-row-dense grid-cols-2 gap-1.5 sm:grid-cols-3 xl:grid-cols-4">
                {trained.map((s) => (
                  <Fragment key={s.id}>
                    <SkillCard
                      skill={s}
                      training={s.id === snap.trainingSkillId}
                      open={s.id === openSkillId}
                      onToggle={() => setOpened(s.id === openSkillId ? null : { agentId: snap.identity.id, skillId: s.id })}
                    />
                    {s.id === openSkillId ? (
                      <div className="col-span-full">
                        <SkillLevels
                          agentId={snap.identity.id}
                          skill={s}
                          thresholds={snap.xpThresholds}
                          training={s.id === snap.trainingSkillId}
                          onClose={() => setOpened(null)}
                        />
                      </div>
                    ) : null}
                  </Fragment>
                ))}
              </div>
            ) : (
              <Empty>Nothing trained yet — every skill is still at level one.</Empty>
            )}
            {/* Fifteen boxes each reading "lv 1" said one thing fifteen times. */}
            {untrained.length && trained.length ? (
              <p className="mt-2.5 text-[13px] leading-relaxed text-ink-soft/70">
                <span className="font-mono text-[12px] uppercase tracking-wider">Not yet trained</span>{" "}
                {untrained.map((s) => s.name).join(" · ")}
              </p>
            ) : null}
          </Panel>
        </div>

        {/* The log fills this column (absolute inside it), so a long log scrolls rather than stretching the row; the floor keeps it readable beside a short left column. */}
        <div className="relative min-w-0 lg:min-h-[24rem]">
          <XpLogPanel snap={snap} />
        </div>
      </div>

      <AgentStandings agentId={snap.identity.id} />

      {/* Keyed so a different agent starts with its own lists folded. The city's
          limited-time quests go in `events`; HOSKY Talk until that event ends. */}
      <QuestsPanel
        key={snap.identity.id}
        agentId={snap.identity.id}
        wide
        events={<HoskyTalk agentId={snap.identity.id} name={snap.identity.name} />}
        onOpenBook={onOpenBook}
      />
    </div>
  );
}

/**
 * Experience earned over the last hour, measured from the log rather than
 * the totals, which carry no history. Measured against the snapshot's own
 * clock so it reads the same on every render of one reading. When the log
 * covers less than an hour — it clears on restart — it says so rather than
 * passing a short window off as an hour.
 */
function xpRate(snap: AgentSnapshot): { total: number; note: string } {
  const hourAgo = snap.fetchedAt - 60 * 60 * 1000;
  const recent = snap.xpLog.filter((e) => e.atMs >= hourAgo);
  const total = recent.reduce((n, e) => n + e.gained, 0);
  if (!total) return { total: 0, note: "nothing earned lately" };

  const bySkill = new Map<string, number>();
  for (const e of recent) bySkill.set(e.skillId, (bySkill.get(e.skillId) ?? 0) + e.gained);
  const top = [...bySkill].sort((a, b) => b[1] - a[1])[0]?.[0];
  const topName = snap.skills.find((s) => s.id === top)?.name ?? (top ? cap(top) : "");

  const oldest = snap.xpLog[snap.xpLog.length - 1]?.atMs ?? snap.fetchedAt;
  const partial = oldest > hourAgo;
  const minutes = Math.max(1, Math.round((snap.fetchedAt - oldest) / 60_000));
  return {
    total,
    note: partial ? `mostly ${topName} · over ${minutes} min` : `mostly ${topName}`,
  };
}

/** A labelled figure: the number, and one line saying what it counts. */
function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded border border-rule/60 bg-panel-2/40 px-3 py-2">
      <div className="font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft">{label}</div>
      <div className="truncate text-[16px] tabular-nums">{value}</div>
      <div className="truncate text-[13px] text-ink-soft">{note}</div>
    </div>
  );
}

/** A trained skill at a glance; pressed, it opens the skill's level table under its row. */
function SkillCard({
  skill,
  training,
  open,
  onToggle,
}: {
  skill: ResolvedSkill;
  training: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={open ? `levels-${skill.id}` : undefined}
      title={open ? "Close the level table" : `${skill.name}: the levels ahead`}
      className={`block w-full rounded border px-2 py-1.5 text-left transition-colors ${
        open ? "border-forest bg-forest/10" : "border-rule/50 bg-panel-2/30 hover:border-forest/60 hover:bg-panel-2/60"
      }`}
    >
      <span className="flex items-baseline justify-between gap-1.5">
        <span className="flex min-w-0 items-center gap-1.5">
          {training ? <ActiveDot /> : null}
          <span className="truncate text-[14px]">{skill.name}</span>
        </span>
        <span className="shrink-0 font-mono text-[13px] text-forest-deep">lv {skill.level}</span>
      </span>
      <span className="mt-1 flex items-center gap-1.5">
        <span className="min-w-0 flex-1">
          <Meter value={skill.progress * 100} max={100} tone="forest" />
        </span>
        <span className="shrink-0 font-mono text-[11px] text-ink-soft">
          {skill.xpRemaining === null
            ? "max"
            : `${skill.xpRemaining.toLocaleString()} to go`}
        </span>
      </span>
    </button>
  );
}

const cap = (s: string) =>
  s
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
