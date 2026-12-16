"use client";

import type { MapModel } from "@/lib/maps/model";
import { lapTicks } from "@/lib/mcity/paths";
import type { Cell } from "@/lib/mcity/routing";
import { card, Confirm, field, mini, Segmented, small, Switch } from "../controls";
import { CueForm, useBeat } from "./CueForm";
import { ToolIcon } from "./icons";
import { RunStatus } from "./RunStatus";
import { placeName, tiles, type CueDraft, type RunView, type StagePath, type Tick } from "./shared";

/**
 * Paths, and walking one: every patrol's path in the space (the game's own —
 * a preset to follow or to walk on a timetable), every route drawn on it, and
 * a way to draw another. Picked, a path shows where this agent would join it,
 * and the terms of the walk: what sets it off — the patrol passing, a time of
 * day to the second, a press — how far, how it takes a corner, and what it
 * does at the end. Rehearse walks it with a stand-in; Start sends it for real.
 */

export interface DrawState {
  /** The route being changed; none for a new one. */
  routeId: string | null;
  name: string;
  points: Cell[];
  loop: boolean;
  /** Ticks it stands at each point before going on — a stall; and each leg's pace, ticks a tile — a lag. */
  waits?: number[];
  paces?: number[];
}

/** A leg's pace, ticks a tile: the game's own, half and a third as fast, and slower still. */
const PACES = [
  { id: "1", label: "1×", hint: "A tile a tick: the game's own pace" },
  { id: "2", label: "½", hint: "A tile every two ticks" },
  { id: "3", label: "⅓", hint: "A tile every three ticks" },
  { id: "4", label: "¼", hint: "A tile every four ticks" },
] as const;

export interface RouteActions {
  select: (key: string | null) => void;
  pickJoin: () => void;
  setJoin: (c: Cell | null) => void;
  setCue: (d: CueDraft) => void;
  rehearse: () => void;
  start: () => void;
  stopRun: (runId: string) => void;
  clearRun: (runId: string) => void;
  draw: (from: StagePath | null) => void;
  setDraw: (d: DrawState) => void;
  saveDraw: () => void;
  cancelDraw: () => void;
  deleteRoute: (id: string) => void;
}

/** Ticks a drawn route's waits add, and roughly what its slower legs add, before it is saved. */
function drawExtra(d: DrawState): number {
  return (d.waits ?? []).reduce((a, b) => a + (b > 0 ? b : 0), 0);
}

/**
 * Its program, as drawn: at each point, how many ticks it stands there (a
 * stall), and how fast it takes the leg on from there (a lag). Saved with the
 * route; walked to the tick.
 */
