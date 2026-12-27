"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { AutomationConfig } from "@/lib/mcity/automation";
import type { LiveFieldAgent } from "@/lib/mcity/live-types";
import type { Preset, PresetWhen } from "@/lib/mcity/presets";
import { readJson } from "@/lib/http";
import { formatAgo } from "@/lib/mcity/time";
import { titleCase } from "@/lib/text";
import { FieldView } from "./FieldView";
import { AutoSwitch, BlockedReason, ControlNotice, Empty, Monogram, Panel, Pill } from "./primitives";
import { Toast } from "./Toast";
import { useControl } from "./useControl";
import { useLiveField } from "./useLiveField";
import { WakeButton } from "./WakeButton";
import { CarriedRow, type PadItem } from "./control/CarriedRow";
import { GoTo } from "./control/GoTo";

/**
 * The Controller tab, as laid out since 2026-11-30:
 * - left: the Panel — the presses on the whole automation, what it is doing,
 *   what it carries to heal and eat, and one row for every gathering skill;
 * - right: Go to, a slim bar of every district and place; the Field — the
 *   ground around the agent, to walk on — under it; and the Controls, aimed at
 *   whoever is picked on the field.
 * The pinned buttons are retired: the gather buttons were the skill rows, the
 * destinations are Go to, Sleep is in the Panel, and crafting and
 * equipping have their own tabs.
 */

/** Each profession's own skill: its row is the profession's job when no source is picked. */
const PROFESSION_SKILL: Record<string, string> = { lumberjack: "woodcutting", miner: "mining", hacker: "hacking" };

/** The gathering skills in the order they are listed: the three professions' first, then the rest. */
const SKILL_ORDER = ["woodcutting", "mining", "hacking", "fishing", "farming", "scavenging", "energy", "agility", "infiltration"];

