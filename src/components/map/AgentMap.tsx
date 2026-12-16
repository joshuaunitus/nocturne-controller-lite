"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { pathKey, type Cue } from "@/lib/mcity/cues";
import { TILE_LABEL, type MapModel } from "@/lib/maps/model";
import { cellsPath, nearestWalkable, stepsFrom, walkableGrid, walkTime, wayPath, wayTo } from "@/lib/maps/walk";
import { indicesOf, lapThrough } from "@/lib/mcity/paths";
import { ahead, facingOf, facingOptions, facingProblem, FACING_WORDS, FACINGS, turned, type Facing } from "@/lib/mcity/facing";
import type { Placement, Slot } from "@/lib/mcity/placements";
import { gridOf, slotProblem, type Cell } from "@/lib/mcity/routing";
import { unitColor } from "@/lib/mcity/unit-colors";
import { lineOf } from "@/lib/lines";
import { readJson } from "@/lib/http";
import { Empty, LineBadge } from "../primitives";
import type { Saving } from "../controls";
import { useEventStream } from "../useEventStream";
import { useBeat } from "./CueForm";
import { MARK } from "./Ground";
import { FormationPanel } from "./FormationPanel";
import { LayerSwatch, ToolIcon, type LayerId } from "./icons";
import { HANDLE_PX, HANDLE_R, LiveLayer, RESOURCE, SLOT_REACH, type DrawnAgent, type DrawnPath, type LiveLayerData, type ToolLayerData } from "./Live";
import { MapCanvas, type MapCanvasHandle, type MapKey } from "./MapCanvas";
import { MapFind, type FindItem } from "./MapFind";
import { MovePanel } from "./MovePanel";
import { RoutesPanel, type DrawState } from "./RoutesPanel";
import {
  AMBER,
  cellOf,
  clockTime,
  DEFAULT_CUE,
  pathsAt,
  pathsFrom,
  refOf,
  same,
  soonest,
  tiles,
  type CueDraft,
  type Draft,
  type PathView,
  type PlacementsApi,
  type StagePath,
  type StageTick,
  type Tick,
} from "./shared";
import { titleCase } from "@/lib/text";

/**
 * An agent's Map tab: its space drawn as the directory draws its maps, live
 * to the tick, with everything to move it precisely and to move several of
 * ours together.
 *
 * - Move: walk to a tile picked on the map or typed — now, held there, or
 *   setting off at a time of day to the second; a tile at a time; the ways out.
 * - Routes: the patrols' paths as presets, and routes drawn on the map; walk
 *   one from a chosen tile, following a patrol as it passes, at a set time, or
 *   on a press — rehearsed with a stand-in first, if wanted.
 * - Group: formations — plans that put several of ours on exact tiles, each
 *   facing its way — with cues that set them walking together, on one tick.
 *
 * The map follows the agent from space to space, or shows any space picked.
 */

type Panel = "move" | "routes" | "group";
type Tool = "explore" | "walk" | "draw" | "place" | "join";
type Target =
  | { kind: "agent"; id: string; name: string; x: number; y: number; ours: boolean; activity: string | null }
  | { kind: "crowd"; x: number; y: number; n: number }
  | { kind: "mover"; path: StagePath; x: number; y: number }
  | { kind: "merchant"; name: string; x: number; y: number }
  | { kind: "enemy"; id: string; x: number; y: number; available: boolean; health: number }
  | { kind: "node"; id: string; kind2: string; x: number; y: number; state: string | null; reservedBy: string | null }
  | { kind: "door"; door: MapModel["doors"][number] }
  | { kind: "plot"; plot: MapModel["plots"][number] }
  | { kind: "place"; place: MapModel["places"][number] }
  | { kind: "tile"; x: number; y: number };

const keyOf = (t: Target | null): string => {
  if (!t) return "";
  switch (t.kind) {
    case "agent":
      return `agent:${t.id}`;
    case "crowd":
      return `crowd:${t.x},${t.y}`;
    case "mover":
      return `mover:${t.path.key}`;
    case "merchant":
      return `merchant:${t.name}`;
    case "enemy":
      return `enemy:${t.id}`;
    case "node":
      return `node:${t.id}`;
    case "door":
      return `door:${t.door.id}`;
    case "plot":
      return `plot:${t.plot.id}`;
    case "place":
      return `place:${t.place.id}`;
    case "tile":
      return `tile:${t.x},${t.y}`;
  }
};

/** The tile a target stands for: its own, or the middle of what it covers. */
function tileOf(t: Target): Cell {
  switch (t.kind) {
    case "door":
      return { x: Math.floor(t.door.x), y: Math.floor(t.door.y) };
    case "plot":
      return { x: Math.floor(t.plot.x + t.plot.w / 2), y: Math.floor(t.plot.y + t.plot.h / 2) };
    case "place":
      return { x: Math.floor(t.place.cx), y: Math.floor(t.place.cy) };
    case "mover":
    case "agent":
    case "crowd":
    case "merchant":
    case "enemy":
    case "node":
    case "tile":
      return { x: t.x, y: t.y };
  }
}

type Node = { id: string; kind: string; x: number; y: number; state: string | null; reservedBy: string | null };

/** The stream's nodes, four numbers each, as objects. */
function nodesOf(t: StageTick | null): Node[] {
  if (!t) return [];
  const out: Node[] = [];
  for (let i = 0; i + 3 < t.nodes.length; i += 4) {
    const [x, y, k, s] = [t.nodes[i], t.nodes[i + 1], t.nodes[i + 2], t.nodes[i + 3]];
    out.push({ id: `${x},${y}`, kind: t.nodeKinds[k] ?? "resource", x, y, state: s === 2 ? "depleted" : null, reservedBy: s === 1 ? "someone" : null });
  }
  return out;
}

const LAYER_LABEL: Record<LayerId, string> = {
  grid: "Grid",
  labels: "Place names",
  doors: "Doors and exits",
  plots: "Building plots",
  resources: "Resources",
  merchants: "Merchants",
  enemies: "Enemies",
  agents: "Agents",
  paths: "Paths",
};

/** Paths drawn with an arrowhead about this many tiles apart, whatever their length. */
const ARROW_EVERY = 14;

