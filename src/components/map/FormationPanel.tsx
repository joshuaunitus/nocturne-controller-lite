"use client";

import { useState, type ReactNode } from "react";
import { cueLine, pathKey, pathName, type Cue } from "@/lib/mcity/cues";
import { FACING_TURN, FACING_WORDS, FACINGS, type Facing } from "@/lib/mcity/facing";
import type { Placement, PlacementRun } from "@/lib/mcity/placements";
import { Empty, LineBadge, Pill } from "../primitives";
import { card, chip, Confirm, field, mini, miniDanger, SaveMark, small, type Saving } from "../controls";
import { CueForm } from "./CueForm";
import { FormationThumb } from "./FormationThumb";
import { ToolIcon } from "./icons";
import { RunStatus } from "./RunStatus";
import { pathsAt, refOf, type CueDraft, type Draft, type PlacementsApi, type RunView, type StagePath, type Tick } from "./shared";

/**
 * Group: several of ours called to one place in a set formation. A
 * formation is an exact tile for each agent in one space, and the way each
 * faces there: sent, each travels there, walks its own way to its tile —
 * stepping in from behind it, so it faces its way — and is held until let
 * go. Any of them whose tile is on a path can be given a cue: follow a
 * patrol a set number of tiles behind, walk a route at a time of day, or set
 * off on a press.
 *
 * The formation is laid out on the map — a marker picked there or here,
 * dragged, nudged, turned or taken out — and kept with Save. What it is
 * doing while it runs is shown agent by agent.
 */

const STATE_TONE: Record<string, "good" | "warn" | "muted" | "danger"> = {
  placed: "good",
  cued: "good",
  walking: "warn",
  travelling: "muted",
  failed: "danger",
  left: "muted",
};

const STEPS: Record<Facing, [number, number]> = { up: [0, -1], right: [1, 0], down: [0, 1], left: [-1, 0] };

export interface FormationActions {
  pick: (p: Placement) => void;
  startNew: () => void;
  close: () => void;
  rename: (name: string) => void;
  setSpace: (spaceId: string) => void;
  /** Pick an agent's tile to work on, on the map and here; null lets go. */
  select: (agentId: string | null) => void;
  /** Have the next tile clicked on the map be this agent's; `all`: then the next without one, and on. Null puts it down. */
  place: (agentId: string | null, all?: boolean) => void;
  /** Move one agent's tile a step — or, for null, the whole formation. */
  nudge: (agentId: string | null, dx: number, dy: number) => void;
  /** The way one faces — or, for null, every one. Null for the way: any way will do. */
  face: (agentId: string | null, facing: Facing | null) => void;
  remove: (agentId: string) => void;
  undo: () => void;
  save: () => void;
  go: () => void;
  release: (here: boolean) => void;
  turnAgain: () => void;
  routes: () => void;
  deletePlan: () => void;
  asTheyStand: (spaceId: string) => void;
  setCues: (cues: Cue[]) => void;
  goCues: (cueIds: string[], rehearse: boolean) => void;
  stopRun: (runId: string) => void;
  clearRun: (runId: string) => void;
}