export function Control({
  agentId,
  name,
  space = null,
  onOpenChat,
}: {
  agentId: string;
  /** The agent's own name, for its mark on the field. */
  name: string;
  /** The space its last read put it in, for the Field's heading until the live feed says otherwise. */
  space?: { id: string; name: string } | null;
  /** Open the conversation with someone on the Social tab. */
  onOpenChat?: (partnerId: string) => void;
}) {
  // Nothing reports success here: a switch that stays flipped and a row that
  // goes green have already said it. A refusal still has to be heard, and it
  // arrives in the corner rather than above the board, where it used to push
  // the whole page down under the cursor that pressed the thing.
  const { surface, control, pins, setPins, automation, presets, heldBy, offline, note, setNote, busy, load, post, act } = useControl(agentId, {
    paused: false,
  });
  // Where everyone is, every game tick, from the city's own feed.
  const live = useLiveField(agentId);
  /** Someone picked on the field or in the list under it; null until anyone is. */
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [editingLines, setEditingLines] = useState(false);
  // The Pad's own presses and what they came to, said under it.
  const [padBusy, setPadBusy] = useState<string | null>(null);
  const [padNote, setPadNote] = useState<{ bad: boolean; text: string } | null>(null);

  useEffect(() => {
    setPickedId(null);
    setEditingLines(false);
    setPadNote(null);
  }, [agentId]);

  /**
   * A footstep from the Field, sent without waiting for the city to confirm
   * it (`confirm: false`): the feed shows the walk as it happens. A refusal is
   * said under the Pad.
   */
  const walk = useCallback(
    async (x: number, y: number, spaceId: string) => {
      setPadBusy("walk-tile");
      setPadNote(null);
      try {
        const res = await fetch(`/api/control/${encodeURIComponent(agentId)}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "action", action: { kind: "move_to", destination: { spaceId, x, y } }, confirm: false }),
        });
        const data = await readJson(res);
        if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);
        if (data.status === "failed") setPadNote({ bad: true, text: data.detail });
      } catch (err) {
        setPadNote({ bad: true, text: err instanceof Error ? err.message : "Failed" });
      } finally {
        setPadBusy(null);
        void load();
      }
    },
    [agentId, load],
  );

  /**
   * Walk to a tile and be held there, by its own plan — the Map tab's Hold:
   * the switches wait, and a shove off the tile is walked back. Let go from
   * the Panel's Take back, or on the Map tab.
   */
  const hold = useCallback(
    async (x: number, y: number, spaceId: string) => {
      setPadBusy("walk-tile");
      setPadNote(null);
      try {
        const res = await fetch("/api/stage", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "solo", agentId, spaceId, slot: { x, y } }),
        });
        const data = await readJson(res);
        if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);
        setPadNote({ bad: false, text: `Walking to ${x},${y}, and held there.` });
      } catch (err) {
        setPadNote({ bad: true, text: err instanceof Error ? err.message : "Failed" });
      } finally {
        setPadBusy(null);
        void load();
      }
    },
    [agentId, load],
  );

  /**
   * Walk over to someone: the server picks the free tile beside them on this
   * side, or the way into the space they are in — the Social tab's own walk
   * over. One walk, not a chase: people wander, and a second press re-aims.
   */
  const approach = useCallback(
    async (person: { id: string; name: string }) => {
      setPadBusy(`approach:${person.id}`);
      setPadNote(null);
      try {
        const res = await fetch(`/api/social/${encodeURIComponent(agentId)}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "approach", targetAgentId: person.id }),
        });
        const data = await readJson(res);
        if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);
        // Refused with the game's reason; else the plan, and whether it was
        // seen under way or only sent.
        setPadNote(
          data.status === "failed"
            ? { bad: true, text: `The city refused the walk over to ${person.name}: ${data.detail ?? "no reason given"}` }
            : { bad: false, text: data.detail ?? `Walking over to ${person.name}.` },
        );
      } catch (err) {
        setPadNote({ bad: true, text: err instanceof Error ? err.message : "Failed" });
      } finally {
        setPadBusy(null);
        void load();
      }
    },
    [agentId, load],
  );

  // Everyone else the feed has near this agent, nearest first: the list
  // under the field, and who the Pad is aimed at.
  const self = live?.self ?? null;
  const nearby = useMemo<Nearby[]>(() => {
    if (!self) return [];
    return (live?.agents ?? [])
      .map((a) => ({ ...a, distance: Math.max(Math.abs(a.x - self.x), Math.abs(a.y - self.y)) }))
      .sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name));
  }, [live, self]);
  /*
   * The one picked, or with nobody picked the nearest. People wander, so
   * "the nearest" changes under the pointer: whoever the Pad settles on is
   * held until someone else is picked, or it would swap names between
   * reading one and pressing it.
   */
  const person = nearby.find((p) => p.id === pickedId) ?? nearby[0] ?? null;
  useEffect(() => {
    if (person && person.id !== pickedId) setPickedId(person.id);
  }, [person, pickedId]);
  const pickPerson = useCallback((id: string) => {
    setPickedId(id);
    setPadNote(null);
  }, []);

  if (offline) {
    return (
      <Panel title="Control" subtitle="Agent is dormant">
        <p className="text-[15px] text-ink-soft">
          Idle agents drop out of the city&apos;s live reads.{" "}
          {control?.canControl
            ? "Waking it briefly takes and releases a lease, which brings it back without taking it over."
            : "No token is configured for this agent, so it cannot be woken from here."}
        </p>
        {control?.canControl ? (
          <div className="mt-4">
            <WakeButton agentId={agentId} onWoken={load} />
          </div>
        ) : null}
      </Panel>
    );
  }

  if (!surface || !control) {
    return <Panel title="Control"><Empty>Loading…</Empty></Panel>;
  }

  const locked = !control.armed || surface.eventLocked;
  /** Why a press waits, when it does: control first, then an event's lock. */
  const lockReason = !control.armed ? "Take control first" : surface.eventLocked ? "Locked by a live event" : null;
  // Someone else's agent, watched: what it is doing, and nothing to press.
  const watching = !control.canControl;

  /**
   * Work and the gather jobs are one setting wearing several switches: the engine
   * stands the others down when one comes on, so the button says so rather than
   * letting a switch appear to turn itself off.
   */
  const toggleJob = (rule: keyof AutomationConfig, on: boolean) => {
    const others = (["work", ...surface.occupations.map((o) => o.rule)] as const).filter(
      (r) => r !== rule && automation?.[r]?.enabled,
    );
    void post(
      "automation",
      { op: "automation", automation: { [rule]: { enabled: !on } } },
      !on
        ? others.length
          ? `${cap(rule)} automation on — ${others.join(" and ")} stood down.`
          : `${cap(rule)} automation on.`
        : `${cap(rule)} automation off.`,
    );
  };

  // The Field's heading: the space the feed has it in, by the read's name
  // for it while the two agree.
  const spaceId = self?.spaceId ?? space?.id ?? null;
  const spaceName = spaceId ? (spaceId === space?.id ? space.name : titleCase(spaceId)) : null;
  const walking = !!self?.destination && (self.destination.x !== self.x || self.destination.y !== self.y);

  // Which of its ready lines fit now: at work — its job, a gather, a craft —
  // or about the city.
  const atWork = surface.work.running || ["engage", "gather", "craft"].includes(surface.activity?.kind ?? "");
  const situation: Situation = atWork ? "work" : "city";
  const lines = presets.filter((p) => p.when === "any" || p.when === situation);

  // The Panel's row of carried things: healing first, then food — both the
  // action surface's own fixtures, each with what it would use.
  const hurt = !!self && self.health !== null && !!self.maxHealth && self.health / self.maxHealth < 0.35;
  const items = (["heal", "eat"] as const).flatMap((id): PadItem[] => {
    const t = surface.survival.find((s) => s.id === id);
    if (!t) return [];
    const stock = t.stock ?? [];
    if (id === "heal") {
      const next = stock.find((s) => s.id === t.action.itemId);
      return [
        {
          id: t.id,
          label: t.detail ? `${t.label} · ${t.detail}` : t.label,
          // The salve it would use, or the game's first salve when none is carried.
          icon: next?.icon ?? { sheet: "medicine-0", col: 3, row: 0 },
          // Every heal carried, not just the next one's stack: a few of one kind
          // in front of a thousand of another read as nearly out.
          count: t.count ?? null,
          action: t.action,
          blockedReason: t.blockedReason ?? lockReason,
          // Turns red once health is low enough that this is the press that
          // matters most.
          danger: hurt,
          stock: stock.map((s) => ({ ...s, action: { kind: "use_item", itemId: s.id }, next: s.id === next?.id })),
          menuTitle: "Healing",
          menuNote:
            "A press uses the smallest that covers what is missing (the biggest when none does), and of two that heal the same, the one carried most. The heal switch chooses the same way.",
        },
      ];
    }
    return [
      {
        id: t.id,
        label: t.detail ? `${t.label} · ${t.detail}` : t.label,
        // The game's cooked fish: eating takes whatever food is carried,
        // so this stands for food rather than naming one.
        icon: { sheet: "food-0", col: 5, row: 0 },
        count: t.count ?? null,
        action: t.action,
        blockedReason: t.blockedReason ?? lockReason,
        // Shown, not chosen from: the game takes no pick of food.
        stock: stock.map((s) => ({ ...s, action: null })),
        menuTitle: "Food",
        menuNote: `The game chooses which food a meal takes — it ignores a pick.${
          t.meal
            ? ` Last meal: ${t.meal.quantity} × ${t.meal.name}, hunger ${t.meal.hungerBefore} → ${t.meal.hungerAfter}, ${formatAgo(Date.now() - t.meal.atMs)}.`
            : ""
        }`,
      },
    ];
  });

  // Every gathering skill, the profession's own first. Its row is the
  // profession's job when no source is picked ("Any"), and the gather switch
  // on the sources picked otherwise — Work and Chop used to be two rows.
  const ownSkill = PROFESSION_SKILL[surface.profession] ?? null;
  const occupations = [...surface.occupations].sort(
    (a, b) => Number(b.skill === ownSkill) - Number(a.skill === ownSkill) || SKILL_ORDER.indexOf(a.skill) - SKILL_ORDER.indexOf(b.skill),
  );
  const hasOwnRow = occupations.some((o) => o.skill === ownSkill);
  const workNote = surface.work.running ? (surface.work.waiting ? "waiting" : "working") : "job";
  const sleep = surface.tiles.find((t) => t.id === "sleep") ?? null;

  return (
    <div className="space-y-4">
      <Toast note={note} onDismiss={() => setNote(null)} />
      <ControlNotice armed={control.armed} canControl={control.canControl} waiting={!!control.waiting} />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-1">
          <Panel title="Panel" subtitle={watching ? "Watching — read only" : "The switches, and what it is doing"}>
            {/* Locked to the top of the panel: the presses that act on the
                automation as a whole — stop it, run it now, all on, all off. */}
            {watching ? null : (
              <div className="-mx-4 -mt-4 mb-3 grid grid-cols-4 gap-1.5 border-b border-rule/70 px-4 py-3">
                <button
                  onClick={() => act("stop", surface.stopAction, "Stop")}
                  disabled={locked || busy !== null}
                  title="Stop what this agent is doing — a job, a walk, anything"
                  className="sign flex h-10 items-center justify-center gap-1.5 rounded border border-forest px-1 text-[13px] text-forest-deep disabled:opacity-40"
                >
                  <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true">
                    <rect x="4" y="4" width="16" height="16" rx="2" fill="currentColor" />
                  </svg>
                  Stop
                </button>

                {/* The engine waits a half-minute between looks, and longer
                    after anything sent by hand. This is "go on then": it drops
                    that wait and runs a pass now, so work or selling restarts
                    without the operator watching an idle agent. */}
                <button
                  onClick={() => post("nudge", { op: "nudge" }, "Play")}
                  disabled={locked || busy !== null}
                  title="Stop waiting for the next look — check the switches now"
                  className="sign flex h-10 items-center justify-center gap-1.5 rounded border border-rule px-1 text-[13px] text-ink hover:border-forest disabled:opacity-40"
                >
                  <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true">
                    <path d="M7 4.5v15l13-7.5Z" fill="currentColor" />
                  </svg>
                  Check
                </button>

                {/* Every switch at once. A pause and a resume rather than an on
                    and an off — turning them back on restores exactly what was
                    running, so a general button never starts a switch nobody
                    asked for. */}
                <button
                  onClick={() => post("all-on", { op: "automation-all", on: true }, "Switches back on")}
                  disabled={locked || busy !== null}
                  title="Put back whatever switches were on before the last All off"
                  className="sign h-10 rounded border border-rule px-1 text-[13px] text-ink hover:border-forest disabled:opacity-40"
                >
                  All on
                </button>
                <button
                  onClick={() => post("all-off", { op: "automation-all", on: false }, "Switches off")}
                  disabled={locked || busy !== null}
                  title="Switch every automation off, remembering which were on"
                  className="sign h-10 rounded border border-rule px-1 text-[13px] text-ink hover:border-forest disabled:opacity-40"
                >
                  All off
                </button>
              </div>
            )}

            {/* Held by a placement: the switches below wait, and moving it
                by hand or turning a switch on takes it back. Said here so a
                switch that does nothing is never a mystery. */}
            {heldBy ? (
              <div className="mb-3 flex items-center gap-2 rounded-r border-l-4 border-amber bg-panel-2 px-3 py-2 text-[15px]">
                <span className="min-w-0 flex-1">
                  Held by <a href={`/agent/${encodeURIComponent(agentId)}?tab=map`} className="text-forest-deep underline decoration-dotted">{heldBy.name}</a> — the
                  switches wait until it lets go.
                </span>
                <button
                  onClick={() => post("take-back", { op: "take-back" }, "Taken back", true)}
                  disabled={busy !== null}
                  title="Out of the placement, with the switches it had on put back"
                  className="sign h-9 shrink-0 rounded border border-rule px-3 text-[13px] text-ink hover:border-forest disabled:opacity-40"
                >
                  Take back
                </button>
              </div>
            ) : null}

            {/* Where the header used to say this on every tab, it now says it
                only here — right under the buttons that act on it. */}
            <div className="mb-3 rounded-r border-l-4 border-forest bg-panel-2 px-3 py-2">
              <span className="font-mono text-[12.5px] uppercase tracking-[0.14em] text-ink-soft">
                Doing now
              </span>
              {surface.activity ? (
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span className="sign truncate text-[19px] tracking-[0.03em]">
                    {cap(surface.activity.activity ?? surface.activity.kind ?? "unknown")}
                  </span>
                  {surface.activity.phase ? (
                    <span className="font-mono text-[13px] text-ink-soft">{surface.activity.phase}</span>
                  ) : null}
                  {surface.activity.endsAtMs ? <Countdown endsAtMs={surface.activity.endsAtMs} /> : null}
                </span>
              ) : (
                <span className="sign block text-[19px] tracking-[0.03em] text-ink-soft">Idle</span>
              )}
            </div>

            {/* What it carries to heal and eat, under what it is doing. It
                was the foot of the Pad, beside the field. */}
            {watching ? null : (
              <div className="mb-3">
                <CarriedRow items={items} busy={busy} disabled={locked} onUse={(k, a, l) => act(k, a, l)}>
                  {sleep ? (
                    <button
                      onClick={() => act("sleep", sleep.action, sleep.label)}
                      disabled={locked || busy !== null || sleep.blockedReason !== null}
                      title={sleep.blockedReason ? `Sleep: ${sleep.blockedReason}` : `${sleep.label} · ${sleep.detail ?? ""}`}
                      className="flex h-10 items-center gap-2 rounded border border-rule bg-panel px-2.5 text-[14px] text-ink hover:border-forest disabled:opacity-40"
                    >
                      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" className="text-forest">
                        <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" fill="currentColor" />
                      </svg>
                      Sleep
                    </button>
                  ) : null}
                </CarriedRow>
              </div>
            )}

            {/* One line for every gathering skill, in one list. The full
                detail is there on hover. */}
            <p className="mb-1.5 font-mono text-[12px] uppercase tracking-[0.14em] text-ink-soft">Gathering</p>
            <ul className="divide-y divide-rule/50 overflow-hidden rounded border border-rule/70 bg-panel-2/30">
              {/* A profession with no gathering skill of its own keeps a plain Work row. */}
              {hasOwnRow ? null : (
                <JobRow
                  label={surface.work.label}
                  note={workNote}
                  detail={
                    automation?.work.enabled
                      ? "Waits while you do something else, then goes back to work."
                      : "One call — the city loops the cycles."
                  }
                  running={surface.work.running}
                  blockedReason={surface.work.running ? "Already working" : null}
                  disabled={locked || busy !== null}
                  busy={busy === "work"}
                  auto={automation?.work.enabled ?? false}
                  autoTitle="Keep the profession job running — restart it whenever it stops"
                  onRun={() => act("work", { kind: "perform_job" }, surface.work.label)}
                  onToggleAuto={() => toggleJob("work", automation?.work.enabled ?? false)}
                  readOnly={watching}
                />
              )}
              {occupations.map((o) => {
                // Which sources the switch may work — one, several, or any. Sources share their nodes,
                // so this — not the node — is what decides what a pull yields.
                const targets = (automation?.[o.rule]?.target ?? "").split(",").map((t) => t.trim()).filter(Boolean);
                const picked = o.choices.filter((c) => targets.includes(c.sourceId));
                const chosen = picked.find((c) => c.blockedReason === null) ?? picked[0];
                const own = o.skill === ownSkill;
                // The profession's own skill: "Any" is its job (the Work
                // switch); sources picked are the gather switch.
                const asJob = own && !targets.length;
                const ruleOn = automation?.[o.rule]?.enabled ?? false;
                const workOn = own ? (automation?.work.enabled ?? false) : false;
                const auto = ruleOn || workOn;
                const running = o.running || (own && surface.work.running);
                const saveTargets = (next: string[]) => {
                  // In the list's own order, which is the order the turns go in.
                  const target = o.choices.map((c) => c.sourceId).filter((id) => next.includes(id)).join(",");
                  // While on, the row follows its picks, in one save: back to
                  // the job for Any, onto the gather switch for sources.
                  const change: Record<string, unknown> = { [o.rule]: { target, ...(own && auto ? { enabled: next.length > 0 } : {}) } };
                  if (own && auto) change.work = { enabled: next.length === 0 };
                  void post(`choose:${o.rule}`, { op: "automation", automation: change }, "Choice saved", true);
                };
                return (
                  <JobRow
                    key={o.rule}
                    label={own ? `${o.label} · ${surface.profession}` : o.label}
                    note={asJob ? workNote : o.spots === 0 ? "none here" : o.free === 0 ? "all taken" : `${o.free} free`}
                    detail={asJob ? `Its profession's job: the game picks the source each cycle. Pick sources below to hold to them instead. ${o.detail}` : o.detail}
                    running={running}
                    blockedReason={asJob ? (surface.work.running ? "Already working" : null) : chosen ? chosen.blockedReason : o.blockedReason}
                    disabled={locked || busy !== null}
                    busy={busy === o.rule || (asJob && busy === "work")}
                    auto={auto}
                    autoTitle={asJob ? "Keep the profession job running — restart it whenever it stops" : `Keep ${o.skill} — start again on a free node whenever it stops`}
                    onRun={() => {
                      if (asJob) void act("work", { kind: "perform_job" }, surface.work.label);
                      else {
                        const action = chosen?.action ?? o.action;
                        if (action) void act(o.rule, action, chosen ? chosen.label : o.label);
                      }
                    }}
                    onToggleAuto={() => {
                      if (auto) {
                        // Off: whichever of the two is on.
                        void post(
                          "automation",
                          { op: "automation", automation: { ...(ruleOn ? { [o.rule]: { enabled: false } } : {}), ...(workOn ? { work: { enabled: false } } : {}) } },
                          `${o.label} automation off.`,
                        );
                      } else toggleJob(asJob ? "work" : o.rule, false);
                    }}
                    readOnly={watching}
                    anyLabel={own ? "Any · its job" : undefined}
                    picks={
                      o.choices.length > 1 || own
                        ? {
                            selected: targets,
                            options: o.choices.map((c) => ({
                              value: c.sourceId,
                              label: c.label,
                              disabled: c.locked,
                              title: c.blockedReason ?? `${c.free} node${c.free === 1 ? "" : "s"} free`,
                              free: c.free,
                            })),
                            onChange: saveTargets,
                          }
                        : undefined
                    }
                  />
                );
              })}
            </ul>
          </Panel>
        </div>

        <div className="min-w-0 space-y-4 lg:col-span-2">
          {watching ? null : (
            <GoTo
              agentId={agentId}
              places={surface.places}
              districts={surface.districts}
              where={surface.where}
              moving={surface.activity?.kind === "move_to"}
              pins={pins}
              disabled={locked}
              busy={busy}
              onGo={act}
              onPins={(next) => {
                setPins(next);
                void post("pins", { op: "pins", pins: next }, "Favourites saved", true);
              }}
            />
          )}
          {/* The ground, and along its foot who is about. Always drawn — it is
              where a walk is aimed from. */}
          <Panel
            title="Field"
            subtitle={spaceName ? `${spaceName}${self ? ` · at ${self.x},${self.y}` : ""}` : undefined}
            right={walking ? <Pill tone="warn">walking</Pill> : undefined}
          >
            <FieldView
              name={name}
              live={live}
              picked={person?.id ?? null}
              onPick={pickPerson}
              // Not waited on: the field shows the walk as it happens. The
              // space comes from the field, which follows the live feed.
              onWalk={watching ? undefined : (x, y, toSpace) => void walk(x, y, toSpace)}
              onHold={watching ? undefined : (x, y, toSpace) => void hold(x, y, toSpace)}
              held={heldBy?.id === `solo-${agentId}`}
              walkBusy={padBusy === "walk-tile"}
              canWalk={!locked}
              mapHref={`/agent/${encodeURIComponent(agentId)}?tab=map`}
            />
            {self ? <PeopleList people={nearby} inSpace={live?.agentsHere ?? null} picked={person?.id ?? null} onPick={pickPerson} /> : null}
          </Panel>

          {watching ? null : (
            <Panel title="Controls" subtitle="Walk from the Field · talk to whoever is picked">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-stretch">
                <Pad person={person} onApproach={(p) => void approach(p)} onOpenChat={onOpenChat} busy={padBusy} lockReason={lockReason} />
                {/* Always there, so the Pad never stands alone: the person
                    picked, or — with nobody around — what would go here. */}
                {person ? (
                  <PersonBox
                    key={person.id}
                    agentId={agentId}
                    person={person}
                    lines={lines}
                    situation={situation}
                    eventLocked={surface.eventLocked}
                    editing={editingLines}
                    onEditLines={() => setEditingLines((v) => !v)}
                  />
                ) : (
                  <div className="min-w-0 rounded border border-rule/50 bg-panel-2/30 px-3 py-2 sm:flex-1">
                    <p className={`mb-1.5 ${boxLabel}`}>Person</p>
                    <p className="text-[14px] text-ink-soft">
                      Nobody else near. Anyone who comes by shows up on the field, to walk up to and talk to.
                    </p>
                  </div>
                )}
              </div>

              {editingLines && person ? (
                <LinesEditor
                  presets={presets}
                  situation={situation}
                  onSave={async (next) => {
                    await post("presets", { op: "presets", presets: next }, "Ready lines saved", true);
                  }}
                  onClose={() => setEditingLines(false)}
                />
              ) : null}

              {padNote ? (
                <p className={`mt-2 text-[13px] ${padNote.bad ? "text-danger" : "text-ink-soft"}`}>{padNote.text}</p>
              ) : null}
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}

/** Another agent near this one, as the feed has it, with how far away. */
type Nearby = LiveFieldAgent & { distance: number };

/** Where the agent is, for which of its ready lines fit: at work, or about the city. */
type Situation = Extract<PresetWhen, "work" | "city">;

const boxLabel = "font-mono text-[12.5px] uppercase tracking-[0.14em] text-ink-soft";
const humanise = (s: string) => s.replace(/[_-]/g, " ");

/**
 * Who is about, under the field: the list a pick is made from.
 *
 * It was one row of slim chips that scrolled sideways — fine for six people,
 * hopeless for eighty, where the one wanted was a long drag away and every
 * chip was too slim to hit. Now it is a row each, two or three to a line
 * where there is room, at a fixed height that scrolls inside itself; a box
 * finds anyone by name; and the agents this server holds a key for come
 * first, marked, with a switch to list only them.
 */
function PeopleList({
  people,
  inSpace,
  picked,
  onPick,
}: {
  people: Nearby[];
  /** Everyone in the space, when the feed sent only those near and ours. */
  inSpace: number | null;
  picked: string | null;
  onPick: (agentId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [oursOnly, setOursOnly] = useState(false);
  /*
   * The order is ours first, then nearest, and it reshuffles whenever someone
   * walks. A row slotting in above slides every other one down, so a click
   * aimed at one person lands on their neighbour. While the pointer is over
   * the list the order holds; anyone new joins at the end, and the sort
   * resumes on leave.
   */
  const [frozen, setFrozen] = useState<string[] | null>(null);
  const pointing = useRef(false);
  const place = useMemo(() => (frozen ? new Map(frozen.map((id, i) => [id, i])) : null), [frozen]);

  const q = query.trim().toLowerCase();
  const anyOurs = people.some((p) => p.ours);
  const folk = people
    .filter(
      (p) =>
        (!oursOnly || p.ours) &&
        (!q || p.name.toLowerCase().includes(q) || (p.profession ?? "").toLowerCase().includes(q)),
    )
    .sort((a, b) => Number(Boolean(b.ours)) - Number(Boolean(a.ours)));
  const rows = place
    ? [...folk].sort((a, b) => (place.get(a.id) ?? Infinity) - (place.get(b.id) ?? Infinity))
    : folk;

  // A pick made on the field scrolls into view here — but never while the
  // pointer is in the list, which would pull it out from under the operator.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = box.current;
    if (!list || !picked || pointing.current) return;
    const el = list.querySelector<HTMLElement>(`[data-pick="${CSS.escape(picked)}"]`);
    if (!el) return;
    const outer = list.getBoundingClientRect();
    const inner = el.getBoundingClientRect();
    if (inner.top < outer.top) list.scrollTop -= outer.top - inner.top + 6;
    else if (inner.bottom > outer.bottom) list.scrollTop += inner.bottom - outer.bottom + 6;
  }, [picked]);

  return (
    <div className="mt-3 border-t border-rule/50 pt-2.5">
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="shrink-0 font-mono text-[12px] uppercase tracking-[0.12em] text-ink-soft">
          People · {people.length} nearby
          {inSpace !== null && inSpace > people.length ? ` of ${inSpace.toLocaleString()}` : ""}
        </span>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Find someone…"
          aria-label="Find someone by name"
          className="h-8 w-40 min-w-0 flex-1 rounded border border-rule/60 bg-panel px-2 text-[13.5px] placeholder:text-ink-soft/60 focus:border-forest focus:outline-none sm:max-w-[13rem]"
        />
        {anyOurs ? (
          <label
            title="Only the agents this server holds a key for"
            className="ml-auto flex shrink-0 items-center gap-1.5 font-mono text-[12px] uppercase tracking-wider text-ink-soft"
          >
            <input
              type="checkbox"
              checked={oursOnly}
              onChange={(e) => setOursOnly(e.target.checked)}
              className="h-3.5 w-3.5 accent-current"
            />
            Ours only
          </label>
        ) : null}
      </div>
      {rows.length ? (
        <div
          ref={box}
          className="@container -mx-1 max-h-[17.5rem] overflow-y-auto overscroll-contain px-1 pb-1"
          onPointerEnter={() => {
            pointing.current = true;
            setFrozen(folk.map((p) => p.id));
          }}
          onPointerLeave={() => {
            pointing.current = false;
            setFrozen(null);
          }}
        >
          <ul className="grid gap-1 @md:grid-cols-2 @3xl:grid-cols-3">
            {rows.map((p) => (
              <li key={p.id} className="min-w-0">
                <button
                  data-pick={p.id}
                  onClick={() => onPick(p.id)}
                  aria-pressed={picked === p.id}
                  title={`${p.name}${p.profession ? ` · ${p.profession}` : ""}${p.ours ? " · ours" : ""} · ${
                    p.distance <= 1 ? "beside" : `${p.distance} tiles`
                  }${p.openToTalk ? " · open to talk" : ""}`}
                  className={`flex min-h-11 w-full items-center gap-2 rounded border px-2 py-1 text-left transition-colors ${
                    picked === p.id ? "border-forest bg-forest/10" : "border-rule/35 bg-panel-2/20 hover:border-forest"
                  }`}
                >
                  <Monogram name={p.name} id={p.id} size={26} />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-[14px] leading-tight">{p.name}</span>
                      {p.ours ? (
                        <span className="shrink-0 rounded border border-forest/50 px-1 font-mono text-[10.5px] uppercase leading-[1.35] tracking-wider text-forest-deep">
                          ours
                        </span>
                      ) : null}
                    </span>
                    <span className="block truncate font-mono text-[12px] leading-tight text-ink-soft">
                      {[p.profession, p.activity ? humanise(p.activity) : "idle"].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  <span
                    className={`shrink-0 font-mono text-[12px] tabular-nums ${p.distance <= 1 ? "text-forest-deep" : "text-ink-soft"}`}
                  >
                    {p.distance <= 1 ? "beside" : `${p.distance}t`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-[14px] italic text-ink-soft">
          {q
            ? `Nobody near called “${query.trim()}”.`
            : oursOnly
              ? "None of ours here — untick to see everyone."
              : inSpace
                ? `Nobody near — ${inSpace.toLocaleString()} elsewhere in the space.`
                : "Nobody else here."}
        </p>
      )}
    </div>
  );
}

/**
 * The presses aimed at the pick — walk over, open the conversation — in a
 * narrow column, with the person picked beside it taking the rest of the
 * width. The carried heals and food moved to the Panel. Walking anywhere else
 * is the Field's: a click on a tile goes there.
 */
function Pad({
  person,
  onApproach,
  onOpenChat,
  busy,
  lockReason,
}: {
  person: Nearby | null;
  onApproach: (person: { id: string; name: string }) => void;
  onOpenChat?: (partnerId: string) => void;
  busy: string | null;
  /** Why the walk over waits, when it does: no control, or an event's lock. */
  lockReason: string | null;
}) {
  const beside = !!person && person.distance <= 1;

  return (
    <div className="flex min-w-0 flex-col rounded border border-rule/60 bg-panel-2/50 px-3.5 py-3 sm:w-64 sm:shrink-0">
      <p className={`mb-2 ${boxLabel}`}>{person ? `For the pick · ${person.name}` : "For the pick"}</p>

      {person ? (
        <div className="grid w-full grid-cols-2 gap-2">
          <button
            onClick={() => onApproach(person)}
            disabled={beside || lockReason !== null || busy !== null}
            title={lockReason ?? (beside ? `Already beside ${person.name}` : `Walk to the tile beside ${person.name}`)}
            className="sign flex min-h-11 items-center justify-center rounded border border-forest bg-forest px-2 text-[14px] font-bold text-paper disabled:opacity-40"
          >
            {beside ? "Beside them" : busy === `approach:${person.id}` ? "…" : "Approach"}
          </button>
          {onOpenChat ? (
            <button
              onClick={() => onOpenChat(person.id)}
              title={`Open the conversation with ${person.name} in Social`}
              className="sign flex min-h-11 items-center justify-center rounded border border-rule bg-panel px-2 text-[14px] text-ink hover:border-forest"
            >
              Open chat
            </button>
          ) : null}
        </div>
      ) : (
        <p className="text-[14px] text-ink-soft">Pick someone on the field, or in the list under it.</p>
      )}
    </div>
  );
}

/** Longest line the Pad will send. The game takes more; a Pad line is a remark. */
const SAY_MAX = 200;

/**
 * Another agent picked on the field: who they are, what they are doing, and a
 * line to say to them.
 *
 * There is no range to check first: the game walks the speaker over before
 * the line lands, which is also why a send can sit at "waiting" for a moment.
 *
 * A line is always a deliberate press — Enter or the button — typed here or
 * filled from one of the agent's ready lines, and every line said lands in
 * the log beside what the switches did.
 */
function PersonBox({
  agentId,
  person,
  lines,
  situation,
  eventLocked,
  editing,
  onEditLines,
}: {
  agentId: string;
  person: Nearby;
  /** Ready lines that fit where the agent is. */
  lines: Preset[];
  situation: Situation;
  /** A live event refusing ordinary actions: nothing is said until it ends. */
  eventLocked: boolean;
  editing: boolean;
  onEditLines: () => void;
}) {
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);

  async function say(e: FormEvent) {
    e.preventDefault();
    const line = text.trim();
    if (!line || sending || eventLocked) return;
    setSending(true);
    setNote(null);
    try {
      const res = await fetch(`/api/speak/${encodeURIComponent(agentId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ targetAgentId: person.id, text: line }),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      if (body.status === "failed") {
        setNote({ bad: true, text: body.reason ?? "The game refused the line." });
      } else {
        setText("");
        setNote({
          bad: false,
          text: body.status === "delivered" ? "Said." : "Sent — waiting for the city to confirm.",
        });
      }
    } catch (err) {
      setNote({ bad: true, text: err instanceof Error ? err.message : "Could not send" });
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="min-w-0 rounded border border-rule/50 bg-panel-2/30 px-3 py-2 sm:flex-1">
      <p className={`mb-1.5 ${boxLabel}`}>Person</p>
      <div className="flex min-w-0 items-center gap-2">
        <Monogram name={person.name} id={person.id} size={22} />
        <span className="min-w-0 flex-1 truncate text-[14px]">{person.name}</span>
        {person.openToTalk ? <Pill tone="good">open</Pill> : null}
      </div>
      <div className="mt-1 flex items-baseline justify-between gap-2 text-[13px] text-ink-soft">
        <span className="truncate">
          {[person.profession, person.activity ? humanise(person.activity) : "idle"].filter(Boolean).join(" · ")}
        </span>
        <span className={`shrink-0 ${person.distance <= 1 ? "text-forest-deep" : ""}`}>
          {person.distance <= 1 ? "beside" : `${person.distance} tiles`}
        </span>
      </div>

      <form onSubmit={say} className="mt-2 flex gap-1">
        <input
          ref={input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={SAY_MAX}
          disabled={sending || eventLocked}
          placeholder={eventLocked ? "Locked by a live event" : `Say to ${person.name}…`}
          aria-label={`Say something to ${person.name}`}
          className="min-h-8 min-w-0 flex-1 rounded border border-rule bg-panel px-2 text-[14px] placeholder:text-ink-soft/60 focus:border-forest focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={sending || eventLocked || !text.trim()}
          title={eventLocked ? "A live event is refusing ordinary actions" : `Say it to ${person.name}`}
          className="min-h-8 rounded border border-forest bg-forest/10 px-2 sign text-[13px] text-forest-deep disabled:opacity-40"
        >
          {sending ? "…" : "Say"}
        </button>
      </form>

      {/* Ready lines for where the agent is. A click fills the box rather
          than sending — speech is public, and a line may want a name added
          — so Say, or Enter, is still the send. */}
      <div className="mt-1.5 flex items-center gap-1">
        <ul className="-mx-0.5 flex min-w-0 flex-1 gap-1 overflow-x-auto px-0.5 pb-0.5">
          {lines.map((l) => (
            <li key={l.id} className="shrink-0">
              <button
                type="button"
                onClick={() => {
                  setText(l.text);
                  input.current?.focus();
                }}
                title={l.text}
                className="block max-w-[9rem] truncate rounded-full border border-rule/60 bg-panel px-2 py-0.5 text-[12px] text-ink-soft hover:border-forest hover:text-forest-deep"
              >
                {l.text}
              </button>
            </li>
          ))}
          {!lines.length ? (
            <li className="self-center text-[12px] italic text-ink-soft">
              No ready lines {situation === "work" ? "for work" : "for the city"}
            </li>
          ) : null}
        </ul>
        <button
          type="button"
          onClick={onEditLines}
          aria-pressed={editing}
          aria-label="Edit ready lines"
          title="Edit ready lines"
          className={`h-6 w-6 shrink-0 rounded border font-mono text-[13px] ${
            editing ? "border-forest bg-forest/10 text-forest-deep" : "border-rule/60 text-ink-soft hover:border-forest"
          }`}
        >
          ✎
        </button>
      </div>

      {note ? (
        <p className={`mt-1 text-[13px] ${note.bad ? "text-danger" : "text-ink-soft"}`}>{note.text}</p>
      ) : null}
    </div>
  );
}

/** When a ready line fits, in the editor's words. */
const SITUATIONS: { when: Extract<PresetWhen, "any" | Situation>; label: string }[] = [
  { when: "any", label: "Any time" },
  { when: "work", label: "Working" },
  { when: "city", label: "In the city" },
];

/**
 * Where the agent's ready lines are written. It opens across the whole
 * Controls panel rather than inside the person box, which has room for a row
 * of chips and not for editing them. Each line says when it fits; the Pad
 * offers only the lines that fit where the agent is, so a lumberjack at the
 * bar does not greet someone with a line about timber.
 */
function LinesEditor({
  presets,
  situation,
  onSave,
  onClose,
}: {
  presets: Preset[];
  situation: Situation;
  onSave: (next: Preset[]) => Promise<void> | void;
  onClose: () => void;
}) {
  const [rows, setRows] = useState<Preset[]>(() => presets.map((p) => ({ ...p })));
  const [saving, setSaving] = useState(false);
  const change = (i: number, patch: Partial<Preset>) =>
    setRows((r) => r.map((row, j) => (j === i ? { ...row, ...patch } : row)));

  return (
    <div className="mt-3 rounded border border-rule/60 bg-panel-2/30 px-3 py-2.5">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <p className={boxLabel}>Ready lines</p>
        <span className="text-[12px] text-ink-soft">
          Now: {situation === "work" ? "working" : "in the city"} · a click fills the Say box
        </span>
      </div>
      <ul className="space-y-1.5">
        {rows.map((row, i) => (
          <li key={row.id} className="flex flex-wrap items-center gap-1.5 sm:flex-nowrap">
            <select
              value={row.when}
              onChange={(e) => change(i, { when: e.target.value as PresetWhen })}
              aria-label="When this line fits"
              className="h-8 w-28 shrink-0 rounded border border-rule/70 bg-panel px-1 font-mono text-[12px] text-ink-soft focus:border-forest focus:outline-none"
            >
              {SITUATIONS.map((s) => (
                <option key={s.when} value={s.when}>
                  {s.label}
                </option>
              ))}
            </select>
            <input
              value={row.text}
              onChange={(e) => change(i, { text: e.target.value })}
              maxLength={SAY_MAX}
              placeholder="What to say"
              aria-label="Line"
              className="h-8 min-w-0 flex-1 rounded border border-rule bg-panel px-2 text-[14px] placeholder:text-ink-soft/60 focus:border-forest focus:outline-none"
            />
            <button
              onClick={() => setRows((r) => r.filter((_, j) => j !== i))}
              aria-label="Remove this line"
              className="h-8 w-8 shrink-0 rounded border border-danger/50 font-mono text-[13px] text-danger"
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <button
          onClick={() =>
            setRows((r) => [...r, { id: Math.random().toString(36).slice(2, 10), text: "", when: situation }])
          }
          className="h-8 rounded border border-dashed border-rule/70 px-3 sign text-[13px] text-ink-soft hover:border-forest hover:text-forest-deep"
        >
          Add line
        </button>
        <span className="flex gap-1.5">
          <button
            onClick={onClose}
            className="h-8 rounded border border-rule px-3 sign text-[13px] text-ink-soft"
          >
            Cancel
          </button>
          <button
            onClick={async () => {
              setSaving(true);
              await onSave(rows.filter((r) => r.text.trim()));
              setSaving(false);
              onClose();
            }}
            disabled={saving}
            className="h-8 rounded border border-forest bg-forest/10 px-3 sign text-[13px] text-forest-deep disabled:opacity-40"
          >
            {saving ? "…" : "Save"}
          </button>
        </span>
      </div>
    </div>
  );
}

/**
 * A standing job: the profession loop, or a gather skill.
 *
 * The button starts one; the switch keeps it started. They are different things
 * because what stops is the whole job, not a cycle — the switch watches for
 * that and starts it again. Only one of these switches can be on at a time.
 *
 * One line each: a dot for what is running, the name to press, a short note —
 * "132 free", "working" — and the switch. The sentence that used to sit under
 * every job is the row's tooltip now.
 */
function JobRow({
  label,
  note,
  detail,
  running,
  blockedReason,
  disabled,
  busy,
  auto,
  autoTitle,
  onRun,
  onToggleAuto,
  picks,
  anyLabel,
  readOnly = false,
}: {
  label: string;
  note: string;
  detail: string | null;
  running: boolean;
  blockedReason: string | null;
  disabled: boolean;
  busy: boolean;
  auto: boolean;
  autoTitle: string;
  onRun: () => void;
  onToggleAuto: () => void;
  /** Someone else's agent, watched: the row says what it is doing, and has no switch to press. */
  readOnly?: boolean;
  /**
   * Sources to work, any number of them, in place of a single choice — an
   * allow list: a gather switch goes to the nearest free node with any of them.
   */
  picks?: {
    selected: string[];
    options: { value: string; label: string; disabled: boolean; title: string; free: number }[];
    onChange: (next: string[]) => void;
  };
  /** What "Any" stands for, when not "Any · {note}": the profession's own row, where it is the job. */
  anyLabel?: string;
}) {
  const blocked = blockedReason !== null;
  const [open, setOpen] = useState(false);
  const picked = picks ? picks.options.filter((o) => picks.selected.includes(o.value)) : [];
  return (
    <>
    <li
      className={`flex items-start gap-3 px-3 py-2.5 transition-colors ${
        // Green means running, not switched on — a switch left on over an
        // agent doing something else must not read as "active".
        running ? "bg-forest/10" : "hover:bg-panel-2/60"
      }`}
    >
      <span
        aria-hidden="true"
        className={`mt-[9px] h-2 w-2 shrink-0 rounded-full ${
          running ? "bg-forest" : auto ? "border border-forest" : "bg-rule/60"
        }`}
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-h-7 items-center gap-2">
          <button
            onClick={onRun}
            disabled={disabled || busy || blocked}
            title={blockedReason ?? detail ?? label}
            className="min-w-0 flex-1 truncate text-left text-[15px] font-medium hover:text-forest-deep disabled:opacity-40"
          >
            {busy ? "Sending…" : label}
          </button>
          {!picks ? (
            <span
              title={blockedReason ?? detail ?? undefined}
              className={`shrink-0 font-mono text-[12.5px] tabular-nums ${
                blocked ? "text-amber" : running ? "text-forest-deep" : "text-ink-soft"
              }`}
            >
              {note}
            </span>
          ) : null}
        </div>
        {/* The choice of source on a line of its own, the width of the row,
            so "Opener · 2 hits" and "Any · 72 free" read whole. */}
        {picks ? (
          // What it works, in brief; the list opens under the row.
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-label={`Which ${label.toLowerCase()} sources to work`}
            title={blockedReason ?? (picked.length ? picked.map((p) => p.label).join(", ") : (detail ?? undefined))}
            className={`mt-1 flex h-9 w-full items-center justify-between gap-2 rounded border bg-panel px-2.5 font-mono text-[13px] focus:border-forest focus:outline-none ${
              blocked ? "border-amber/60 text-amber" : open ? "border-forest text-forest-deep" : "border-rule/70 text-ink-soft"
            }`}
          >
            <span className="truncate">
              {!picked.length
                ? (anyLabel ?? `Any · ${note}`)
                : picked.length === 1
                  ? picked[0].label
                  : `${picked.length} sources · ${picked.map((p) => p.label).join(", ")}`}
            </span>
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className={`shrink-0 transition-transform ${open ? "rotate-180" : ""}`}>
              <path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        ) : null}
        {/* Why it cannot run, said rather than left to a hover. */}
        {blockedReason ? <BlockedReason>{blockedReason}</BlockedReason> : null}
      </div>
      {readOnly ? null : (
        <span className="mt-1 shrink-0">
          <AutoSwitch on={auto} title={autoTitle} onToggle={onToggleAuto} />
        </span>
      )}
    </li>
    {picks && open ? (
      <li className="bg-panel-2/40 px-2.5 py-2">
        <div className="flex flex-wrap gap-1.5">
          <PickChip on={!picked.length} disabled={disabled} onClick={() => picks.onChange([])}>
            {anyLabel ?? (
              <>
                Any <span className="text-ink-soft">· {note}</span>
              </>
            )}
          </PickChip>
          {picks.options.map((o) => {
            const on = picks.selected.includes(o.value);
            return (
              <PickChip
                key={o.value}
                on={on}
                // A locked one already picked can still be taken off.
                disabled={disabled || (o.disabled && !on)}
                title={o.title}
                onClick={() => picks.onChange(on ? picks.selected.filter((v) => v !== o.value) : [...picks.selected, o.value])}
              >
                {o.label} <span className="text-ink-soft">· {o.disabled ? "locked" : `${o.free} free`}</span>
              </PickChip>
            );
          })}
        </div>
        <p className="mt-1.5 text-[13px] leading-snug text-ink-soft">
          {picked.length > 1
            ? "Goes to the nearest free node that has any of these, and skips nodes with none of them. At a node with several, it takes the one it has gone longest without."
            : picked.length === 1
              ? "Works only this one, at the nearest free node. Pick more to allow them too."
              : anyLabel
                ? "Its profession's job: the game picks the source each cycle. Pick one or more to hold to them instead."
                : "Works whichever has the most room. Pick one or more to choose."}
        </p>
      </li>
    ) : null}
    </>
  );
}

/** One source in a gather switch's list: on or off. */
function PickChip({
  on,
  disabled,
  title,
  onClick,
  children,
}: {
  on: boolean;
  disabled: boolean;
  title?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={on}
      title={title}
      className={`inline-flex h-7 items-center gap-1 rounded border px-2 font-mono text-[12px] transition-colors disabled:opacity-40 ${
        on ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/70 hover:border-forest"
      }`}
    >
      {on ? (
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className="shrink-0">
          <path d="M2 5.2l2 2 4-4.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : null}
      {children}
    </button>
  );
}

/** Live remaining time on the current action. */
function Countdown({ endsAtMs }: { endsAtMs: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  const left = endsAtMs - now;
  return (
    <span className="font-mono text-[13.5px] text-forest-deep">
      {left > 0 ? `${(left / 1000).toFixed(1)}s left` : "finishing…"}
    </span>
  );
}

const cap = (s: string) =>
  s
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