function DrawProgram({ draw, onChange }: { draw: DrawState; onChange: (d: DrawState) => void }) {
  const legs = draw.loop ? draw.points.length : draw.points.length - 1;
  const set = (key: "waits" | "paces", i: number, v: number) => {
    const list = [...(draw[key] ?? [])];
    while (list.length < draw.points.length) list.push(key === "paces" ? 1 : 0);
    list[i] = v;
    onChange({ ...draw, [key]: list.slice(0, draw.points.length) });
  };
  return (
    <details className="rounded border border-rule/50 px-2 py-1.5">
      <summary className="cursor-pointer text-[13px]">
        Stalls and lags
        <span className="text-ink-soft">
          {" "}
          — {(draw.waits ?? []).filter((w) => w > 0).length} stand{(draw.waits ?? []).filter((w) => w > 0).length === 1 ? "" : "s"}, {(draw.paces ?? []).filter((p) => p > 1).length} slow leg
          {(draw.paces ?? []).filter((p) => p > 1).length === 1 ? "" : "s"}
        </span>
      </summary>
      <ol className="mt-1.5 max-h-56 space-y-1 overflow-y-auto">
        {draw.points.map((p, i) => (
          <li key={`${p.x},${p.y},${i}`} className="grid grid-cols-[2.6rem_minmax(0,1fr)] items-center gap-x-2 text-[12.5px]">
            <span className="font-mono text-ink-soft" title={`${p.x},${p.y}`}>
              {i + 1}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <label className="inline-flex items-center gap-1" title="Ticks it stands here before going on">
                <span className="text-ink-soft">stand</span>
                <input
                  type="number"
                  min={0}
                  max={600}
                  value={draw.waits?.[i] ?? 0}
                  onChange={(e) => set("waits", i, Math.max(0, Math.min(600, Math.round(Number(e.target.value) || 0))))}
                  className="h-7 w-14 rounded border border-rule bg-paper px-1.5 font-mono text-[12.5px]"
                  aria-label={`Ticks it stands at point ${i + 1}`}
                />
              </label>
              {i < legs ? (
                <Segmented
                  size="sm"
                  label={`Pace of the leg on from point ${i + 1}`}
                  value={String(Math.min(4, Math.max(1, draw.paces?.[i] ?? 1))) as "1" | "2" | "3" | "4"}
                  options={PACES.map((o) => ({ ...o }))}
                  onChange={(v) => set("paces", i, Number(v))}
                />
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    </details>
  );
}

/** "2:14": how long a number of ticks takes, at a tick's present length. */
const span = (ticks: number, period: number) => {
  const s = Math.round((ticks * period) / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export function RoutesPanel({
  name,
  paths,
  selected,
  join,
  joinPlaces,
  cue,
  draw,
  drawTiles,
  tick,
  model,
  runs,
  busy,
  canControl,
  act,
}: {
  name: string;
  paths: StagePath[];
  selected: StagePath | null;
  join: Cell | null;
  /** Where the join tile falls on the picked path. */
  joinPlaces: number[];
  cue: CueDraft;
  draw: DrawState | null;
  /** How long the route being drawn is, in tiles; null where a leg has no way on foot. */
  drawTiles: number | null;
  tick: Tick | null;
  model: MapModel | null;
  runs: RunView[];
  busy: boolean;
  canControl: boolean;
  act: RouteActions;
}) {
  useBeat(1000);
  const period = tick?.data.stage.clock.periodMs ?? 500;

  if (draw) {
    return (
      <div className="space-y-3">
        <div>
          <span className={small}>{draw.routeId ? "Changing a route" : "New route"}</span>
          <p className="mt-1 text-[13.5px] leading-snug text-ink-soft">Click the map to add points. Backspace takes one back.</p>
        </div>
        <input value={draw.name} onChange={(e) => act.setDraw({ ...draw, name: e.target.value })} className={`${field} h-9 py-0`} placeholder="Name it" aria-label="Route name" />
        <div className="flex items-center justify-between gap-3" title="From the last point back to the first, and round again">
          <span className="text-[14px]">Loops round</span>
          <Switch on={draw.loop} onChange={(loop) => act.setDraw({ ...draw, loop })} label="The route loops round" />
        </div>
        <p className="font-mono text-[13px] text-ink-soft">
          {draw.points.length} pt{draw.points.length === 1 ? "" : "s"}
          {draw.points.length > 1 ? (drawTiles === null ? " · no way on foot" : ` · ${tiles(drawTiles)} · ${span(drawTiles + drawExtra(draw), period)}${draw.loop ? " a lap" : ""}`) : ""}
        </p>
        {draw.points.length > 1 ? <DrawProgram draw={draw} onChange={act.setDraw} /> : null}
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            disabled={busy || draw.points.length < 2 || drawTiles === null || !draw.name.trim()}
            onClick={act.saveDraw}
            title={!draw.name.trim() ? "Name it first" : undefined}
            className="inline-flex min-h-8 items-center rounded border border-forest bg-forest px-3 sign text-[12.5px] font-bold text-paper disabled:opacity-40"
          >
            Save
          </button>
          <button type="button" disabled={!draw.points.length} onClick={() => act.setDraw({ ...draw, points: draw.points.slice(0, -1) })} className={mini}>
            <ToolIcon name="undo" size={13} /> Undo
          </button>
          <button type="button" disabled={!draw.points.length} onClick={() => act.setDraw({ ...draw, points: [] })} className={mini}>
            Clear
          </button>
          <button type="button" onClick={act.cancelDraw} className={mini}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  const running = runs.filter((r) => r.endedAtMs === null);
  const onIt = selected ? runs.filter((r) => r.pathKey === selected.key) : [];
  const busyHere = running.some((r) => !r.rehearsal);
  const others = running.filter((r) => !selected || r.pathKey !== selected.key);
  const where = join && model ? placeName(model, join) : null;

  return (
    <div className="space-y-3.5">
      <div>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className={small}>Paths</span>
          <button type="button" onClick={() => act.draw(null)} className={mini} title="Draw a route on the map">
            <ToolIcon name="draw" size={13} /> New
          </button>
        </div>
        {paths.length ? (
          <ul className="space-y-1">
            {paths.map((p) => {
              const on = selected?.key === p.key;
              const ticks = lapTicks(p.lap);
              const stands = (p.lap.holds ?? []).filter((h) => h > 0).length;
              const what = p.kind === "patrol" ? "A patrol's path" : "A route drawn here";
              return (
                <li key={p.key}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => act.select(on ? null : p.key)}
                    className={`flex w-full items-center gap-2.5 rounded border px-2.5 py-1.5 text-left transition-colors ${on ? "border-forest bg-forest/10" : "border-rule/50 hover:border-forest"}`}
                  >
                    <span aria-hidden="true" className="h-1 w-4 shrink-0 rounded-full" style={{ background: p.color }} />
                    <span className="min-w-0 flex-1 truncate text-[14.5px] font-medium">{p.name}</span>
                    <span
                      className="shrink-0 font-mono text-[12px] text-ink-soft"
                      title={`${what}: ${tiles(p.lap.cells.length)}${stands ? `, ${stands} stand${stands === 1 ? "" : "s"}` : ""}, ${span(ticks, period)} ${p.lap.loop ? "a lap" : "end to end"}`}
                    >
                      {p.lap.cells.length}
                      {stands ? `+${ticks - p.lap.cells.length}` : ""} · {span(ticks, period)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-[13.5px] text-ink-soft">No patrol here, and no route drawn yet.</p>
        )}
      </div>

      {selected ? (
        <div className={`${card} space-y-3 px-3 py-2.5`}>
          <div className="flex items-start gap-2">
            <p className="min-w-0 flex-1 text-[14px] leading-snug">
              <span className={`${small} block`}>Joins at</span>
              {join ? (
                <>
                  <span className="font-mono">{join.x},{join.y}</span>
                  {joinPlaces.length ? <span className="font-mono text-[12.5px] text-ink-soft"> · step {joinPlaces[Math.min(cue.pass, joinPlaces.length - 1)]}</span> : null}
                  {where ? <span className="block truncate text-[12.5px] text-ink-soft">{where}</span> : null}
                </>
              ) : (
                <span className="text-ink-soft">pick a tile on the path</span>
              )}
            </p>
            <button type="button" onClick={act.pickJoin} className={mini} title={`Click a tile on ${selected.name} to join there`}>
              <ToolIcon name="target" size={13} /> Pick
            </button>
          </div>

          <CueForm value={cue} onChange={act.setCue} path={selected} places={joinPlaces} tick={tick} disabled={busy} />

          {canControl ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={busy || !join || !joinPlaces.length}
                onClick={act.rehearse}
                title="A stand-in walks it on the live map, against the real clock and patrol. Nobody moves."
                className="inline-flex min-h-8 items-center rounded border border-rule px-3 sign text-[12.5px] text-ink transition-colors hover:border-forest disabled:opacity-40"
              >
                Rehearse
              </button>
              <button
                type="button"
                disabled={busy || !join || !joinPlaces.length}
                onClick={act.start}
                title={`Walks ${name} to where it joins and holds it there; it sets off as set. Orders go to the game.`}
                className="inline-flex min-h-8 items-center rounded border border-forest bg-forest px-3 sign text-[12.5px] font-bold text-paper disabled:opacity-40"
              >
                {busyHere ? "Start instead" : "Start"}
              </button>
            </div>
          ) : (
            <p className="text-[13px] text-ink-soft">No key for {name} here: watch only.</p>
          )}

          {onIt.length ? (
            <div className="space-y-2">
              {onIt.map((r) => (
                <RunStatus key={r.id} run={r} busy={busy} onStop={() => act.stopRun(r.id)} onClear={() => act.clearRun(r.id)} />
              ))}
            </div>
          ) : null}

          {selected.kind === "route" ? (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-rule/40 pt-2">
              <button type="button" onClick={() => act.draw(selected)} className={mini}>
                <ToolIcon name="draw" size={13} /> Edit
              </button>
              <Confirm label="Delete" sure="Delete it" onConfirm={() => act.deleteRoute(selected.id)} disabled={busy} />
            </div>
          ) : null}
        </div>
      ) : paths.length ? (
        <p className="text-[13px] text-ink-soft">Pick a path to walk {name} along it.</p>
      ) : null}

      {others.length ? (
        <div className="space-y-2">
          <span className={small}>Also under way</span>
          {others.map((r) => (
            <RunStatus key={r.id} run={r} busy={busy} onStop={() => act.stopRun(r.id)} onClear={() => act.clearRun(r.id)} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