export function FormationPanel({
  data,
  error,
  draft,
  dirty,
  canUndo,
  placing,
  placeAll,
  selected,
  run,
  runs,
  paths,
  tick,
  busy,
  note,
  cueSave,
  nameOf,
  colorOf,
  markOf,
  waysFor,
  act,
}: {
  data: PlacementsApi | null;
  error: string | null;
  draft: Draft | null;
  dirty: boolean;
  canUndo: boolean;
  /** The agent the next click on the map places, if any. */
  placing: string | null;
  placeAll: boolean;
  /** The agent whose tile is picked. */
  selected: string | null;
  /** The open formation's run, while its agents are held on their tiles. */
  run: PlacementRun | null;
  /** The open formation's cues under way or just ended. */
  runs: RunView[];
  /** The paths of the formation's space. */
  paths: StagePath[];
  tick: Tick | null;
  busy: string | null;
  note: { bad: boolean; text: string } | null;
  cueSave: Saving;
  nameOf: (id: string) => string;
  colorOf: (id: string) => string;
  markOf: (id: string) => string | undefined;
  /** Each way an agent's tile could face, with what stops it: null for a way it can. */
  waysFor: (agentId: string) => Record<Facing, string | null>;
  act: FormationActions;
}) {
  const [standOpen, setStandOpen] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const plans = (data?.placements ?? []).filter((p) => !p.solo);
  const spaceOf = (id: string) => data?.spaces.find((s) => s.id === id);
  const agents = data?.agents ?? [];
  const noteLine = note ? <p className={`text-[13.5px] ${note.bad ? "text-danger" : "text-ink-soft"}`}>{note.text}</p> : null;

  /* ---------- The list ---------- */

  if (!draft) {
    // Where ours stand now, by space, for keeping it as a formation: the most of ours first.
    const standing = (() => {
      const counts = new Map<string, number>();
      for (const a of agents) if (a.where) counts.set(a.where.spaceId, (counts.get(a.where.spaceId) ?? 0) + 1);
      return [...counts.entries()]
        .map(([id, n]) => ({ space: spaceOf(id), n }))
        .filter((x): x is { space: PlacementsApi["spaces"][number]; n: number } => !!x.space)
        .sort((a, b) => b.n - a.n || a.space.name.localeCompare(b.space.name));
    })();
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={small}>Formations</span>
          <span className="flex gap-1.5">
            <button type="button" onClick={() => setStandOpen((v) => !v)} aria-expanded={standOpen} disabled={!standing.length || busy !== null} className={mini} title="Keep where ours stand now as a new formation">
              As they stand
            </button>
            <button type="button" onClick={act.startNew} className="inline-flex min-h-7 items-center gap-1 rounded border border-forest bg-forest px-2.5 sign text-[12px] font-bold text-paper hover:opacity-90">
              <span aria-hidden="true">+</span> New
            </button>
          </span>
        </div>
        {standOpen ? (
          <ul className="space-y-1 rounded border border-rule/60 bg-panel-2 p-1.5">
            {standing.map(({ space, n }) => (
              <li key={space.id}>
                <button
                  type="button"
                  onClick={() => {
                    setStandOpen(false);
                    act.asTheyStand(space.id);
                  }}
                  disabled={busy !== null}
                  className="flex min-h-9 w-full items-center gap-2 rounded px-2 text-left hover:bg-panel disabled:opacity-40"
                >
                  <LineBadge district={space.district} size={18} />
                  <span className="min-w-0 flex-1 truncate text-[14.5px]">{space.name}</span>
                  <span className="font-mono text-[13px] text-ink-soft">{n}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {noteLine}
        {!data ? (
          <Empty>{error ?? "Loading…"}</Empty>
        ) : plans.length ? (
          <ul className="space-y-1.5">
            {plans.map((p) => {
              const running = data.runs.some((r) => r.id === p.id);
              const cues = p.cues?.length ?? 0;
              const turned = p.slots.filter((s) => s.facing).length;
              return (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => act.pick(p)}
                    className={`${card} flex w-full items-center gap-3 px-2 py-2 text-left transition-colors hover:border-forest/60 hover:bg-panel-2/70`}
                  >
                    <FormationThumb slots={p.slots} colorOf={colorOf} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <LineBadge district={spaceOf(p.spaceId)?.district} size={16} />
                        <span className="truncate text-[14.5px] font-medium">{p.name}</span>
                      </span>
                      <span className="mt-0.5 block text-[12.5px] leading-snug text-ink-soft">
                        {spaceOf(p.spaceId)?.name ?? p.spaceId} · {p.slots.length} {p.slots.length === 1 ? "agent" : "agents"}
                        {turned ? ` · ${turned} facing` : ""}
                        {cues ? ` · ${cues} ${cues === 1 ? "cue" : "cues"}` : ""}
                      </span>
                    </span>
                    {running ? <Pill tone="good">running</Pill> : <span aria-hidden="true" className="text-ink-soft">›</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <Empty>No formations yet. New lays one out on the map.</Empty>
        )}
      </div>
    );
  }

  /* ---------- One formation ---------- */

  const editable = !run;
  const inIt = draft.slots;
  const outOf = agents.filter((a) => !inIt.some((s) => s.agentId === a.id));
  const anyFacing = inIt.some((s) => s.facing);
  const withCue = inIt.filter((s) => draft.cues.some((c) => c.agentId === s.agentId));
  const idleCues = draft.cues.filter((c) => {
    const r = runs.find((x) => x.id === c.id);
    return !r || r.endedAtMs !== null;
  });
  const canRun = !!draft.id && !dirty && cueSave !== "saving";
  const newCue = (agentId: string, path: StagePath): Cue => ({
    id: `cue-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    agentId,
    path: refOf(path),
    pass: 0,
    start: path.kind === "patrol" ? { kind: "pass", gap: 1 } : { kind: "hand" },
    laps: 1,
    tiles: "prefer",
    then: "mark",
  });
  const swapCue = (next: Cue) => act.setCues(draft.cues.map((c) => (c.id === next.id ? next : c)));
  const placed = run ? run.agents.filter((a) => a.state === "placed").length : 0;

  return (
    <div className="space-y-4">
      {/* Back, and how it stands: new, changed, saved or running. */}
      <div className="flex flex-wrap items-center gap-2">
        {dirty && !run ? (
          <Confirm label="← Formations" sure="Leave it unsaved" onConfirm={act.close} className={mini} title="Its changes are not saved yet" />
        ) : (
          <button type="button" onClick={act.close} className={mini}>
            ← Formations
          </button>
        )}
        <span className="ml-auto flex items-center gap-1.5">
          {run ? (
            <Pill tone="good">{`running · ${placed} of ${run.agents.length} in place`}</Pill>
          ) : (
            <>
              <span className={`sign text-[12.5px] ${dirty ? "text-amber" : "text-ink-soft"}`}>{!draft.id ? "Not saved yet" : dirty ? "Unsaved changes" : ""}</span>
              {!dirty && draft.id ? <SaveMark state={cueSave} /> : null}
              <button type="button" onClick={act.undo} disabled={!canUndo || busy !== null} className={`${mini} gap-1`} title="Undo the last change (Ctrl+Z on the map)">
                <ToolIcon name="undo" size={13} /> Undo
              </button>
              <button
                type="button"
                onClick={act.save}
                disabled={busy !== null || (!dirty && !!draft.id)}
                className={
                  dirty || !draft.id
                    ? "inline-flex min-h-7 items-center rounded border border-forest bg-forest px-2.5 sign text-[12px] font-bold text-paper hover:opacity-90 disabled:opacity-40"
                    : mini
                }
              >
                {busy === "save" ? "…" : "Save"}
              </button>
            </>
          )}
        </span>
      </div>

      {/* Name and space. */}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block">
          <span className={`mb-1 block ${small}`}>Name</span>
          <input value={draft.name} disabled={!editable} onChange={(e) => act.rename(e.target.value)} className={`${field} h-9 py-0 disabled:opacity-60`} />
        </label>
        <label className="block">
          <span className={`mb-1 block ${small}`}>Space</span>
          <select
            value={draft.spaceId}
            disabled={!editable}
            onChange={(e) => act.setSpace(e.target.value)}
            className="h-9 w-full rounded border border-rule bg-paper px-2 text-[14.5px] disabled:opacity-60"
            title={inIt.length ? "Changing the space clears the tiles" : undefined}
          >
            {spacesByDistrict(data?.spaces ?? []).map(([district, spaces]) => (
              <optgroup key={district} label={district}>
                {spaces.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} · {s.kind}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
      </div>

      {/* The formation: a row an agent; the picked one opens its tools. */}
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
          <span className={small}>
            Formation · {inIt.length} {run ? "held" : inIt.length === 1 ? "agent" : "agents"}
          </span>
          {editable && inIt.length ? (
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span className="flex items-center gap-1" role="group" aria-label="Face all">
                <span className="mr-0.5 text-[12px] text-ink-soft">Face all</span>
                {FACINGS.map((f) => (
                  <IconPress key={f} label={`Every one faces ${FACING_WORDS[f]}`} on={inIt.every((s) => s.facing === f)} onPress={() => act.face(null, f)}>
                    <Chevron way={f} />
                  </IconPress>
                ))}
                <IconPress label="Any way will do, for every one" on={inIt.every((s) => !s.facing)} onPress={() => act.face(null, null)}>
                  <AnyWay />
                </IconPress>
              </span>
              <span className="flex items-center gap-1" role="group" aria-label="Shift the formation">
                <span className="mr-0.5 text-[12px] text-ink-soft">Shift</span>
                {(["left", "up", "down", "right"] as const).map((f) => (
                  <IconPress key={f} label={`Move the whole formation a tile ${f}`} onPress={() => act.nudge(null, STEPS[f][0], STEPS[f][1])}>
                    <Chevron way={f} />
                  </IconPress>
                ))}
              </span>
            </span>
          ) : null}
        </div>

        {inIt.length ? (
          <ul className="space-y-1">
            {inIt.map((slot) => {
              const id = slot.agentId;
              const r = run?.agents.find((x) => x.agentId === id) ?? null;
              const isSel = selected === id;
              const moving = placing === id;
              return (
                <li key={id}>
                  <div className={`flex items-center gap-1.5 rounded border px-1.5 py-1 transition-colors ${isSel ? "border-forest bg-forest/10" : moving ? "border-amber bg-amber/10" : "border-rule/50 hover:border-rule"}`}>
                    <button
                      type="button"
                      onClick={() => act.select(isSel ? null : id)}
                      aria-pressed={isSel}
                      aria-label={`${nameOf(id)}, ${slot.x},${slot.y}, ${slot.facing ? `faces ${FACING_WORDS[slot.facing]}` : "any way"}${isSel ? ", picked" : ""}`}
                      className="flex min-h-8 min-w-0 flex-1 items-center gap-2 px-0.5 text-left"
                      title={isSel ? "Let go" : `Pick ${nameOf(id)}: move, turn or take out`}
                    >
                      <Mark color={colorOf(id)} mark={markOf(id)} />
                      <span className="min-w-0 flex-1 truncate text-[14.5px]">{nameOf(id)}</span>
                      <span className="shrink-0 font-mono text-[12.5px] text-ink-soft">
                        {slot.x},{slot.y}
                      </span>
                      <FacingBadge facing={slot.facing ?? null} faced={r ? (r.faced ?? null) : undefined} color={colorOf(id)} />
                    </button>
                    {r ? (
                      <span title={r.note ?? undefined} className="shrink-0">
                        <Pill tone={STATE_TONE[r.state] ?? "muted"}>{stateWord(r)}</Pill>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => act.remove(id)}
                        aria-label={`Take ${nameOf(id)} out of the formation`}
                        title="Take out (Undo puts it back)"
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded text-ink-soft hover:bg-danger/10 hover:text-danger"
                      >
                        <ToolIcon name="close" size={14} />
                      </button>
                    )}
                  </div>
                  {r?.note && r.state !== "cued" ? <p className="mt-0.5 pl-9 text-[12.5px] leading-snug text-ink-soft">{r.note}</p> : null}
                  {isSel && editable ? (
                    <SlotTools
                      name={nameOf(id)}
                      facing={slot.facing ?? null}
                      ways={waysFor(id)}
                      moving={moving}
                      onNudge={(dx, dy) => act.nudge(id, dx, dy)}
                      onFace={(f) => act.face(id, f)}
                      onMove={() => act.place(moving ? null : id)}
                      onRemove={() => act.remove(id)}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="rounded border border-dashed border-rule/70 px-3 py-3 text-[13.5px] text-ink-soft">
            Nobody in it yet. Add an agent below, then click its tile on the map.
          </p>
        )}

        {/* Who could be in it, and isn't. */}
        {editable && outOf.length ? (
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <span className="mr-0.5 text-[12px] text-ink-soft">Add</span>
            {outOf.map((a) => {
              const on = placing === a.id;
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => act.place(on ? null : a.id)}
                  aria-pressed={on}
                  aria-label={on ? `${a.name}: click its tile on the map` : `Add ${a.name}`}
                  className={`${chip(on)} gap-1.5 pl-1`}
                  title={on ? "Click its tile on the map — or here again to put it down" : a.where ? `In ${a.where.spaceName} at ${a.where.x},${a.where.y}` : "Not on the live map"}
                >
                  <Mark color={colorOf(a.id)} mark={markOf(a.id)} small />
                  {a.name}
                </button>
              );
            })}
            {outOf.length > 1 ? (
              <button type="button" onClick={() => act.place(placeAll ? null : outOf[0].id, true)} aria-pressed={placeAll} className={mini} title="Click a tile for each in turn">
                {placeAll ? "Stop placing" : "Place all in turn"}
              </button>
            ) : null}
          </div>
        ) : null}

        {anyFacing ? (
          <p className="text-[12.5px] leading-snug text-ink-soft">
            An agent faces the way of its last step, so each walks in from behind its tile. Whoever opens the city after they arrive sees them face down until they move again: Turn again steps them out and back in.
          </p>
        ) : null}
      </section>

      {/* Send them, or let them go. */}
      <div className="flex flex-wrap items-center gap-1.5">
        {run ? (
          <>
            <button type="button" onClick={() => act.release(false)} disabled={busy !== null} className={mini} title="Give them back: their switches as they were">
              Release
            </button>
            <button type="button" onClick={() => act.release(true)} disabled={busy !== null} className={mini} title="Give them back to stay where they are; work stays off until All On">
              Release here
            </button>
            {anyFacing ? (
              <button type="button" onClick={act.turnAgain} disabled={busy !== null} className={mini} title="Each with a way to face steps out behind its tile and back in, so whoever is watching sees it face its way">
                {busy === "turn-again" ? "…" : "Turn again"}
              </button>
            ) : null}
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={act.go}
              disabled={busy !== null || !inIt.length}
              className="inline-flex min-h-8 items-center gap-1.5 rounded border border-forest bg-forest px-3 sign text-[12.5px] font-bold text-paper hover:opacity-90 disabled:opacity-40"
              title="Saves it, takes these agents over and puts each on its tile"
            >
              <ToolIcon name="walk" size={14} />
              {busy === "go" ? "…" : "Go"}
            </button>
            <button type="button" onClick={act.routes} disabled={busy !== null || !inIt.length} className={mini} title="Each agent's way to its tile, drawn without moving anyone">
              Routes
            </button>
            {draft.id ? (
              <span className="ml-auto">
                <Confirm label="Delete" sure="Delete it" onConfirm={act.deletePlan} disabled={busy !== null} />
              </span>
            ) : null}
          </>
        )}
      </div>
      {noteLine}

      {/* Cues: what each does from its tile. */}
      {inIt.length ? (
        <section className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className={small}>Cues</span>
            {withCue.length > 1 ? (
              <span className="flex gap-1.5">
                <button type="button" disabled={busy !== null || !canRun || !idleCues.length} onClick={() => act.goCues(idleCues.map((c) => c.id), true)} className={mini} title="Every cue with stand-ins: nobody is moved">
                  Rehearse all
                </button>
                <button type="button" disabled={busy !== null || !canRun || !idleCues.length} onClick={() => act.goCues(idleCues.map((c) => c.id), false)} className={mini} title="Sends the formation if it is not running; each sets off as its cue says — on a press, all together once all are on their marks">
                  Start all
                </button>
              </span>
            ) : null}
          </div>
          {!canRun && draft.cues.length ? <p className="text-[12.5px] text-ink-soft">Saved with the formation.</p> : null}
          <ul className="space-y-2">
            {inIt.map((slot) => {
              const id = slot.agentId;
              const on = pathsAt(paths, slot);
              const cue = draft.cues.find((c) => c.agentId === id) ?? null;
              if (!cue && !on.length) return null;
              const path = cue && cue.path.kind !== "way" ? (paths.find((p) => p.key === pathKey(cue.path)) ?? null) : null;
              const places = path ? (on.find((o) => o.path.key === path.key)?.places ?? []) : [];
              const r = cue ? (runs.find((x) => x.id === cue.id) ?? null) : null;
              const running = !!r && r.endedAtMs === null;
              const isOpen = open === id;
              const off = cue && !places.length;
              return (
                <li key={id} className={`${card} px-2.5 py-2`}>
                  <div className="flex items-start gap-2">
                    <Mark color={colorOf(id)} mark={markOf(id)} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14.5px] font-medium">{nameOf(id)}</span>
                      <span className="block text-[13px] leading-snug text-ink-soft">{cue ? cueLine(cue) : `On ${on.map((o) => o.path.name).join(", ")}`}</span>
                    </span>
                    {cue ? (
                      <button type="button" onClick={() => setOpen(isOpen ? null : id)} aria-expanded={isOpen} className={`${mini} shrink-0`}>
                        {isOpen ? "Done" : "Change"}
                      </button>
                    ) : null}
                  </div>
                  {!cue ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {on.map((o) => (
                        <button
                          key={o.path.key}
                          type="button"
                          disabled={busy !== null}
                          onClick={() => {
                            act.setCues([...draft.cues.filter((c) => c.agentId !== id), newCue(id, o.path)]);
                            setOpen(id);
                          }}
                          className={chip(false)}
                        >
                          + {o.path.kind === "patrol" ? "Follow" : "Walk"} {o.path.name}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {off ? <p className="mt-2 text-[12.5px] text-amber">Its tile is off {pathName(cue.path)}.</p> : null}
                  {cue && isOpen ? (
                    <div className="mt-2.5 space-y-2.5">
                      <CueForm
                        value={{ start: cue.start, laps: cue.laps, tiles: cue.tiles, then: cue.then, pass: cue.pass }}
                        onChange={(d: CueDraft) => swapCue({ ...cue, ...d })}
                        path={path}
                        places={places}
                        tick={tick}
                        disabled={running}
                      />
                      <div className="flex justify-end">
                        <Confirm
                          label="Remove cue"
                          sure="Remove it"
                          onConfirm={() => {
                            act.setCues(draft.cues.filter((c) => c.id !== cue.id));
                            setOpen(null);
                          }}
                          disabled={running}
                        />
                      </div>
                    </div>
                  ) : null}
                  {cue && !running ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <button type="button" disabled={busy !== null || !canRun || !!off} onClick={() => act.goCues([cue.id], true)} className={mini}>
                        Rehearse
                      </button>
                      <button type="button" disabled={busy !== null || !canRun || !!off} onClick={() => act.goCues([cue.id], false)} className={mini} title="Sends the formation if it is not running, then sets off as the cue says">
                        <ToolIcon name="walk" size={13} /> Start
                      </button>
                    </div>
                  ) : null}
                  {r ? (
                    <div className="mt-2">
                      <RunStatus run={r} busy={busy !== null} onStop={() => act.stopRun(r.id)} onClear={() => act.clearRun(r.id)} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {!draft.cues.length && !inIt.some((s) => pathsAt(paths, s).length) ? <p className="text-[12.5px] text-ink-soft">None of their tiles is on a path, so none can be given a cue.</p> : null}
        </section>
      ) : null}

      {editable && inIt.length ? (
        <p className="border-t border-rule/50 pt-2.5 text-[12px] leading-relaxed text-ink-soft">
          On the map: click a marker to pick it, drag it to move it. With one picked, the arrow keys nudge it, R turns it, Delete takes it out; Shift and an arrow shifts them all. Ctrl+Z undoes.
        </p>
      ) : null}
    </div>
  );
}

/* ---------- Its parts ---------- */

/** An agent's mark: its colour, and its number as on every list. */
function Mark({ color, mark, small: little = false }: { color: string; mark?: string; small?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center rounded-full font-mono font-bold text-white ${little ? "h-[18px] w-[18px] text-[10.5px]" : "h-5 w-5 text-[11px]"}`}
      style={{ background: color }}
    >
      {mark}
    </span>
  );
}

/** A chevron pointing a way. */
function Chevron({ way, size = 14 }: { way: Facing; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" style={{ transform: `rotate(${FACING_TURN[way]}deg)` }}>
      <path d="M5.5 15l6.5-6.5 6.5 6.5" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** No way in particular. */
function AnyWay({ size = 14 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="6" fill="none" stroke="currentColor" strokeWidth={2.2} strokeDasharray="3 3" />
    </svg>
  );
}

/** A small square press with an icon in it, lit when it is the one picked. */
function IconPress({
  label,
  on = false,
  disabled = false,
  why,
  onPress,
  big = false,
  children,
}: {
  label: string;
  on?: boolean;
  disabled?: boolean;
  /** Why it can't be pressed, said on hover. */
  why?: string | null;
  onPress: () => void;
  big?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      title={why ?? label}
      disabled={disabled}
      onClick={onPress}
      className={`inline-flex shrink-0 items-center justify-center rounded border transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${big ? "h-8 w-8" : "h-7 w-7"} ${
        on ? "border-forest bg-forest text-paper" : "border-rule/70 bg-paper text-ink hover:border-forest hover:text-forest-deep"
      }`}
    >
      {children}
    </button>
  );
}

/** The way a tile faces, at a glance — and, while it runs, whether the agent is seen to face it. */
function FacingBadge({ facing, faced, color }: { facing: Facing | null; faced?: Facing | null; color: string }) {
  if (!facing) {
    return (
      <span title="Any way will do" className="flex h-6 w-6 shrink-0 items-center justify-center text-ink-soft/70">
        <AnyWay size={13} />
      </span>
    );
  }
  const seen = faced === undefined ? null : faced === facing;
  return (
    <span
      title={`Faces ${FACING_WORDS[facing]}${seen === null ? "" : seen ? " — and does" : " — not yet seen to"}`}
      className="relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full border"
      style={{ borderColor: color, color, background: seen ? `${color}22` : undefined }}
    >
      <Chevron way={facing} size={13} />
      {seen ? <span aria-hidden="true" className="absolute -right-1 -bottom-1 rounded-full bg-paper text-[10px] leading-none text-forest-deep">✓</span> : null}
    </span>
  );
}

/** Where each press sits in a three-by-three pad. */
const PAD_CELL: Record<Facing | "mid", string> = {
  up: "col-start-2 row-start-1",
  left: "col-start-1 row-start-2",
  mid: "col-start-2 row-start-2",
  right: "col-start-3 row-start-2",
  down: "col-start-2 row-start-3",
};

/** The picked agent's tools: a step each way, the way it faces, a new tile, out. */
function SlotTools({
  name,
  facing,
  ways,
  moving,
  onNudge,
  onFace,
  onMove,
  onRemove,
}: {
  name: string;
  facing: Facing | null;
  ways: Record<Facing, string | null>;
  moving: boolean;
  onNudge: (dx: number, dy: number) => void;
  onFace: (f: Facing | null) => void;
  onMove: () => void;
  onRemove: () => void;
}) {
  const cell = (f: Facing | "mid", node: ReactNode) => (
    <span key={f} className={PAD_CELL[f]}>
      {node}
    </span>
  );
  // The way it faces, no longer to be had where it stands now: said, so it can be changed.
  const why = facing ? ways[facing] : null;
  return (
    <div className="mt-1 ml-1 flex flex-wrap items-start gap-x-5 gap-y-3 rounded-b border-x border-b border-forest/40 bg-panel-2/30 px-3 pt-2.5 pb-3">
      <div>
        <span className={`mb-1 block ${small}`}>Move</span>
        <div className="grid grid-cols-3 grid-rows-3 gap-1" role="group" aria-label={`Move ${name} a tile`}>
          {FACINGS.map((f) => cell(f, <IconPress big label={`A tile ${f}`} onPress={() => onNudge(STEPS[f][0], STEPS[f][1])}><Chevron way={f} /></IconPress>))}
          {cell(
            "mid",
            <IconPress big label={moving ? "Put the new-tile pick down" : "Pick a new tile on the map"} on={moving} onPress={onMove}>
              <ToolIcon name="target" size={15} />
            </IconPress>,
          )}
        </div>
      </div>
      <div>
        <span className={`mb-1 block ${small}`}>Face</span>
        <div className="grid grid-cols-3 grid-rows-3 gap-1" role="group" aria-label={`The way ${name} faces`}>
          {FACINGS.map((f) =>
            cell(
              f,
              <IconPress big label={`Faces ${FACING_WORDS[f]}`} on={facing === f} disabled={!!ways[f] && facing !== f} why={ways[f]} onPress={() => onFace(facing === f ? null : f)}>
                <Chevron way={f} />
              </IconPress>,
            ),
          )}
          {cell(
            "mid",
            <IconPress big label="Any way will do" on={!facing} onPress={() => onFace(null)}>
              <AnyWay />
            </IconPress>,
          )}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 basis-32 flex-col items-start gap-1.5 pt-5">
        <button type="button" onClick={onMove} aria-pressed={moving} className={moving ? `${mini} border-amber text-ink` : mini}>
          {moving ? "Click its new tile…" : "New tile on the map"}
        </button>
        <button type="button" onClick={onRemove} className={miniDanger}>
          Take {name} out
        </button>
        <p className="text-[12px] leading-snug text-ink-soft">{facing ? `Steps in from behind, so it faces ${FACING_WORDS[facing]}.` : "Comes in any way."}</p>
        {why ? <p className="text-[12px] leading-snug text-danger">{why}</p> : null}
      </div>
    </div>
  );
}

/** A run's state for an agent, in a word or two. */
function stateWord(r: PlacementRun["agents"][number]): string {
  if (r.state === "cued") return "on its cue";
  if (r.state === "walking" && r.note?.startsWith("Turning")) return "turning";
  if (r.state === "walking" && r.note?.startsWith("Waiting for")) return "waiting";
  if (r.state === "placed" && r.facing && r.faced !== r.facing) return "placed · to turn";
  return r.state;
}

/** Spaces under the district each is in, the districts and the spaces in each by name; those in none last. */
function spacesByDistrict(spaces: PlacementsApi["spaces"]): [string, PlacementsApi["spaces"]][] {
  const groups = new Map<string, PlacementsApi["spaces"]>();
  for (const sp of spaces) {
    const key = sp.district ?? "Elsewhere";
    groups.set(key, [...(groups.get(key) ?? []), sp]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => Number(a === "Elsewhere") - Number(b === "Elsewhere") || a.localeCompare(b))
    .map(([d, list]) => [d, list.sort((x, y) => Number(y.kind === "district") - Number(x.kind === "district") || x.name.localeCompare(y.name))]);
}
