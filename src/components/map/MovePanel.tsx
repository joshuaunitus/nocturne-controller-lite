"use client";

import { useMemo, useState } from "react";
import { cleanTime } from "@/lib/mcity/cues";
import type { MapModel } from "@/lib/maps/model";
import { stepsFrom, walkableGrid, walkTime } from "@/lib/maps/walk";
import type { Cell } from "@/lib/mcity/routing";
import { LineBadge } from "../primitives";
import { chip, mini, small, Switch } from "../controls";
import { useBeat } from "./CueForm";
import { ToolIcon } from "./icons";
import { RunStatus } from "./RunStatus";
import { clockTime, nextMinute, placeName, same, smallInput, timeIn, type RunView, type StageTick, type Tick } from "./shared";

/**
 * Moving one agent, precisely: where it is and what holds it; a tile to walk
 * to — picked on the map or typed — walked to now, walked to and held there,
 * or set off for at a time of day to the second; a tile at a time with the
 * pad (or Shift and the arrow keys on the map); and every way out of the
 * space, a press away.
 *
 * Held means its own plan has it — "Held by the Map": its switches wait, and
 * a shove off its tile is walked back. A walk that is not held is a plain
 * walk, the same as on the Controller tab: its work may take it off again.
 */

type Self = NonNullable<StageTick["self"]>;

export interface MoveActions {
  /** A plain walk to a tile, as on the Controller tab: a plan that holds it lets it go. */
  walk: (c: Cell) => void;
  /** Walked there by its own plan, and held there. */
  hold: (c: Cell) => void;
  /** Set off for a tile at a time of day, from where it stands, and held where it gets to. */
  walkAt: (c: Cell, at: string) => void;
  /** Its own plan let go: given back as it was, or to stay where it stands. */
  letGo: (here: boolean) => void;
  stopRun: (runId: string) => void;
  clearRun: (runId: string) => void;
  focusSelf: () => void;
}