export function AgentMap({ agentId }: { agentId: string }) {
  /* ---------- What is on show, and the live feed of it ---------- */

  const [follow, setFollow] = useState(true);
  const [chosen, setChosen] = useState<string | null>(null);
  const [tick, setTick] = useState<Tick | null>(null);
  const asked = follow || !chosen ? "auto" : chosen;
  const url = `/api/stage/stream?space=${encodeURIComponent(asked)}&agent=${encodeURIComponent(agentId)}`;
  useEffect(() => setTick(null), [url]);
  useEventStream(url, (d) => {
    const m = d as StageTick;
    if (m?.type === "stage") setTick({ data: m, at: performance.now() });
  });
  const spaceId = follow || !chosen ? (tick?.data.spaceId ?? null) : chosen;

  const [models, setModels] = useState<Record<string, MapModel>>({});
  const [spaces, setSpaces] = useState<{ id: string; name: string; kind: string; district: string | null }[]>([]);
  const [modelError, setModelError] = useState<string | null>(null);
  useEffect(() => {
    if (!spaceId || models[spaceId]) return;
    let cancelled = false;
    void (async () => {
      const res = await fetch(`/api/space-map/${encodeURIComponent(spaceId)}`).catch(() => null);
      const body = res ? await readJson(res).catch(() => null) : null;
      if (cancelled) return;
      if (!res?.ok || !body?.model) {
        setModelError(body?.error ?? "That space has no map.");
        return;
      }
      setModelError(null);
      setModels((m) => ({ ...m, [spaceId]: body.model as MapModel }));
      if (Array.isArray(body.spaces)) setSpaces(body.spaces);
    })();
    return () => {
      cancelled = true;
    };
  }, [spaceId, models]);
  const model = spaceId ? (models[spaceId] ?? null) : null;

  // Paths: asked for with the space, again after a route is saved, and while the feed shows a patrol not yet among them.
  const [pathViews, setPathViews] = useState<{ spaceId: string; paths: PathView[] } | null>(null);
  const [pathsAsk, setPathsAsk] = useState(0);
  const have = pathViews?.spaceId === spaceId ? pathViews.paths : null;
  const missing = !!tick && tick.data.spaceId === spaceId && tick.data.stage.movers.some((m) => !have?.some((p) => p.kind === "patrol" && p.id === m.name));
  useEffect(() => {
    if (!spaceId) return;
    let cancelled = false;
    const ask = async () => {
      const res = await fetch(`/api/stage?space=${encodeURIComponent(spaceId)}`, { cache: "no-store" }).catch(() => null);
      const body = res?.ok ? await readJson(res).catch(() => null) : null;
      if (!cancelled && body?.paths) setPathViews({ spaceId, paths: body.paths as PathView[] });
    };
    void ask();
    if (!missing) return () => void (cancelled = true);
    const t = setInterval(() => void ask(), 3_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [spaceId, missing, pathsAsk]);
  const paths = useMemo(() => pathsFrom(have ?? []), [have]);

  // Ours: who this server can move, their colours and numbers (the same on every map), and the plans.
  const [data, setData] = useState<PlacementsApi | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  const loadData = useCallback(async () => {
    try {
      const res = await fetch("/api/placements", { cache: "no-store" });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      setData(body as PlacementsApi);
      setDataError(null);
    } catch (err) {
      setDataError(err instanceof Error ? err.message : "Could not load the plans");
    }
  }, []);
  useEffect(() => {
    void loadData();
    const t = setInterval(() => {
      if (!document.hidden) void loadData();
    }, 4_000);
    return () => clearInterval(t);
  }, [loadData]);
  const agents = useMemo(() => data?.agents ?? [], [data]);
  const oursIds = useMemo(() => new Set(agents.map((a) => a.id)), [agents]);
  const colorOf = useCallback((id: string) => {
    const i = agents.findIndex((a) => a.id === id);
    return i < 0 ? AMBER : unitColor(i);
  }, [agents]);
  const markOf = useCallback((id: string) => {
    const i = agents.findIndex((a) => a.id === id);
    return i < 0 ? undefined : String(i + 1);
  }, [agents]);
  const nameOf = useCallback(
    (id: string) => agents.find((a) => a.id === id)?.name ?? tick?.data.agents.find((a) => a.id === id)?.name ?? id.replace(/^user-agent-/, ""),
    [agents, tick],
  );
  const name = nameOf(agentId);
  const color = colorOf(agentId);
  const canControl = oursIds.has(agentId);

  /* ---------- What the page is doing ---------- */

  const [panel, setPanel] = useState<Panel>("move");
  const [tool, setTool] = useState<Tool>("explore");
  const [picked, setPicked] = useState<Cell | null>(null);
  // What is pinned, and the very square clicked to pin it (none when picked from the find box).
  const [pin, setPin] = useState<{ t: Target; at: Cell | null } | null>(null);
  const pinned = pin?.t ?? null;
  const setPinned = (t: Target | null, at: Cell | null = null) => setPin(t ? { t, at } : null);
  const [hover, setHover] = useState<Target | null>(null);
  const [holding, setHolding] = useState<boolean | null>(null);
  const [selKey, setSelKey] = useState<string | null>(null);
  const [join, setJoin] = useState<Cell | null>(null);
  const [cue, setCue] = useState<CueDraft>(DEFAULT_CUE);
  const [draw, setDraw] = useState<DrawState | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [placing, setPlacing] = useState<string | null>(null);
  /** Placing every agent without a tile, one after another. */
  const [placeAll, setPlaceAll] = useState(false);
  /** The agent whose tile is picked in the formation open. */
  const [sel, setSel] = useState<string | null>(null);
  /** A marker being dragged, and the tile it is over; the agent as soon as it is pressed. */
  const [drag, setDrag] = useState<{ agentId: string; x: number; y: number } | null>(null);
  const pressed = useRef<string | null>(null);
  /** What the pointer is over in the formation: a marker to drag, or a handle to turn it. */
  const [over, setOver] = useState<"slot" | "handle" | null>(null);
  /** The formation open as it was before each change, for Undo. */
  const [history, setHistory] = useState<Draft[]>([]);
  /** The way each of ours faces, as the city's map turns it: from the steps seen on this page. */
  const facings = useRef(new Map<string, { spaceId: string | null; x: number; y: number; f: Facing | null }>());
  const [previews, setPreviews] = useState<{ agentId: string; from: Cell; waypoints: Cell[] }[] | null>(null);
  const [cueSave, setCueSave] = useState<Saving>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  const [layers, setLayers] = useState<Set<LayerId>>(() => new Set<LayerId>(["grid", "labels", "doors", "plots", "resources", "merchants", "enemies", "agents", "paths"]));
  /** Paths switched off in the Paths list, by key. The one picked in Routes shows whatever this says. */
  const [hiddenPaths, setHiddenPaths] = useState<Set<string>>(() => new Set());
  const pathsBox = useRef<HTMLDetailsElement>(null);
  // The Paths list closes on a click or tap anywhere else.
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const d = pathsBox.current;
      if (d?.open && e.target instanceof Node && !d.contains(e.target)) d.open = false;
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, []);
  const canvas = useRef<MapCanvasHandle>(null);
  useBeat(1000);

  const self = tick?.data.self ?? null;
  const here = self?.at ?? null;
  const heldByMap = self?.held?.solo === true;
  const holdOn = holding ?? heldByMap;
  const inSpace = !!here && !!model && here.spaceId === model.id;
  const W = model?.width ?? 0;
  const H = model?.height ?? 0;
  const walk = useMemo(() => (model ? walkableGrid(model.tiles, W, H) : null), [model, W, H]);
  const selfField = useMemo(() => (walk && inSpace && here ? stepsFrom(walk, W, H, here.y * W + here.x) : null), [walk, inSpace, here?.x, here?.y, W, H]); // eslint-disable-line react-hooks/exhaustive-deps
  const period = tick?.data.stage.clock.periodMs ?? 500;
  const selected = paths.find((p) => p.key === selKey) ?? null;
  const joinPlaces = useMemo(() => (selected && join ? indicesOf(selected.lap, join) : []), [selected, join]);
  const run = draft?.id ? (data?.runs.find((r) => r.id === draft.id) ?? null) : null;
  const runs = tick?.data.stage.runs ?? [];
  const myRuns = runs.filter((r) => r.agentId === agentId && (r.solo || r.rehearsal));

  // A plan open in another space shows that space.
  useEffect(() => {
    if (!draft) return;
    if (draft.spaceId !== spaceId) {
      setFollow(false);
      setChosen(draft.spaceId);
    }
  }, [draft, spaceId]);
  // A new space: nothing picked in the old one carries over.
  useEffect(() => {
    setPinned(null);
    setHover(null);
    setPicked((p) => (draft ? p : null));
    setSelKey(null);
    setJoin(null);
    setDraw(null);
    if (tool === "draw" || tool === "join") setTool("explore");
  }, [spaceId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The route being drawn, tile by tile, the game's own way between its points.
  const routing = useMemo(() => (model ? gridOf(Array.from({ length: H }, (_, y) => Array.from({ length: W }, (_, x) => ("sof".includes(model.tiles[y * W + x]) ? "g" : "G")).join(""))) : null), [model, W, H]);
  const drawLap = useMemo(() => (draw && routing && draw.points.length > 1 ? lapThrough(routing, draw.points, draw.loop) : null), [draw, routing]);
  const drawLegs = useMemo(() => {
    if (!draw || !routing || draw.points.length < 2) return { legs: "", back: "" };
    const open = lapThrough(routing, draw.points, false);
    if (!open) return { legs: "", back: "" };
    const back = draw.loop && drawLap ? cellsPath(drawLap.cells.slice(open.cells.length - 1).concat([drawLap.cells[0]])) : "";
    return { legs: cellsPath(open.cells), back };
  }, [draw, routing, drawLap]);

  /* ---------- Talking to the server ---------- */

  const send = useCallback(
    async (url: string, key: string, body: Record<string, unknown>) => {
      setBusy(key);
      setNote(null);
      try {
        const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        const out = await readJson(res);
        if (!res.ok) throw new Error(out.error ?? `Failed (${res.status})`);
        if (out?.status === "failed") throw new Error(out.detail ?? "Refused");
        return out;
      } catch (err) {
        setNote({ bad: true, text: err instanceof Error ? err.message : "Failed" });
        return null;
      } finally {
        setBusy(null);
        void loadData();
      }
    },
    [loadData],
  );

  const walkPlain = (c: Cell) => {
    if (!model) return;
    void send(`/api/control/${encodeURIComponent(agentId)}`, "walk", {
      op: "action",
      action: { kind: "move_to", destination: { spaceId: model.id, x: c.x, y: c.y } },
      confirm: false,
    }).then((out) => out && setNote({ bad: false, text: `Walking to ${c.x},${c.y}.` }));
  };
  const soloHold = (c: Cell) => {
    if (!model) return;
    void send("/api/stage", "hold", { op: "solo", agentId, spaceId: model.id, slot: c }).then((out) => out && setNote({ bad: false, text: `Walking to ${c.x},${c.y}, and held there.` }));
  };
  const walkAt = (c: Cell, at: string) => {
    if (!model || !here) return;
    const way: Cue = { id: `cue-${Date.now().toString(36)}-way`, agentId, path: { kind: "way", waypoints: [{ x: here.x, y: here.y }, c] }, pass: 0, start: { kind: "time", at }, laps: 1, tiles: "prefer", then: "end" };
    void send("/api/stage", "walk-at", { op: "solo", agentId, spaceId: model.id, slot: { x: here.x, y: here.y }, cue: way }).then(
      (out) => out && setNote({ bad: false, text: `Sets off for ${c.x},${c.y} at ${at}, to the tick.` }),
    );
  };
  const letGo = (hereToo: boolean) =>
    void send("/api/stage", "let-go", { op: "solo-release", agentId, here: hereToo }).then((out) => {
      if (!out) return;
      setHolding(null);
      setNote({ bad: false, text: out.note ?? "Let go: its switches as they were." });
    });
  const stopRun = (runId: string) => void send("/api/stage", "stop", { op: "stop", runId });
  const clearRun = (runId: string) => void send("/api/stage", "clear", { op: "clear", runId });

  const routeGo = (rehearse: boolean) => {
    if (!model || !selected || !join) return;
    const c: Cue = { id: `cue-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, agentId, path: refOf(selected), ...cue };
    void send("/api/stage", rehearse ? "rehearse" : "start", { op: "solo", agentId, spaceId: model.id, slot: join, cue: c, rehearse }).then((out) => {
      if (!out) return;
      setNote({ bad: false, text: rehearse ? "Rehearsing: the dashed ring is a stand-in. Nobody moves." : `${name} walks to its mark, and sets off as set.` });
    });
  };

  const saveRoute = () => {
    if (!draw || !model) return;
    void send("/api/routes", "route-save", {
      op: "save",
      route: {
        id: draw.routeId ?? undefined,
        name: draw.name,
        spaceId: model.id,
        waypoints: draw.points,
        loop: draw.loop,
        waits: (draw.waits ?? []).slice(0, draw.points.length),
        paces: (draw.paces ?? []).slice(0, draw.points.length),
      },
    }).then((out) => {
      if (!out?.route) return;
      setDraw(null);
      setTool("explore");
      setPathsAsk((n) => n + 1);
      setSelKey(`route:${out.route.id}`);
      setJoin(draw.points[0]);
      setCue({ ...DEFAULT_CUE });
      setNote({ bad: false, text: `Saved “${out.route.name}”, ${tiles(out.route.tiles)}.` });
    });
  };
  const deleteRoute = (id: string) =>
    void send("/api/routes", "route-delete", { op: "delete", id }).then((out) => {
      if (!out) return;
      setSelKey(null);
      setJoin(null);
      setPathsAsk((n) => n + 1);
    });

  // Group: formations, each kept on the server as a placement.
  const post = (key: string, body: Record<string, unknown>) => send("/api/placements", key, body);
  const pickPlan = (p: Placement) => {
    setDraft({ id: p.id, name: p.name, spaceId: p.spaceId, slots: p.slots, cues: p.cues ?? [] });
    setDirty(false);
    setPreviews(null);
    setPlacing(null);
    setPlaceAll(false);
    // Undo reaches back past a save of the same formation, not into another one.
    if (!draft || (draft.id && draft.id !== p.id)) setHistory([]);
    setDrag(null);
    setCueSave(null);
    setNote(null);
    // The picked tile stays picked across a save; a formation newly opened starts with none.
    setSel((s) => (s && p.slots.some((x) => x.agentId === s) ? s : null));
  };
  const savePlan = async (): Promise<string | null> => {
    if (!draft) return null;
    const out = await post("save", { op: "save", placement: draft });
    if (!out?.placement) return null;
    pickPlan(out.placement as Placement);
    setNote({ bad: false, text: "Saved." });
    return (out.placement as Placement).id;
  };
  const setCues = async (cues: Cue[]) => {
    if (!draft) return;
    setDraft({ ...draft, cues });
    if (!draft.id || dirty) {
      setDirty(true);
      return;
    }
    setCueSave("saving");
    const res = await fetch("/api/placements", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "save-cues", id: draft.id, placement: { cues } }) }).catch(() => null);
    const out = res ? await readJson(res).catch(() => null) : null;
    if (!res?.ok || !out?.placement) {
      setCueSave(null);
      setNote({ bad: true, text: out?.error ?? "The cue was not kept. Try again." });
      return;
    }
    setCueSave("saved");
    void loadData();
  };

  /* ---------- Laying out the formation open ---------- */

  // It can be changed on this map while it is not running.
  const editing = !!draft && !run && draft.spaceId === spaceId;
  /** A change to the formation, kept for Undo. */
  const edit = (next: Draft) => {
    if (!draft) return;
    setHistory((h) => [...h.slice(-49), draft]);
    setDraft(next);
    setDirty(true);
    setPreviews(null);
  };
  const undo = () => {
    const prev = history[history.length - 1];
    if (!prev) return;
    setHistory((h) => h.slice(0, -1));
    setDraft(prev);
    setDirty(true);
    setPreviews(null);
    if (sel && !prev.slots.some((s) => s.agentId === sel)) setSel(null);
    setNote({ bad: false, text: "Undone." });
  };
  /** What stops an agent standing on a tile in the formation, or null: the server checks again, and that the way in can be walked. */
  const tileIssue = (d: Draft, agentId: string, c: Cell): string | null =>
    routing ? slotProblem(routing, c, d.slots.filter((s) => s.agentId !== agentId), null) : null;
  /** What stops an agent facing a way on a tile in the formation, or null. */
  const faceIssue = (d: Draft, agentId: string, c: Cell, f: Facing | null | undefined): string | null => {
    if (!routing || !f) return null;
    const me = { agentId, x: c.x, y: c.y, facing: f };
    return facingProblem(routing, me, [...d.slots.filter((s) => s.agentId !== agentId), me], null, nameOf);
  };
  const slotWith = (agentId: string, c: Cell, f: Facing | null | undefined): Slot => (f ? { agentId, x: c.x, y: c.y, facing: f } : { agentId, x: c.x, y: c.y });
  /** Each way an agent's tile could face, with what stops it. */
  const waysFor = (agentId: string): Record<Facing, string | null> => {
    const s = draft?.slots.find((x) => x.agentId === agentId);
    if (!draft || !s || !routing) return { up: null, right: null, down: null, left: null };
    return facingOptions(routing, s, draft.slots, nameOf);
  };
  /**
   * An agent's tile put on a cell — added, or moved there. Refused, in words,
   * when nobody can stand there; a way to face it can't keep there is
   * dropped, and said. Whether it was put there.
   */
  const putSlot = (agentId: string, c: Cell): boolean => {
    if (!draft) return false;
    const issue = tileIssue(draft, agentId, c);
    if (issue) {
      setNote({ bad: true, text: `${c.x},${c.y}: ${issue}` });
      return false;
    }
    const was = draft.slots.find((s) => s.agentId === agentId);
    const keepsWay = !faceIssue(draft, agentId, c, was?.facing);
    const slot = slotWith(agentId, c, keepsWay ? was?.facing : null);
    const slots = was ? draft.slots.map((s) => (s.agentId === agentId ? slot : s)) : [...draft.slots, slot];
    // A cue goes with its tile: off its path, the cue has nothing to walk.
    const cueOf = draft.cues.find((q) => q.agentId === agentId);
    const lost = !!cueOf && cueOf.path.kind !== "way" && !pathsAt(paths, c).some((o) => o.path.key === pathKey(cueOf.path));
    edit({ ...draft, slots, cues: lost ? draft.cues.filter((q) => q.agentId !== agentId) : draft.cues });
    const said = [
      ...(!keepsWay && was?.facing ? [`${nameOf(agentId)} can't face ${FACING_WORDS[was.facing]} there, so it comes in any way now.`] : []),
      ...(lost ? [`Its cue was taken off: the new tile is not on its path.`] : []),
    ];
    setNote(said.length ? { bad: false, text: said.join(" ") } : null);
    return true;
  };
  /** A tile a step over — or, for no agent, the whole formation, as one or not at all. */
  const nudge = (agentId: string | null, dx: number, dy: number) => {
    if (!draft || !routing) return;
    if (agentId) {
      const s = draft.slots.find((x) => x.agentId === agentId);
      if (s) putSlot(agentId, { x: s.x + dx, y: s.y + dy });
      return;
    }
    const slots = draft.slots.map((s) => ({ ...s, x: s.x + dx, y: s.y + dy }));
    for (const s of slots) {
      const issue = slotProblem(routing, s, [], null) ?? facingProblem(routing, s, slots, null, nameOf);
      if (issue) return setNote({ bad: true, text: `Not shifted: ${nameOf(s.agentId)} would be on ${s.x},${s.y}. ${issue}` });
    }
    const lost = draft.cues.filter((q) => {
      const s = slots.find((x) => x.agentId === q.agentId);
      return !!s && q.path.kind !== "way" && !pathsAt(paths, s).some((o) => o.path.key === pathKey(q.path));
    });
    edit({ ...draft, slots, cues: draft.cues.filter((q) => !lost.includes(q)) });
    setNote(lost.length ? { bad: false, text: `Cues taken off, their tiles now off their paths: ${lost.map((q) => nameOf(q.agentId)).join(", ")}.` } : null);
  };
  /** The way one faces — or, for no agent, every one that can; null: any way. */
  const faceSlot = (agentId: string | null, f: Facing | null) => {
    if (!draft) return;
    let slots = draft.slots;
    const cant: { id: string; why: string }[] = [];
    for (const s of draft.slots) {
      if (agentId && s.agentId !== agentId) continue;
      const why = faceIssue({ ...draft, slots }, s.agentId, s, f);
      if (why) {
        cant.push({ id: s.agentId, why });
        continue;
      }
      slots = slots.map((x) => (x.agentId === s.agentId ? slotWith(s.agentId, s, f) : x));
    }
    if (slots !== draft.slots) edit({ ...draft, slots });
    if (!cant.length) setNote(null);
    else if (agentId) setNote({ bad: true, text: cant[0].why });
    else {
      const names = cant.map((c) => nameOf(c.id));
      const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
      const one = names.length === 1;
      setNote({
        bad: true,
        text: `${list} can't face ${f ? FACING_WORDS[f] : "that way"} where ${one ? "it stands" : "they stand"}, so ${one ? "it keeps its" : "they keep their"} way. Pick ${one ? "it" : "one"} to see why.`,
      });
    }
  };
  /** The next click on the map puts this agent's tile there; `all`: then the next without one. Null puts it down. */
  const armPlace = (id: string | null, all = false) => {
    setPlacing(id);
    setPlaceAll(!!id && all);
    setTool(id ? "place" : "explore");
  };
  const removeSlot = (agentId: string) => {
    if (!draft) return;
    edit({ ...draft, slots: draft.slots.filter((s) => s.agentId !== agentId), cues: draft.cues.filter((c) => c.agentId !== agentId) });
    if (sel === agentId) setSel(null);
    if (placing === agentId) armPlace(null);
    setNote({ bad: false, text: `${nameOf(agentId)} taken out. Undo puts it back.` });
  };
  /** The formation's marker at a point, in tiles — the picked one before the rest. */
  const slotAt = (fx: number, fy: number, k: number): string | null => {
    if (!draft || draft.spaceId !== spaceId) return null;
    const reach = Math.max(0.5, SLOT_REACH * k);
    const near = (s: Cell) => Math.abs(fx - (s.x + 0.5)) <= reach && Math.abs(fy - (s.y + 0.5)) <= reach;
    const picked = sel ? draft.slots.find((s) => s.agentId === sel) : null;
    if (picked && near(picked)) return picked.agentId;
    let best: string | null = null;
    let bestD = Infinity;
    for (const s of draft.slots) {
      if (!near(s)) continue;
      const d = Math.hypot(fx - s.x - 0.5, fy - s.y - 0.5);
      if (d < bestD) {
        bestD = d;
        best = s.agentId;
      }
    }
    return best;
  };
  /** A turn handle round the picked marker at a point, in tiles. */
  const handleAt = (fx: number, fy: number, k: number): Facing | null => {
    if (!editing || !draft || !sel || drag) return null;
    const s = draft.slots.find((x) => x.agentId === sel);
    if (!s) return null;
    for (const f of FACINGS) {
      const u = ahead({ x: 0, y: 0 }, f);
      const hx = s.x + 0.5 + u.x * HANDLE_PX * k;
      const hy = s.y + 0.5 + u.y * HANDLE_PX * k;
      if (Math.hypot(fx - hx, fy - hy) <= (HANDLE_R + 3) * k) return f;
    }
    return null;
  };

  /* ---------- The map: what is where ---------- */

  const tickHere = tick && tick.data.spaceId === spaceId ? tick : null;
  const live = tickHere?.data ?? null;
  const nodes = useMemo(() => nodesOf(live), [live]);
  const shownLayer = (id: LayerId) => layers.has(id);

  /** What is at a point, in tiles: a marker within reach of it, else the place it is in, else the bare tile. */
  const hitAt = (fx: number, fy: number, slopPx: number, k: number): Target | null => {
    if (!model) return null;
    const tx = Math.floor(fx);
    const ty = Math.floor(fy);
    if (tx < 0 || ty < 0 || tx >= W || ty >= H) return null;
    const near = (x: number, y: number, rPx: number) => Math.hypot(fx - (x + 0.5), fy - (y + 0.5)) <= (rPx + slopPx) * k || (tx === x && ty === y);
    if (live && shownLayer("agents")) {
      for (const a of live.agents) if ((oursIds.has(a.id) || a.id === agentId) && near(a.x, a.y, MARK.ours)) return { kind: "agent", id: a.id, name: a.name, x: a.x, y: a.y, ours: true, activity: a.activity };
    }
    // A patrol is drawn whether or not its path is: it is an NPC on the map.
    if (live) {
      for (const p of paths) {
        if (p.kind !== "patrol") continue;
        const m = live.stage.movers.find((x) => x.name === p.id);
        if (m && near(m.x, m.y, MARK.npc + 1.5)) return { kind: "mover", path: p, x: m.x, y: m.y };
      }
    }
    if (live && shownLayer("merchants")) for (const n of live.npcs) if (n.kind === "merchant" && near(n.x, n.y, MARK.merchant)) return { kind: "merchant", name: n.name, x: n.x, y: n.y };
    if (live && shownLayer("enemies")) for (const e of live.enemies) if (near(e.x, e.y, MARK.enemy)) return { kind: "enemy", ...e };
    if (live && shownLayer("resources")) for (const n of nodes) if (near(n.x, n.y, MARK.resource + 1)) return { kind: "node", id: n.id, kind2: n.kind, x: n.x, y: n.y, state: n.state, reservedBy: n.reservedBy };
    if (shownLayer("doors")) for (const d of model.doors) if (tx >= d.x0 && tx <= d.x1 && ty >= d.y0 && ty <= d.y1) return { kind: "door", door: d };
    if (live && shownLayer("agents")) {
      let n = 0;
      for (let i = 0; i + 1 < live.crowd.length; i += 2) if (live.crowd[i] === tx && live.crowd[i + 1] === ty) n++;
      if (n) return { kind: "crowd", x: tx, y: ty, n };
    }
    if (shownLayer("plots")) for (const p of model.plots) if (tx >= p.x && tx < p.x + p.w && ty >= p.y && ty < p.y + p.h) return { kind: "plot", plot: p };
    let place: MapModel["places"][number] | null = null;
    for (const p of model.places) if (tx >= p.x && tx < p.x + p.w && ty >= p.y && ty < p.y + p.h && (!place || p.w * p.h < place.w * place.h)) place = p;
    if (place) return { kind: "place", place };
    return { kind: "tile", x: tx, y: ty };
  };

  /** The walkable tile a click means: the one clicked, or the nearest an agent can stand on. */
  const standable = (x: number, y: number): Cell | null => {
    if (!walk) return null;
    const i = nearestWalkable(walk, W, H, x, y, 4);
    return i === null ? null : cellOf(i, W);
  };

  const onTile = (x: number, y: number, how: { touch: boolean; fx: number; fy: number; k: number }) => {
    if (!model) return;
    setNote(null);
    if (tool === "walk") {
      const c = standable(x, y);
      if (!c) return setNote({ bad: true, text: "Nobody can walk there. Pick a road, a floor or open ground." });
      setPicked(c);
      setPanel("move");
      return;
    }
    if (tool === "draw" && draw) {
      const c = standable(x, y);
      if (!c) return setNote({ bad: true, text: "Nobody can walk there. Pick a road, a floor or open ground." });
      const last = draw.points[draw.points.length - 1];
      if (same(last, c)) return;
      if (draw.points.length >= 40) return setNote({ bad: true, text: "A route takes 40 points at most." });
      setDraw({ ...draw, points: [...draw.points, c] });
      return;
    }
    if (tool === "join" && selected) {
      const c = { x, y };
      if (!indicesOf(selected.lap, c).length) return setNote({ bad: true, text: `${x},${y} is not on ${selected.name}. Pick a tile on its line.` });
      setJoin(c);
      setTool("explore");
      setPanel("routes");
      return;
    }
    // The formation open on this map: a handle turns the picked marker, a marker is picked (or let go),
    // and with an agent in hand the tile clicked is its.
    if (editing && draft && (tool === "place" || tool === "explore")) {
      const k = how.touch ? how.k * 1.4 : how.k;
      const h = handleAt(how.fx, how.fy, k);
      if (h && sel) {
        const now = draft.slots.find((s) => s.agentId === sel)?.facing ?? null;
        faceSlot(sel, now === h ? null : h);
        return;
      }
      const hit = slotAt(how.fx, how.fy, k);
      if (hit && hit !== placing) {
        setSel(hit === sel ? null : hit);
        if (placing) armPlace(null);
        return;
      }
      if (placing) {
        const c = standable(x, y);
        if (!c) return setNote({ bad: true, text: "Nobody can stand there." });
        const id = placing;
        if (!putSlot(id, c)) return;
        setSel(id);
        // Placing them all: on to the next without a tile.
        const next = placeAll ? agents.find((a) => a.id !== id && !draft.slots.some((s) => s.agentId === a.id)) : null;
        if (next) setPlacing(next.id);
        else armPlace(null);
        return;
      }
      if (sel) {
        setSel(null);
        return;
      }
    }
    const t = hitAt(how.fx, how.fy, how.touch ? 12 : 4, how.k);
    // The same square again lets go; another square pins what is there, and shows the square.
    const again = keyOf(t) === keyOf(pinned) && same(pin?.at, { x, y });
    setPinned(again ? null : t, { x, y });
  };

  const onHover = (x: number | null, y: number | null, fx: number, fy: number, k: number) => {
    // Over the formation's markers: one to drag, or a handle to turn the picked one.
    const now = !editing || x === null ? null : handleAt(fx, fy, k) ? "handle" : slotAt(fx, fy, k) ? "slot" : null;
    if (now !== over) setOver(now);
    if (tool !== "explore" || x === null || y === null) {
      if (hover) setHover(null);
      return;
    }
    const t = hitAt(fx, fy, 4, k);
    const hv = t && t.kind !== "tile" ? t : null;
    if (keyOf(hv) !== keyOf(hover)) setHover(hv);
  };

  // Dragging a marker of the formation open: pressed on it, it goes where the pointer goes, and lands where let go.
  const onDragStart = (fx: number, fy: number, k: number): boolean => {
    if (!editing || (tool !== "explore" && tool !== "place")) return false;
    if (handleAt(fx, fy, k)) return false;
    const hit = slotAt(fx, fy, k);
    pressed.current = hit;
    return !!hit;
  };
  const onDragMove = (x: number, y: number) => {
    const id = pressed.current;
    if (!id) return;
    if (!drag) setSel(id);
    setDrag({ agentId: id, x, y });
  };
  const onDragEnd = (x: number | null, y: number | null) => {
    const id = pressed.current;
    pressed.current = null;
    setDrag(null);
    if (!id || x === null || y === null || !draft) return;
    const at = draft.slots.find((s) => s.agentId === id);
    if (at && at.x === x && at.y === y) return;
    const c = standable(x, y);
    if (!c) return setNote({ bad: true, text: "Nobody can stand there." });
    if (putSlot(id, c)) setSel(id);
  };
  /** The words for a tile the agent in hand, or the one being dragged, would be put on. */
  const putLine = (id: string, x: number, y: number): string => {
    if (!draft) return "";
    const c = standable(x, y);
    if (!c) return "Nobody can stand here";
    const issue = tileIssue(draft, id, c);
    if (issue) return issue;
    const f = draft.slots.find((s) => s.agentId === id)?.facing;
    return faceIssue(draft, id, c, f) ? `${nameOf(id)} here — but it can't face ${FACING_WORDS[f!]} here` : `${nameOf(id)} here${c.x !== x || c.y !== y ? ` (${c.x},${c.y})` : ""}`;
  };

  const chipLine = (x: number, y: number): string => {
    if (!model) return "";
    if (drag) return putLine(drag.agentId, x, y);
    if (tool === "place" && placing) return putLine(placing, x, y);
    const i = y * W + x;
    if (tool === "walk") {
      const c = standable(x, y);
      if (!c) return "Not walkable";
      if (!selfField) return inSpace ? "" : "In another space from it";
      const s = selfField[c.y * W + c.x];
      return s < 0 ? "No way on foot from it" : `${tiles(s)} · ${walkTime(s, period)}`;
    }
    if (tool === "join" && selected) {
      const places = indicesOf(selected.lap, { x, y });
      if (!places.length) return `Not on ${selected.name}`;
      const w = tick ? soonest(tick, selected, places) : null;
      return `Step ${places.join(" and ")} of ${selected.lap.cells.length}${w !== null ? ` · here in ${Math.round(w / 1000)} s` : ""}`;
    }
    if (tool === "draw" && draw?.points.length && walk) {
      const last = draw.points[draw.points.length - 1];
      const f = stepsFrom(walk, W, H, last.y * W + last.x);
      const c = standable(x, y);
      if (!c) return "Not walkable";
      const s = f[c.y * W + c.x];
      return s < 0 ? "No way on foot from the last point" : `+${tiles(s)}`;
    }
    const ground = TILE_LABEL[model.tiles[i] ?? ""] ?? "";
    const through = pathsAt(paths, { x, y })
      .map(({ path, places }) => {
        const w = tick ? soonest(tick, path, places) : null;
        return w === null ? path.name : `${path.name} in ${Math.round(w / 1000)} s`;
      })
      .join(" · ");
    return [ground, through].filter(Boolean).join(" · ");
  };
  const previewPath = (x: number, y: number): string => {
    if (!model || !walk) return "";
    if (tool === "walk" && selfField && !picked) {
      const c = standable(x, y);
      const w = c ? wayTo(selfField, W, c.y * W + c.x) : null;
      return w ? wayPath(w, W) : "";
    }
    if (tool === "draw" && draw?.points.length) {
      const last = draw.points[draw.points.length - 1];
      const c = standable(x, y);
      if (!c) return "";
      const w = wayTo(stepsFrom(walk, W, H, last.y * W + last.x), W, c.y * W + c.x);
      return w ? wayPath(w, W) : "";
    }
    return "";
  };
  // A click changes what the chip and the preview should say: say it without waiting for the pointer.
  useEffect(() => {
    canvas.current?.repaint();
  }, [tool, picked, draw, selKey, here?.x, here?.y]);

  const step = (dx: number, dy: number) => {
    if (!here || !inSpace || !walk) return;
    const c = { x: here.x + dx, y: here.y + dy };
    if (c.x < 0 || c.y < 0 || c.x >= W || c.y >= H || !walk[c.y * W + c.x]) return;
    if (holdOn) soloHold(c);
    else walkPlain(c);
  };

  const onKey = (key: MapKey, mods: { shift: boolean; ctrl: boolean }): boolean => {
    // The formation open: Undo, and the picked marker nudged (Shift: all of them), turned, taken out or let go.
    if (editing && draft && (tool === "explore" || tool === "place")) {
      if (key === "z" && mods.ctrl) {
        undo();
        return true;
      }
      if (sel) {
        const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Partial<Record<MapKey, [number, number]>>)[key];
        if (d) {
          nudge(mods.shift ? null : sel, d[0], d[1]);
          return true;
        }
        if ((key === "Delete" || key === "Backspace") && !mods.ctrl) {
          removeSlot(sel);
          return true;
        }
        if (key === "r" && !mods.ctrl) {
          faceSlot(sel, turned(draft.slots.find((s) => s.agentId === sel)?.facing, mods.shift ? -1 : 1));
          return true;
        }
      }
      if (key === "Escape" && (placing || sel)) {
        if (placing) armPlace(null);
        else setSel(null);
        return true;
      }
    }
    if (key === "Backspace" && tool === "draw" && draw?.points.length) {
      setDraw({ ...draw, points: draw.points.slice(0, -1) });
      return true;
    }
    if (key === "Enter" && tool === "walk" && picked) {
      // As the Walk pill: only for an agent this server holds, nothing under way, and — for a plain walk — a way
      // on foot in the space it stands in. (Enter sent a walk to a tile in whatever space was on show, before.)
      const s = selfField ? selfField[picked.y * W + picked.x] : -1;
      if (!canControl || busy !== null) return true;
      if (holdOn) soloHold(picked);
      else if (s >= 0) walkPlain(picked);
      return true;
    }
    if (key === "Escape") {
      if (tool === "walk" && picked) setPicked(null);
      else if (tool === "place") armPlace(null);
      else if (tool === "join") setTool("explore");
      else if (tool === "walk") setTool("explore");
      else if (pinned) setPinned(null);
      else return false;
      return true;
    }
    return false;
  };

  /* ---------- What to draw ---------- */

  const drawnPaths = useMemo<DrawnPath[]>(() => {
    const cued = new Set((draft?.cues ?? []).map((c) => pathKey(c.path)));
    const focus = panel === "routes" && selKey ? new Set([selKey]) : panel === "group" && cued.size ? cued : null;
    // Switched off in the Paths list, a path is not drawn — unless it is the one in hand.
    return paths.filter((p) => !hiddenPaths.has(p.key) || focus?.has(p.key)).map((p) => {
      const n = p.lap.cells.length;
      const every = Math.max(8, Math.min(ARROW_EVERY * 2, Math.round(n / 18)));
      const arrows: DrawnPath["arrows"] = [];
      for (let i = Math.floor(every / 2); i < n - 1; i += every) {
        const a = p.lap.cells[i];
        const b = p.lap.cells[i + 1];
        arrows.push({ x: a.x + 0.5 + (b.x - a.x) * 0.5, y: a.y + 0.5 + (b.y - a.y) * 0.5, turn: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI });
      }
      const first = p.lap.cells[0];
      return {
        key: p.key,
        name: p.name,
        color: p.color,
        d: cellsPath(p.lap.loop ? [...p.lap.cells, first] : p.lap.cells),
        arrows,
        stops: p.lap.stops.map((i) => [p.lap.cells[i].x + 0.5, p.lap.cells[i].y + 0.5] as [number, number]),
        bold: !!focus?.has(p.key),
        faint: !!focus && !focus.has(p.key),
        at: [first.x + 0.5, first.y + 0.5],
      };
    });
  }, [paths, panel, selKey, draft, hiddenPaths]);

  // Where a marker being dragged would land, and whether it can.
  const dragAt = drag ? (standable(drag.x, drag.y) ?? { x: drag.x, y: drag.y }) : null;
  const dragBad = !!drag && !!draft && !!dragAt && (!standable(drag.x, drag.y) || !!tileIssue(draft, drag.agentId, dragAt));

  const liveData = useMemo<LiveLayerData>(() => {
    const out: LiveLayerData = { nodes: [], merchants: [], movers: [], npcs: [], enemies: [], crowd: [], ours: [], paths: drawnPaths, slots: [], ghosts: [], sent: [], previews: [] };
    // The formation open: its markers, the picked one bold — and, mid-drag, where it was and where it would land.
    if (draft && draft.spaceId === spaceId) {
      for (const s of draft.slots) {
        const look = { color: colorOf(s.agentId), mark: markOf(s.agentId), held: !!run, title: `${nameOf(s.agentId)}'s tile`, facing: s.facing ?? null, name: nameOf(s.agentId) };
        if (drag && dragAt && drag.agentId === s.agentId) {
          out.slots.push({ key: `slot:${s.agentId}:was`, x: s.x, y: s.y, ...look, ghost: true });
          out.slots.push({ key: `slot:${s.agentId}`, x: dragAt.x, y: dragAt.y, ...look, selected: true, bad: dragBad });
        } else out.slots.push({ key: `slot:${s.agentId}`, x: s.x, y: s.y, ...look, selected: sel === s.agentId });
      }
    }
    if (!live || !walk) return out;
    out.nodes = nodes;
    out.enemies = live.enemies;
    out.crowd = live.crowd;
    const patrols = new Map(paths.filter((p) => p.kind === "patrol").map((p) => [p.id, p]));
    for (const n of live.npcs) {
      const p = patrols.get(n.name);
      if (p) {
        const m = live.stage.movers.find((x) => x.name === n.name);
        const i = m?.index ?? null;
        const a = i !== null ? p.lap.cells[i] : null;
        const b = i !== null ? p.lap.cells[(i + 1) % p.lap.cells.length] : null;
        const turn = a && b ? (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI : 0;
        out.movers.push({ name: n.name, x: n.x, y: n.y, color: p.color, turn });
      } else if (n.kind === "merchant") out.merchants.push({ name: n.name, x: n.x, y: n.y });
      else out.npcs.push({ name: n.name, x: n.x, y: n.y });
    }
    // The stream sends ours, and this tab's agent, whole; everyone else is the crowd.
    for (const a of live.agents) {
      const dest = live.walks[a.id];
      let way: string | undefined;
      if (dest && !(dest.x === a.x && dest.y === a.y)) {
        const w = wayTo(stepsFrom(walk, W, H, a.y * W + a.x), W, dest.y * W + dest.x);
        if (w) way = wayPath(w, W);
      }
      // The way it faces, as the city's map turns it: toward its last step seen here (facing.ts).
      const was = facings.current.get(a.id);
      const sameSpace = !!was && was.spaceId === live.spaceId;
      const facing = (sameSpace && facingOf(was, a)) || (sameSpace ? was.f : null);
      facings.current.set(a.id, { spaceId: live.spaceId, x: a.x, y: a.y, f: facing });
      const d: DrawnAgent = { id: a.id, name: a.name, x: a.x, y: a.y, color: colorOf(a.id), mark: markOf(a.id), self: a.id === agentId, way, dest, facing };
      out.ours.push(d);
    }
    const held = self?.held;
    if (held?.solo && held.slot && inSpace) out.slots.push({ key: "hold", x: held.slot.x, y: held.slot.y, color, held: true, title: `${name} is held here` });
    for (const r of live.stage.runs) {
      if (r.endedAtMs !== null) continue;
      if (r.rehearsal && r.at) out.ghosts.push({ key: `ghost:${r.id}`, x: r.at.x, y: r.at.y, color: colorOf(r.agentId), mark: markOf(r.agentId), title: `${r.agentName}'s stand-in` });
      if (r.to) out.sent.push({ key: `sent:${r.id}`, x: r.to.x, y: r.to.y, color: colorOf(r.agentId) });
    }
    if (previews && draft?.spaceId === spaceId) {
      for (const p of previews) out.previews.push({ key: `preview:${p.agentId}`, d: cellsPath([p.from, ...p.waypoints]), color: colorOf(p.agentId) });
    }
    return out;
  }, [live, nodes, walk, W, H, paths, drawnPaths, agentId, colorOf, markOf, nameOf, draft, spaceId, run, self, inSpace, color, name, previews, sel, drag, dragAt?.x, dragAt?.y, dragBad]); // eslint-disable-line react-hooks/exhaustive-deps

  const toolData: ToolLayerData = {};
  if (tool === "walk" || picked) {
    if (picked) {
      toolData.target = picked;
      if (selfField) {
        const w = wayTo(selfField, W, picked.y * W + picked.x);
        if (w) toolData.way = wayPath(w, W);
      }
    }
  }
  if (draw) {
    toolData.points = draw.points;
    toolData.legs = drawLegs.legs;
    toolData.loopBack = drawLegs.back;
  }
  if (tool === "join" && selected) toolData.join = { d: cellsPath(selected.lap.loop ? [...selected.lap.cells, selected.lap.cells[0]] : selected.lap.cells), color: selected.color };
  if (panel === "routes" && selected && join) toolData.pin = { ...join, color: selected.color };
  // Round the picked marker of the formation open: a handle for each way it can face.
  if (editing && draft && sel && !drag) {
    const s = draft.slots.find((x) => x.agentId === sel);
    if (s) {
      const ways = waysFor(sel);
      toolData.handles = { x: s.x, y: s.y, color: colorOf(sel), facing: s.facing ?? null, can: { up: !ways.up, right: !ways.right, down: !ways.down, left: !ways.left } };
    }
  }

  /** A target's outline: a block round what covers tiles, a ring round a marker. */
  const outlineOf = (t: Target, isPinned: boolean): NonNullable<ToolLayerData["outlines"]>[number] | null => {
    const key = `${isPinned ? "pin" : "hover"}:${keyOf(t)}`;
    const ring = (x: number, y: number, px: number) => ({ key, shape: "ring" as const, x, y, w: 1, h: 1, px, pinned: isPinned });
    switch (t.kind) {
      case "place":
        return { key, shape: "box", x: t.place.x, y: t.place.y, w: t.place.w, h: t.place.h, rounded: !t.place.zone, pinned: isPinned };
      case "door":
        return { key, shape: "box", x: t.door.x0, y: t.door.y0, w: t.door.x1 - t.door.x0 + 1, h: t.door.y1 - t.door.y0 + 1, pinned: isPinned };
      case "plot":
        return { key, shape: "box", x: t.plot.x, y: t.plot.y, w: t.plot.w, h: t.plot.h, pinned: isPinned };
      case "agent": {
        // An agent moves on: the ring goes with it.
        const now = live?.agents.find((a) => a.id === t.id);
        return ring(now?.x ?? t.x, now?.y ?? t.y, MARK.ours);
      }
      case "mover": {
        const m = live?.stage.movers.find((x) => x.name === t.path.id);
        return ring(m?.x ?? t.x, m?.y ?? t.y, MARK.npc + 1.5);
      }
      case "crowd":
        return ring(t.x, t.y, MARK.agent + 1);
      case "merchant":
        return ring(t.x, t.y, MARK.merchant);
      case "enemy":
        return ring(t.x, t.y, MARK.enemy);
      case "node":
        return ring(t.x, t.y, MARK.resource);
      case "tile":
        return null;
    }
  };
  if (tool === "explore") {
    const outlines: NonNullable<ToolLayerData["outlines"]> = [];
    const hv = hover && keyOf(hover) !== keyOf(pinned) ? outlineOf(hover, false) : null;
    if (hv) outlines.push(hv);
    if (pinned) {
      const pn = outlineOf(pinned, true);
      if (pn) outlines.push(pn);
      const at = pin?.at ?? (pinned.kind === "tile" ? { x: pinned.x, y: pinned.y } : null);
      if (at) toolData.clicked = at;
    }
    toolData.outlines = outlines;
  }

  /* ---------- The bar under the map ---------- */

  const describe = (t: Target): { kicker: string; title: string; facts: string[] } => {
    switch (t.kind) {
      case "agent":
        return {
          kicker: t.id === agentId ? "This agent" : t.ours ? "One of ours" : "Agent",
          title: t.name,
          facts: [t.activity ? titleCase(t.activity) : "Idle", `x ${t.x} · y ${t.y}`],
        };
      case "crowd":
        return { kicker: "Agents", title: t.n === 1 ? "Someone else" : `${t.n} others`, facts: [`Standing on x ${t.x} · y ${t.y}`] };
      case "mover": {
        const m = tick?.data.stage.movers.find((x) => x.name === t.path.id);
        return {
          kicker: "Patrol",
          title: t.path.name,
          facts: [
            `A ${t.path.lap.loop ? "loop" : "walk"} of ${tiles(t.path.lap.cells.length)}, ${walkTime(t.path.lap.cells.length, period)} ${t.path.lap.loop ? "a lap" : "end to end"}`,
            m?.index !== null && m?.index !== undefined ? `At step ${m.index}` : "Finding where it is",
            `x ${t.x} · y ${t.y}`,
          ],
        };
      }
      case "merchant":
        return { kicker: "Merchant", title: t.name, facts: [`x ${t.x} · y ${t.y}`] };
      case "enemy":
        return { kicker: "Enemy", title: titleCase(t.id), facts: [t.available ? `${t.health} health` : "Down — back soon", `x ${t.x} · y ${t.y}`] };
      case "node":
        return {
          kicker: "Resource",
          title: RESOURCE[t.kind2]?.label ?? titleCase(t.kind2),
          facts: [t.state === "depleted" ? "Worked out" : t.reservedBy ? "Being worked" : "Free", `x ${t.x} · y ${t.y}`],
        };
      case "door": {
        const d = t.door;
        const exit = d.toKind === "district";
        return { kicker: exit ? "Exit" : "Entrance", title: exit ? `To ${d.toName}` : d.toName, facts: [exit ? "Leads to another district" : "The way into a building", `x ${d.x0}–${d.x1} · y ${d.y0}–${d.y1}`] };
      }
      case "plot":
        return { kicker: "Building plot", title: t.plot.name, facts: [`${t.plot.w} × ${t.plot.h} tiles`] };
      case "place":
        return { kicker: titleCase(t.place.kind === "inn" ? "building" : t.place.kind), title: t.place.name, facts: [`${t.place.w} × ${t.place.h} tiles`, `x ${t.place.x}–${t.place.x + t.place.w - 1} · y ${t.place.y}–${t.place.y + t.place.h - 1}`] };
      case "tile": {
        const ground = model ? TILE_LABEL[model.tiles[t.y * W + t.x] ?? ""] : "";
        const through = pathsAt(paths, t).map(({ path }) => `On ${path.name}`);
        return { kicker: "Spot", title: `x ${t.x} · y ${t.y}`, facts: [...(ground ? [ground] : []), ...through] };
      }
    }
  };

  const pill = (label: string, icon: Parameters<typeof ToolIcon>[0]["name"], run: () => void, strong = false, disabled = false) => (
    <button
      key={label}
      type="button"
      disabled={disabled}
      onClick={run}
      className={`sign inline-flex min-h-8 items-center gap-1.5 rounded-full border px-2.5 text-[12px] disabled:opacity-40 ${
        strong ? "border-forest bg-forest text-paper hover:opacity-90" : "border-rule text-ink-soft hover:border-forest hover:text-ink"
      }`}
    >
      <ToolIcon name={icon} size={14} />
      {label}
    </button>
  );

  let bar: { kicker: string; title: ReactNode; facts: string[]; actions: ReactNode[]; strong?: boolean };
  if (tool === "walk") {
    const s = picked && selfField ? selfField[picked.y * W + picked.x] : -1;
    bar = picked
      ? {
          kicker: holdOn ? "Walk and hold" : "Walk",
          title: `${name} to ${picked.x},${picked.y}`,
          facts: [s >= 0 ? `${tiles(s)} · about ${walkTime(s, period)} on foot` : inSpace ? "No way on foot from where it stands" : "In another space from it", "Enter sends it · Esc clears"],
          actions: canControl
            ? [pill(holdOn ? "Walk & hold" : "Walk there", "walk", () => (holdOn ? soloHold(picked) : walkPlain(picked)), true, busy !== null || (!holdOn && s < 0)), pill("Clear", "close", () => setPicked(null))]
            : [],
          strong: true,
        }
      : { kicker: "Walk", title: `Click a tile to walk ${name} there`, facts: ["The way it would take is drawn as you point. Esc puts the tool down."], actions: [pill("Done", "done", () => setTool("explore"))], strong: true };
  } else if (tool === "draw" && draw) {
    bar = {
      kicker: draw.routeId ? "Changing a route" : "Drawing a route",
      title: draw.points.length ? `${draw.points.length} point${draw.points.length === 1 ? "" : "s"}${drawLap ? ` · ${tiles(drawLap.cells.length)} · ${walkTime(drawLap.cells.length, period)} ${draw.loop ? "a lap" : "end to end"}` : ""}` : "Click the map to add points",
      facts: ["Between two points the route goes the game's own way", "Backspace takes back the last"],
      actions: [pill("Undo", "undo", () => setDraw({ ...draw, points: draw.points.slice(0, -1) }), false, !draw.points.length)],
      strong: true,
    };
  } else if (drag && draft) {
    bar = {
      kicker: "Moving",
      title: `${nameOf(drag.agentId)} to ${dragAt ? `${dragAt.x},${dragAt.y}` : `${drag.x},${drag.y}`}`,
      facts: [dragBad ? (dragAt && standable(drag.x, drag.y) ? (tileIssue(draft, drag.agentId, dragAt) ?? "") : "Nobody can stand there") : "Let go to put it here"],
      actions: [],
      strong: true,
    };
  } else if (tool === "place" && placing) {
    const moving = !!draft?.slots.some((s) => s.agentId === placing);
    const then = placeAll ? agents.find((a) => a.id !== placing && !draft?.slots.some((s) => s.agentId === a.id)) : null;
    bar = {
      kicker: moving ? "New tile" : placeAll ? "Placing them all" : "Placing",
      title: `Click a tile for ${nameOf(placing)}`,
      facts: [then ? `Then ${then.name}` : moving ? "It keeps the way it faces where it can" : "", "Esc puts it down"].filter(Boolean),
      actions: [pill("Done", "done", () => armPlace(null))],
      strong: true,
    };
  } else if (editing && draft && sel && draft.slots.some((s) => s.agentId === sel)) {
    const s = draft.slots.find((x) => x.agentId === sel)!;
    bar = {
      kicker: "Picked",
      title: `${nameOf(sel)} · ${s.x},${s.y}${s.facing ? ` · faces ${FACING_WORDS[s.facing]}` : ""}`,
      facts: ["Drag to move · arrows nudge · R turns · Delete takes out · Esc lets go"],
      actions: [pill("Let go", "close", () => setSel(null))],
    };
  } else if (tool === "join" && selected) {
    bar = { kicker: "Join", title: `Click a tile on ${selected.name}`, facts: [`Where ${name} joins it — and waits to set off`], actions: [pill("Cancel", "close", () => setTool("explore"))], strong: true };
  } else {
    const t = pinned ?? hover;
    if (t) {
      const info = describe(t);
      const c = tileOf(t);
      const on = pathsAt(paths, c);
      bar = {
        kicker: pinned ? `Pinned · ${info.kicker}` : info.kicker,
        title: info.title,
        facts: info.facts,
        actions: pinned
          ? [
              ...(canControl && model
                ? [
                    pill(`Walk ${name} here`, "walk", () => {
                      const s = standable(c.x, c.y);
                      if (!s) return;
                      setPicked(s);
                      setTool("walk");
                      setPanel("move");
                    }),
                  ]
                : []),
              ...on.slice(0, 2).map((o) =>
                pill(`Join ${o.path.name} here`, "target", () => {
                  setPanel("routes");
                  setSelKey(o.path.key);
                  setJoin(c);
                  setCue(o.path.kind === "patrol" ? { ...DEFAULT_CUE, start: { kind: "pass", gap: 1 } } : { ...DEFAULT_CUE });
                }),
              ),
              ...(t.kind === "mover" ? [pill("Its path", "route", () => { setPanel("routes"); setSelKey(t.path.key); })] : []),
              <button key="unpin" type="button" aria-label="Unpin" title="Unpin" onClick={() => setPinned(null)} className="inline-flex h-8 w-8 items-center justify-center rounded-full text-ink-soft hover:bg-panel-2 hover:text-ink">
                <ToolIcon name="close" size={15} />
              </button>,
            ]
          : [],
      };
    } else {
      bar = { kicker: "Explore", title: "Pick anything on the map", facts: ["Click to pin it. Walk picks a tile to send it to."], actions: [] };
    }
  }

  /* ---------- Choosing a path, a plan, a tool ---------- */

  const selectPath = (key: string | null) => {
    setSelKey(key);
    const p = paths.find((x) => x.key === key);
    if (!p) {
      setJoin(null);
      return;
    }
    // Where to join: a route at its start; a patrol's path where it comes nearest the agent.
    let at = p.lap.cells[0];
    if (p.kind === "patrol" && selfField) {
      let best = Infinity;
      for (const c of p.lap.cells) {
        const s = selfField[c.y * W + c.x];
        if (s >= 0 && s < best) {
          best = s;
          at = c;
        }
      }
    }
    setJoin(at);
    setCue(p.kind === "patrol" ? { ...DEFAULT_CUE, start: { kind: "pass", gap: 1 } } : { ...DEFAULT_CUE });
    // Bring the path into view.
    const xs = p.lap.cells.map((c) => c.x);
    const ys = p.lap.cells.map((c) => c.y);
    const x0 = Math.min(...xs);
    const y0 = Math.min(...ys);
    canvas.current?.focusOn({ x: x0, y: y0, w: Math.max(...xs) - x0 + 1, h: Math.max(...ys) - y0 + 1 }, 24);
  };

  const focusSelf = () => {
    if (!here) return;
    if (!inSpace) {
      setFollow(true);
      setChosen(null);
      return;
    }
    canvas.current?.focusOn({ x: here.x, y: here.y, w: 1, h: 1 }, 30);
  };

  const findItems = useMemo<FindItem[]>(() => {
    if (!model) return [];
    const out: FindItem[] = model.places.map((p) => ({ key: `place:${p.id}`, label: p.name, detail: titleCase(p.kind === "inn" ? "building" : p.kind) }));
    const seen = new Set<string>();
    for (const d of model.doors) {
      if (seen.has(d.to)) continue;
      seen.add(d.to);
      out.push({ key: `door:${d.id}`, label: d.toKind === "district" ? `Exit to ${d.toName}` : d.toName, detail: d.toKind === "district" ? "Exit" : "Entrance" });
    }
    for (const p of paths) out.push({ key: `path:${p.key}`, label: p.name, detail: p.kind === "patrol" ? "Patrol" : "Route" });
    for (const a of agents) if (a.where?.spaceId === model.id) out.push({ key: `agent:${a.id}`, label: a.name, detail: "One of ours" });
    return out.sort((a, b) => a.label.localeCompare(b.label));
  }, [model, paths, agents]);
  const onFind = (key: string) => {
    if (!model) return;
    const [kind, ...rest] = key.split(":");
    const id = rest.join(":");
    setTool("explore");
    if (kind === "place") {
      const p = model.places.find((x) => x.id === id);
      if (p) {
        setPinned({ kind: "place", place: p });
        canvas.current?.focusOn({ x: p.x, y: p.y, w: p.w, h: p.h });
      }
    } else if (kind === "door") {
      const d = model.doors.find((x) => x.id === id);
      if (d) {
        setPinned({ kind: "door", door: d });
        canvas.current?.focusOn({ x: d.x0, y: d.y0, w: d.x1 - d.x0 + 1, h: d.y1 - d.y0 + 1 });
      }
    } else if (kind === "path") {
      setPanel("routes");
      selectPath(id);
    } else if (kind === "agent") {
      const a = agents.find((x) => x.id === id)?.where;
      if (a) canvas.current?.focusOn({ x: a.x, y: a.y, w: 1, h: 1 }, 30);
    }
  };

  const available: LayerId[] = useMemo(() => {
    // Paths have a list of their own beside these, a switch each.
    const ids: LayerId[] = ["grid", "labels", "doors", "agents"];
    if (model?.plots.length) ids.push("plots");
    if (nodes.length) ids.push("resources");
    if (live?.npcs.some((n) => n.kind === "merchant")) ids.push("merchants");
    if (live?.enemies.length) ids.push("enemies");
    return ids;
  }, [model, live, nodes]);

  /* ---------- The page ---------- */

  const space = spaces.find((s) => s.id === spaceId);
  const district = model?.district ?? space?.district ?? null;
  const accent = lineOf(district).color;
  const clock = tick?.data.stage.clock;
  const cursor = drag
    ? "grabbing"
    : editing && over === "handle"
      ? "pointer"
      : editing && over === "slot" && tool !== "place"
        ? "grab"
        : tool === "explore"
          ? "default"
          : "crosshair";
  const toolButton = (id: Tool, label: string, icon: Parameters<typeof ToolIcon>[0]["name"], title: string, onPress?: () => void) => (
    <button
      key={id}
      type="button"
      aria-pressed={tool === id}
      title={title}
      onClick={onPress ?? (() => setTool(tool === id ? "explore" : id))}
      className={`sign inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] ${
        tool === id ? "border-forest bg-forest text-paper" : "border-rule text-ink-soft hover:border-forest hover:text-ink"
      }`}
    >
      <ToolIcon name={icon} size={15} />
      {label}
    </button>
  );

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(320px,370px)]">
      <section className="min-w-0 space-y-2">
        {/* Where this is, and whose. */}
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <LineBadge district={district} size={30} />
            <div className="min-w-0">
              <h2 className="sign truncate text-[22px] leading-none text-ink">{model?.name ?? space?.name ?? (spaceId ? "…" : "Not on the map")}</h2>
              <p className="mt-1 text-[13px] text-ink-soft">
                {follow || !chosen ? (here ? `Following ${name}` : `${name} is not on the live map`) : `Showing ${model?.name ?? "a space"}`}
                {live ? ` · ${live.count.toLocaleString("en-US")} here now` : ""}
                {!follow && chosen && here ? (
                  <>
                    {" · "}
                    <button type="button" onClick={() => { setFollow(true); setChosen(null); setDraft((d) => (d && d.spaceId !== here.spaceId ? null : d)); }} className="text-forest-deep underline decoration-dotted">
                      back to {name}
                    </button>
                  </>
                ) : null}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {clock?.tick ? (
              <span className="font-mono text-[12.5px] text-ink-soft" title={`The game's tick now, as near as it can be reckoned · ${Math.round(clock.periodMs)} ms a tick · the map shows the game ${(clock.lagMs / 1000).toFixed(1)} s ago`}>
                {clockTime(Date.now())} · tick {Math.floor(clock.nowTick + (Date.now() - clock.nowMs) / clock.periodMs).toLocaleString("en-US")}
              </span>
            ) : null}
            <select
              value={spaceId ?? ""}
              onChange={(e) => {
                setFollow(false);
                setChosen(e.target.value);
              }}
              aria-label="Show another space"
              className="h-9 max-w-[13rem] rounded border border-rule bg-panel px-2 text-[13.5px]"
            >
              {!spaceId ? <option value="">Pick a space</option> : null}
              {spaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.kind === "district" ? "" : ` · ${s.district ?? s.kind}`}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Find, and the tools. */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <MapFind items={findItems} onPick={onFind} />
          <div role="group" aria-label="Map tools" className="flex flex-wrap items-center gap-1.5">
            {toolButton("explore", "Explore", "explore", "See what anything on the map is, and pin it", () => setTool("explore"))}
            {canControl ? toolButton("walk", "Walk", "walk", `Click a tile to walk ${name} there`, () => { setTool(tool === "walk" ? "explore" : "walk"); setPanel("move"); }) : null}
            {tool === "draw" ? toolButton("draw", "Drawing", "draw", "Drawing a route", () => undefined) : null}
            {tool === "place" ? toolButton("place", "Placing", "place", "Placing a formation's agents", () => armPlace(null)) : null}
            {tool === "join" ? toolButton("join", "Joining", "target", "Picking where to join a path", () => setTool("explore")) : null}
          </div>
        </div>

        {model ? (
          <div>
            <MapCanvas
              ref={canvas}
              model={model}
              shown={{ grid: layers.has("grid"), labels: layers.has("labels"), doors: layers.has("doors"), plots: available.includes("plots") && layers.has("plots") }}
              accent={accent}
              cursor={cursor}
              onTile={onTile}
              onHover={onHover}
              chipLine={chipLine}
              previewPath={previewPath}
              onKey={onKey}
              onStep={canControl ? step : undefined}
              onDragStart={onDragStart}
              onDragMove={onDragMove}
              onDragEnd={onDragEnd}
              label={`Map of ${model.name}`}
              corner={
                here && inSpace ? (
                  <button
                    type="button"
                    onClick={focusSelf}
                    aria-label={`Centre on ${name}`}
                    title={`Centre on ${name}`}
                    className="flex h-9 w-9 items-center justify-center rounded border border-rule bg-panel/95 text-ink shadow-sm hover:bg-panel-2"
                  >
                    <ToolIcon name="target" size={16} />
                  </button>
                ) : null
              }
            >
              {({ k }) => (
                <LiveLayer
                  data={liveData}
                  tool={toolData}
                  k={k}
                  shown={{
                    resources: layers.has("resources"),
                    merchants: layers.has("merchants"),
                    enemies: layers.has("enemies"),
                    agents: layers.has("agents"),
                    paths: true,
                  }}
                />
              )}
            </MapCanvas>
            {/* What is under the pointer or pinned, or what the tool in hand will do. */}
            <div className="flex min-h-[62px] flex-wrap items-center gap-x-4 gap-y-2 rounded-b-md border border-t-0 bg-panel px-3 py-2" style={{ borderColor: accent }}>
              <div className="min-w-0 flex-1 basis-56">
                <div className="flex min-w-0 items-baseline gap-2">
                  <span className={`sign shrink-0 text-[11px] ${bar.strong || pinned ? "text-forest" : "text-ink-soft"}`}>{bar.kicker}</span>
                  <span className="sign truncate text-[15.5px] text-ink">{bar.title}</span>
                </div>
                <p className={`mt-0.5 text-[13px] sm:truncate ${note?.bad ? "text-danger" : "text-ink-soft"}`}>{note ? note.text : bar.facts.join(" · ")}</p>
              </div>
              {bar.actions.length ? <div className="flex flex-wrap items-center gap-1.5">{bar.actions}</div> : null}
            </div>
          </div>
        ) : (
          <div className="rounded-md border border-rule/70 bg-panel">
            <Empty>{modelError ?? (spaceId ? "Loading the map…" : here === null && tick ? `${name} is not on the live map. Pick a space to look at.` : "Waiting for the live feed…")}</Empty>
          </div>
        )}

        {/* Layers, each with what it looks like, in one row under the map. */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[13px]" role="group" aria-label="Map layers">
          {available.map((id) => (
            <label key={id} className="flex min-h-8 cursor-pointer items-center gap-1.5 text-ink">
              <input
                type="checkbox"
                checked={layers.has(id)}
                onChange={() =>
                  setLayers((s) => {
                    const n = new Set(s);
                    if (n.has(id)) n.delete(id);
                    else n.add(id);
                    return n;
                  })
                }
                className="h-4 w-4 accent-[var(--color-forest)]"
              />
              <LayerSwatch id={id} />
              {LAYER_LABEL[id]}
            </label>
          ))}
          {paths.length ? (
            <details
              ref={pathsBox}
              className="group relative"
              onKeyDown={(e) => {
                if (e.key !== "Escape" || !e.currentTarget.open) return;
                e.stopPropagation();
                e.currentTarget.open = false;
                e.currentTarget.querySelector("summary")?.focus();
              }}
            >
              <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1.5 rounded border border-rule px-2 text-ink hover:bg-panel-2 [&::-webkit-details-marker]:hidden">
                <LayerSwatch id="paths" />
                Paths
                <span className="text-ink-soft">
                  {paths.filter((p) => !hiddenPaths.has(p.key)).length} of {paths.length}
                </span>
                <svg aria-hidden="true" viewBox="0 0 10 6" className="h-1.5 w-2.5 transition-transform group-open:rotate-180">
                  <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </summary>
              <ul className="absolute bottom-full left-0 z-20 mb-1 w-64 max-w-[calc(100vw-2rem)] rounded border border-rule bg-panel p-1 shadow-lg" aria-label="Paths">
                {paths.map((p) => (
                  <li key={p.key}>
                    <label className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 hover:bg-panel-2">
                      <input
                        type="checkbox"
                        checked={!hiddenPaths.has(p.key)}
                        onChange={() =>
                          setHiddenPaths((s) => {
                            const n = new Set(s);
                            if (n.has(p.key)) n.delete(p.key);
                            else n.add(p.key);
                            return n;
                          })
                        }
                        className="h-4 w-4 shrink-0 accent-[var(--color-forest)]"
                      />
                      <span aria-hidden="true" className="h-1 w-4 shrink-0 rounded-full" style={{ background: p.color }} />
                      <span className="min-w-0 flex-1 truncate text-ink">{p.name}</span>
                      <span className="shrink-0 text-[12px] text-ink-soft">{p.kind === "patrol" ? "patrol" : "route"}</span>
                    </label>
                  </li>
                ))}
                <li className="mt-1 flex gap-1 border-t border-rule/60 px-1 pt-1">
                  <button type="button" onClick={() => setHiddenPaths(new Set())} className="rounded px-2 py-1 text-[12.5px] text-ink-soft hover:bg-panel-2 hover:text-ink">
                    All
                  </button>
                  <button type="button" onClick={() => setHiddenPaths(new Set(paths.map((p) => p.key)))} className="rounded px-2 py-1 text-[12.5px] text-ink-soft hover:bg-panel-2 hover:text-ink">
                    None
                  </button>
                </li>
              </ul>
            </details>
          ) : null}
        </div>
        {layers.has("resources") && nodes.length ? (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-soft" aria-label="Resource key">
            {Object.entries(nodes.reduce<Record<string, number>>((m, r) => ((m[r.kind] = (m[r.kind] ?? 0) + 1), m), {}))
              .sort((a, b) => b[1] - a[1])
              .map(([kind, n]) => (
                <li key={kind} className="flex items-center gap-1.5">
                  <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ background: RESOURCE[kind]?.color ?? "#9AA5B1" }} />
                  {RESOURCE[kind]?.label ?? titleCase(kind)} ({n})
                </li>
              ))}
          </ul>
        ) : null}
      </section>

      {/* What is done on it. */}
      <aside className="min-w-0 rounded-md border border-rule/70 bg-panel lg:sticky lg:top-[calc(var(--appbar-h)+var(--agenttabs-h)+3.75rem)]">
        <div role="tablist" aria-label="Map panels" className="grid grid-cols-3 border-b border-rule/70">
          {(
            [
              { id: "move", label: "Move" },
              { id: "routes", label: "Routes" },
              { id: "group", label: "Group" },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={panel === t.id}
              onClick={() => {
                setPanel(t.id);
                setNote(null);
                if (t.id !== "routes" && (tool === "draw" || tool === "join")) setTool("explore");
                if (t.id !== "group") {
                  if (tool === "place") armPlace(null);
                  setSel(null);
                }
              }}
              className={`sign min-h-11 border-b-[3px] text-[14px] transition-colors ${panel === t.id ? "border-forest text-ink" : "border-transparent text-ink-soft hover:text-ink"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="p-3.5 lg:max-h-[calc(100vh-var(--appbar-h)-var(--agenttabs-h)-8rem)] lg:overflow-y-auto">
          {panel === "move" ? (
            <MovePanel
              name={name}
              color={color}
              self={self}
              model={model}
              shownSpaceId={spaceId}
              picked={picked}
              onPick={(c) => {
                setPicked(c);
                if (c) {
                  setTool("walk");
                  canvas.current?.focusOn({ x: c.x, y: c.y, w: 1, h: 1 }, 30);
                }
              }}
              onWalkTool={() => setTool("walk")}
              runs={myRuns.filter((r) => r.pathKey.startsWith("way:") || r.endedAtMs === null)}
              tick={tick}
              busy={busy !== null}
              canControl={canControl}
              holding={holdOn}
              onHolding={setHolding}
              act={{ walk: walkPlain, hold: soloHold, walkAt, letGo, stopRun, clearRun, focusSelf }}
            />
          ) : panel === "routes" ? (
            <RoutesPanel
              name={name}
              paths={paths}
              selected={selected}
              join={join}
              joinPlaces={joinPlaces}
              cue={cue}
              draw={draw}
              drawTiles={drawLap ? drawLap.cells.length : draw && draw.points.length > 1 ? null : 0}
              tick={tickHere}
              model={model}
              runs={myRuns.filter((r) => !r.pathKey.startsWith("way:"))}
              busy={busy !== null}
              canControl={canControl}
              act={{
                select: selectPath,
                pickJoin: () => setTool("join"),
                setJoin,
                setCue,
                rehearse: () => routeGo(true),
                start: () => routeGo(false),
                stopRun,
                clearRun,
                draw: (from) => {
                  setDraw(
                    from
                      ? { routeId: from.id, name: from.name, points: from.waypoints ?? [], loop: from.lap.loop, waits: from.waits ?? [], paces: from.paces ?? [] }
                      : { routeId: null, name: "", points: [], loop: true, waits: [], paces: [] },
                  );
                  setTool("draw");
                  setSelKey(null);
                },
                setDraw,
                saveDraw: saveRoute,
                cancelDraw: () => {
                  setDraw(null);
                  setTool("explore");
                },
                deleteRoute,
              }}
            />
          ) : (
            <FormationPanel
              data={data}
              error={dataError}
              draft={draft}
              dirty={dirty}
              canUndo={history.length > 0}
              placing={placing}
              placeAll={placeAll}
              selected={sel}
              run={run}
              runs={draft?.id ? runs.filter((r) => r.placementId === draft.id) : []}
              paths={draft && draft.spaceId === spaceId ? paths : []}
              tick={tickHere}
              busy={busy}
              note={note}
              cueSave={cueSave}
              nameOf={nameOf}
              colorOf={colorOf}
              markOf={markOf}
              waysFor={waysFor}
              act={{
                pick: pickPlan,
                startNew: () => {
                  const at = model?.id ?? spaceId ?? "central";
                  setDraft({ name: "New formation", spaceId: at, slots: [], cues: [] });
                  setDirty(true);
                  setHistory([]);
                  setSel(null);
                  setPreviews(null);
                  setNote(null);
                  // Each in turn, the first in hand: a click on the map is its tile.
                  armPlace(agents[0]?.id ?? null, true);
                },
                close: () => {
                  setDraft(null);
                  setDirty(false);
                  setPreviews(null);
                  setHistory([]);
                  setSel(null);
                  setDrag(null);
                  if (tool === "place") armPlace(null);
                  setFollow(true);
                  setChosen(null);
                },
                rename: (name) => {
                  if (!draft) return;
                  setDraft({ ...draft, name });
                  setDirty(true);
                },
                setSpace: (sp) => {
                  if (!draft || sp === draft.spaceId) return;
                  edit({ ...draft, spaceId: sp, slots: [], cues: [] });
                  setSel(null);
                  if (draft.slots.length) setNote({ bad: false, text: "A new space: its tiles start empty. Undo brings the old ones back." });
                },
                select: (id) => {
                  setSel(id);
                  // Picked from the list: brought into view.
                  const s = id ? draft?.slots.find((x) => x.agentId === id) : null;
                  if (s && draft?.spaceId === spaceId) canvas.current?.focusOn({ x: s.x, y: s.y, w: 1, h: 1 }, 24);
                },
                place: (id, all) => armPlace(id, all),
                nudge,
                face: faceSlot,
                remove: removeSlot,
                undo,
                save: () => void savePlan(),
                go: () =>
                  void (async () => {
                    const id = dirty || !draft?.id ? await savePlan() : draft.id;
                    if (!id) return;
                    const out = await post("go", { op: "go", id });
                    if (out) setNote({ bad: false, text: "On their way." });
                  })(),
                release: (hereToo) =>
                  draft?.id &&
                  void post(hereToo ? "release-here" : "release", { op: hereToo ? "release-here" : "release", id: draft.id }).then((out) => out && setNote({ bad: false, text: out.note ?? "Released." })),
                turnAgain: () =>
                  draft?.id &&
                  void post("turn-again", { op: "turn-again", id: draft.id }).then((out) => out && setNote({ bad: false, text: out.note ?? "Turning them again." })),
                routes: () =>
                  void (async () => {
                    const id = dirty || !draft?.id ? await savePlan() : draft.id;
                    if (!id) return;
                    const out = await post("plan", { op: "plan", id });
                    if (out?.routes) setPreviews(out.routes);
                  })(),
                deletePlan: () =>
                  draft?.id &&
                  void post("delete", { op: "delete", id: draft.id }).then((out) => {
                    if (!out) return;
                    setDraft(null);
                    setHistory([]);
                    setSel(null);
                    setFollow(true);
                    setChosen(null);
                  }),
                asTheyStand: (sp) =>
                  void post(`stand:${sp}`, { op: "as-they-stand", spaceId: sp }).then((out) => {
                    if (!out?.placement) return;
                    pickPlan(out.placement as Placement);
                    const left = (out.left ?? []) as { agentId: string; reason: string }[];
                    setNote({ bad: left.length > 0, text: left.length ? `Saved without ${left.map((l) => nameOf(l.agentId)).join(", ")}.` : "Saved where they stand." });
                  }),
                setCues: (c) => void setCues(c),
                goCues: (ids, rehearse) =>
                  draft?.id &&
                  void send("/api/stage", rehearse ? "rehearse" : "start", { op: "go", placementId: draft.id, cueIds: ids, rehearse }).then(
                    (out) => out && setNote({ bad: false, text: rehearse ? "Rehearsing: the dashed rings are stand-ins. Nobody moves." : "Sent: each walks to its mark, then sets off as its cue says." }),
                  ),
                stopRun,
                clearRun,
              }}
            />
          )}
        </div>
      </aside>
    </div>
  );
}