export function MovePanel({
  name,
  color,
  self,
  model,
  shownSpaceId,
  picked,
  onPick,
  onWalkTool,
  runs,
  tick,
  busy,
  act,
  canControl,
  holding,
  onHolding,
}: {
  name: string;
  color: string;
  self: Self | null;
  /** Walks hold it where they go: kept by the Map tab, so a step from the map's keys does the same. */
  holding: boolean;
  onHolding: (v: boolean) => void;
  /** The space on show; its own when it is where the agent is. */
  model: MapModel | null;
  shownSpaceId: string | null;
  picked: Cell | null;
  onPick: (c: Cell | null) => void;
  /** Put the map's tool to picking a tile to walk to. */
  onWalkTool: () => void;
  /** This agent's walks along a path or to a time, under way or just ended. */
  runs: RunView[];
  tick: Tick | null;
  busy: boolean;
  act: MoveActions;
  /** This server holds a key for it: it can be moved from here. */
  canControl: boolean;
}) {
  const [xy, setXy] = useState({ x: "", y: "" });
  const [timed, setTimed] = useState(false);
  const [at, setAt] = useState(nextMinute());
  const [badAt, setBadAt] = useState(false);
  useBeat(1000, timed);
  const here = self?.at ?? null;
  const held = self?.held ?? null;
  const inSpace = !!here && !!model && here.spaceId === model.id;
  const W = model?.width ?? 0;
  const H = model?.height ?? 0;
  const walk = useMemo(() => (model ? walkableGrid(model.tiles, W, H) : null), [model, W, H]);
  const field2 = useMemo(() => (walk && inSpace && here ? stepsFrom(walk, W, H, here.y * W + here.x) : null), [walk, inSpace, here?.x, here?.y, W, H]); // eslint-disable-line react-hooks/exhaustive-deps
  const period = tick?.data.stage.clock.periodMs ?? 500;
  const distance = (c: Cell) => (field2 ? field2[c.y * W + c.x] : -1);
  const open = (c: Cell) => !!walk && c.x >= 0 && c.y >= 0 && c.x < W && c.y < H && walk[c.y * W + c.x] === 1;

  const go = (c: Cell) => (holding ? act.hold(c) : act.walk(c));
  const step = (dx: number, dy: number) => {
    if (!here) return;
    const c = { x: here.x + dx, y: here.y + dy };
    if (open(c)) go(c);
  };
  const typed = (() => {
    const x = Number(xy.x);
    const y = Number(xy.y);
    return xy.x !== "" && xy.y !== "" && Number.isInteger(x) && Number.isInteger(y) ? { x, y } : null;
  })();
  const pickedSteps = picked ? distance(picked) : -1;
  const atClean = cleanTime(at);
  const arrive = picked && atClean && pickedSteps >= 0 ? clockTime(nextOf(atClean) + pickedSteps * period) : null;

  const pad = "flex h-10 w-10 items-center justify-center rounded border border-rule bg-paper text-[17px] text-ink transition-colors hover:border-forest hover:text-forest-deep disabled:opacity-35";
  const heading = `mb-1 block ${small}`;

  const exits = useMemo(() => {
    if (!model) return [];
    const seen = new Set<string>();
    return model.doors
      .filter((d) => !seen.has(d.to) && seen.add(d.to))
      .map((d) => {
        const c = { x: Math.floor(d.x), y: Math.floor(d.y) };
        const inside = [c, { x: d.x0, y: d.y0 }, { x: d.x1, y: d.y1 }].find((t) => open(t)) ?? c;
        return { d, tile: inside, steps: field2 ? field2[inside.y * W + inside.x] : -1 };
      })
      .sort((a, b) => Number(b.d.toKind === "district") - Number(a.d.toKind === "district") || (a.steps < 0 ? 1e9 : a.steps) - (b.steps < 0 ? 1e9 : b.steps));
  }, [model, field2, W]); // eslint-disable-line react-hooks/exhaustive-deps

  const doing = !here
    ? ""
    : here.idle
      ? "standing"
      : here.destination && !same(here.destination, here)
        ? `→ ${here.destination.x},${here.destination.y}`
        : (here.activity ?? "busy").replace(/[_-]/g, " ").replace(/:(?=\S)/, ": ");
  const place = here && model && inSpace ? placeName(model, here) : null;

  return (
    <div className="space-y-3.5">
      {/* Where it is, and what holds it. */}
      <div>
        {here ? (
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color }} />
            <p className="min-w-0 flex-1 text-[14px] leading-snug">
              <span className="font-mono">{here.x},{here.y}</span>
              <span className="text-ink-soft"> · {doing}</span>
              {place ? <span className="block truncate text-[12.5px] text-ink-soft">{place}</span> : null}
              {!inSpace && model ? <span className="block text-[12.5px] text-ink-soft">Not in the space on show</span> : null}
            </p>
            <button type="button" onClick={act.focusSelf} className={mini} title={`Show ${name} on the map`}>
              <ToolIcon name="target" size={13} />
            </button>
          </div>
        ) : (
          <p className="text-[13.5px] text-ink-soft">{name} is not on the live map.</p>
        )}
        {held ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 rounded-r border-l-4 border-amber bg-panel-2 px-2.5 py-1.5 text-[13px] leading-snug">
            {held.solo ? (
              <>
                <span className="min-w-0 flex-1" title="Its switches wait while it is held">
                  Held{held.slot ? ` at ${held.slot.x},${held.slot.y}` : ""}
                  {held.state && held.state !== "placed" && held.state !== "cued" ? ` · ${held.state}` : ""}
                </span>
                <button type="button" disabled={busy} onClick={() => act.letGo(false)} className={mini} title="Its switches as they were: its work picks up again">
                  Let go
                </button>
                <button type="button" disabled={busy} onClick={() => act.letGo(true)} className={mini} title="Stays where it stands; only eating and healing come back on">
                  Here
                </button>
              </>
            ) : (
              <span title="A walk from here takes it out of that">Held by “{held.by}”{held.state ? ` · ${held.state}` : ""}</span>
            )}
          </div>
        ) : null}
      </div>

      {!canControl ? (
        <p className="text-[13.5px] text-ink-soft">No key for {name} here: watch only.</p>
      ) : (
        <>
          {/* Where to. */}
          <div>
            <span className={heading}>Walk to</span>
            <div className="flex flex-wrap items-center gap-1.5">
              <input value={xy.x} onChange={(e) => setXy({ ...xy, x: e.target.value.replace(/\D/g, "") })} placeholder="x" aria-label="x" inputMode="numeric" className={`${smallInput} w-14`} />
              <input value={xy.y} onChange={(e) => setXy({ ...xy, y: e.target.value.replace(/\D/g, "") })} placeholder="y" aria-label="y" inputMode="numeric" className={`${smallInput} w-14`} />
              <button type="button" disabled={!typed} onClick={() => typed && onPick(typed)} className={mini}>
                Pick
              </button>
              <button type="button" onClick={onWalkTool} className={mini} title="Click a tile on the map to walk to">
                <ToolIcon name="walk" size={13} /> On map
              </button>
            </div>
            {picked ? (
              <p className="mt-1.5 text-[13.5px] leading-snug">
                <span className="font-mono">{picked.x},{picked.y}</span>
                <span className="text-ink-soft">
                  {" · "}
                  {!inSpace
                    ? "another space"
                    : pickedSteps < 0
                      ? "no way on foot"
                      : same(picked, here)
                        ? "where it stands"
                        : `${pickedSteps} tiles · ${walkTime(pickedSteps, period)}`}
                </span>
                <button type="button" onClick={() => onPick(null)} aria-label="Clear the tile" className="ml-1.5 text-ink-soft hover:text-ink">
                  ×
                </button>
              </p>
            ) : null}

            <div className="mt-2 flex items-center justify-between gap-3" title="Held: its switches wait, and it is walked back if shoved">
              <span className="text-[13.5px]">Hold it there</span>
              <Switch on={holding} onChange={onHolding} label="Hold it where it walks to" />
            </div>

            <div className="mt-2 flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={busy || !picked || (!holding && (!inSpace || pickedSteps < 0)) || !open(picked)}
                onClick={() => picked && go(picked)}
                className="inline-flex min-h-8 items-center gap-1.5 rounded border border-forest bg-forest px-3 sign text-[12.5px] font-bold text-paper disabled:opacity-40"
              >
                <ToolIcon name="walk" size={13} />
                {holding ? "Walk & hold" : "Walk"}
              </button>
              <button
                type="button"
                aria-pressed={timed}
                disabled={!picked || !inSpace}
                onClick={() => setTimed(!timed)}
                title="Set off at a time of day, to the second"
                className={`inline-flex min-h-8 items-center gap-1.5 rounded border px-3 sign text-[12.5px] disabled:opacity-40 ${timed ? "border-forest text-forest-deep" : "border-rule text-ink"}`}
              >
                <ToolIcon name="clock" size={13} />
                At…
              </button>
            </div>

            {timed && picked && inSpace ? (
              <div className="mt-2 space-y-1.5 rounded border border-rule/70 bg-panel-2/40 p-2">
                <div className="flex flex-wrap items-center gap-1">
                  <input
                    value={at}
                    onChange={(e) => {
                      setAt(e.target.value);
                      setBadAt(false);
                    }}
                    onBlur={() => setBadAt(!cleanTime(at))}
                    placeholder="21:30:00"
                    aria-label="Time of day it sets off, to the second"
                    aria-invalid={badAt}
                    className={`${smallInput} w-[6.25rem]`}
                  />
                  {[
                    { label: "+30s", at: () => timeIn(30) },
                    { label: "+1m", at: () => timeIn(60) },
                    { label: ":00", at: nextMinute, hint: "The next whole minute" },
                  ].map((o) => (
                    <button key={o.label} type="button" title={o.hint} onClick={() => setAt(o.at())} className={`${chip(false)} min-h-7 px-2 text-[12.5px]`}>
                      {o.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    disabled={busy || !atClean || pickedSteps < 1}
                    onClick={() => atClean && act.walkAt(picked, atClean)}
                    title="Leaves on the dot, and is held where it gets to"
                    className="ml-auto inline-flex min-h-7 items-center rounded border border-forest bg-forest/10 px-2.5 sign text-[12px] text-forest-deep disabled:opacity-40"
                  >
                    Set
                  </button>
                </div>
                {badAt ? <p className="text-[12.5px] text-danger">A time of day, as 21:30:00.</p> : null}
                {atClean ? (
                  <p className="font-mono text-[12px] text-ink-soft">
                    leaves {atClean}
                    {arrive ? ` · there ~${arrive}` : ""}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>

          {runs.length ? (
            <div className="space-y-2">
              {runs.map((r) => (
                <RunStatus key={r.id} run={r} busy={busy} onStop={() => act.stopRun(r.id)} onClear={() => act.clearRun(r.id)} />
              ))}
            </div>
          ) : null}

          {/* A tile at a time. */}
          <div className="flex items-center gap-3">
            <div className="grid grid-cols-3 gap-1" role="group" aria-label="Step a tile">
              <span />
              <button type="button" aria-label="Step up" disabled={busy || !inSpace || !here || !open({ x: here.x, y: here.y - 1 })} onClick={() => step(0, -1)} className={pad}>
                ↑
              </button>
              <span />
              <button type="button" aria-label="Step left" disabled={busy || !inSpace || !here || !open({ x: here.x - 1, y: here.y })} onClick={() => step(-1, 0)} className={pad}>
                ←
              </button>
              <button type="button" aria-label="Stop where it is" title="Stop where it is" disabled={busy || !inSpace || !here} onClick={() => here && go({ x: here.x, y: here.y })} className={pad}>
                ■
              </button>
              <button type="button" aria-label="Step right" disabled={busy || !inSpace || !here || !open({ x: here.x + 1, y: here.y })} onClick={() => step(1, 0)} className={pad}>
                →
              </button>
              <span />
              <button type="button" aria-label="Step down" disabled={busy || !inSpace || !here || !open({ x: here.x, y: here.y + 1 })} onClick={() => step(0, 1)} className={pad}>
                ↓
              </button>
              <span />
            </div>
            <p className="text-[12.5px] leading-snug text-ink-soft">
              <span className={`${small} block`}>Step</span>
              Or <kbd className="rounded-[3px] border border-b-2 border-rule px-1 font-mono text-[11px]">Shift</kbd> + arrows on the map
            </p>
          </div>
        </>
      )}

      {/* Every way out of here. */}
      {exits.length && shownSpaceId ? (
        <div>
          <span className={heading}>Ways out</span>
          <ul className="divide-y divide-rule/40">
            {exits.map(({ d, tile, steps }) => (
              <li key={d.to} className="flex min-h-9 items-center gap-2 py-0.5">
                <LineBadge district={d.toDistrict ?? d.toName} size={18} />
                <span className="min-w-0 flex-1 truncate text-[13.5px]" title={`${d.toKind === "district" ? "District" : "Building"} · door at ${tile.x},${tile.y}`}>
                  {d.toName}
                </span>
                {steps >= 0 ? <span className="shrink-0 font-mono text-[12px] text-ink-soft">{steps}</span> : null}
                <button type="button" onClick={() => onPick(tile)} className={mini} title="Pick its door to walk to">
                  Pick
                </button>
                {canControl && inSpace && steps >= 0 ? (
                  <button type="button" disabled={busy} onClick={() => act.walk(tile)} className={mini} title={`Walk through to ${d.toName}`}>
                    Go
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** When a time of day next comes round, by this machine's clock. */
function nextOf(at: string): number {
  const [h, m, s] = at.split(":").map(Number);
  const d = new Date();
  d.setHours(h, m, s, 0);
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
  return d.getTime();
}
