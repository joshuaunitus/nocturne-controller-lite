"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { LiveFieldNode, LiveFieldView } from "@/lib/mcity/live-types";
import type { Door, MapModel, Place } from "@/lib/maps/model";
import { stepsFrom, walkTime, wayPath, wayTo } from "@/lib/maps/walk";
import { readJson } from "@/lib/http";
import { Switch } from "./controls";
import { Empty } from "./primitives";

/**
 * The ground immediately around the agent.
 *
 * The Map tab draws a whole space to be read; this draws a strip of ground to
 * walk on, with whoever and whatever is on it. Wider than it is tall because
 * the panel it sits in is, and a wider window shows more of who is about
 * without the map growing into a wall.
 *
 * Everything that moves on it comes from the city's live feed, a game tick at
 * a time: where the agent stands and where it is walking to, the other agents
 * near it, the resource nodes and whether each is free, worked or worked out,
 * the merchants and the animals. The ground itself is the space's terrain,
 * read once a space. When the feed goes quiet the field holds the last place
 * it saw the agent, and says so, rather than going blank.
 *
 * Moving is the Map tab's, learned there and brought here (2026-11-23): an
 * agent walks a tile a game tick in the four straight directions, by a
 * shortest way over walkable ground, so distances are steps on that ground —
 * not tiles as the crow flies — and the way is drawn before a walk is sent.
 * Doors show where they lead. The view can be dragged or moved with the arrow
 * keys to look around, and Shift and an arrow steps the agent a tile.
 */

/** How much ground to draw: tiles across and down, odd so the agent sits in the middle cell. */
const ZOOMS = {
  close: { cols: 21, rows: 9, label: "Close" },
  wide: { cols: 33, rows: 15, label: "Wide" },
  far: { cols: 49, rows: 23, label: "Far" },
} as const;
type Zoom = keyof typeof ZOOMS;
const ZOOM_ORDER: Zoom[] = ["close", "wide", "far"];

const ZOOM_KEY = "mc.fieldZoom";
function readZoom(): Zoom {
  try {
    const v = localStorage.getItem(ZOOM_KEY);
    if (v && v in ZOOMS) return v as Zoom;
  } catch {
    // Storage can be off; the default is fine.
  }
  return "wide";
}

const FILL: Record<string, string> = {
  g: "var(--color-panel-2)",
  r: "var(--color-paper)",
  i: "var(--color-panel)",
  G: "var(--color-wall)",
  R: "var(--color-wall)",
  I: "var(--color-wall-2)",
  w: "var(--color-pool)",
  W: "var(--color-pool)",
};

/**
 * Ground an agent can stand on: the game's own word for each cell, lower case
 * where it says "walkable" (client.ts, charOf). Shallow water it calls
 * walkable is walkable here too; a blank cell is nothing at all.
 */
const WALKABLE = new Set(["g", "r", "w", "i"]);

/** What the readout calls the ground under the pointer. */
const GROUND: Record<string, string> = {
  g: "Ground",
  r: "Road",
  w: "Shallow water",
  i: "Floor",
  G: "Blocked",
  R: "Blocked",
  W: "Water",
  I: "Wall",
};

/**
 * A node as the feed has it, read against this agent. The feed says where a
 * node is and who has reserved it, not what kind it is or which sources it
 * belongs to, so every node is drawn alike: solid while this agent works it,
 * dashed while somebody else does, faint once worked out.
 */
type NodeState = "free" | "yours" | "taken" | "depleted";
const NODE_WORDS: Record<NodeState, string> = {
  free: "nobody on it",
  yours: "worked by this agent",
  taken: "worked by someone else",
  depleted: "worked out, growing back",
};
const nodeState = (n: LiveFieldNode, selfId: string): NodeState =>
  n.reservedBy === selfId
    ? "yours"
    : n.reservedBy || n.state === "reserved"
      ? "taken"
      : n.state === "depleted"
        ? "depleted"
        : "free";

type Cell = { x: number; y: number };
const same = (a: Cell | null | undefined, b: Cell | null | undefined) => !!a && !!b && a.x === b.x && a.y === b.y;

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * The ground around the agent, and moving on it: a click picks a tile and
 * draws the way there, a double click walks it, Shift and an arrow steps a
 * tile, and a drag or the arrow keys look around. A click on another agent
 * picks them, for the Pad under the field.
 */
export function FieldView({
  name,
  live,
  picked = null,
  onPick,
  onWalk,
  onHold,
  held = false,
  walkBusy = false,
  canWalk = true,
  mapHref,
}: {
  /** The agent's own name, for its mark on the field. */
  name: string;
  /** The city's own feed for this agent's space, every tick; null while it has not been heard. */
  live: LiveFieldView | null;
  /** The agent picked on the field, by id. */
  picked?: string | null;
  onPick?: (agentId: string) => void;
  /** Walk to a tile. Absent, tiles are not clickable. */
  onWalk?: (x: number, y: number, spaceId: string) => void;
  /**
   * Walk to a tile and be held there — its own plan, as on the Map tab: the
   * switches wait, and a shove off the tile is walked back. Absent, no Hold.
   */
  onHold?: (x: number, y: number, spaceId: string) => void;
  /** Held by its own plan already: Hold starts on. */
  held?: boolean;
  walkBusy?: boolean;
  /** Control is held and nothing locks the agent. */
  canWalk?: boolean;
  /** The whole space on the Map tab, for routes, timed walks and groups. */
  mapHref?: string;
}) {
  const [terrain, setTerrain] = useState<{ spaceId: string; rows: string[] } | null>(null);
  const [plan, setPlan] = useState<{ spaceId: string; doors: Door[]; places: Place[] } | null>(null);
  // The default first; the remembered choice once mounted, where storage is.
  const [zoom, setZoomState] = useState<Zoom>("wide");
  const [tile, setTile] = useState<Cell | null>(null);
  /** The square under the pointer, by its place in the frame: it stays under the pointer while the view follows a walk. */
  const [hoverAt, setHoverAt] = useState<{ col: number; row: number } | null>(null);
  /** Where the view is centred when moved off the agent; null follows the agent. */
  const [anchor, setAnchor] = useState<Cell | null>(null);
  /** Hold chosen here; null until it is, and then whether it is held already decides. */
  const [holding, setHolding] = useState<boolean | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x0: number; y0: number; from: Cell; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const [dragging, setDragging] = useState(false);

  // Where the agent was last seen, kept in step with the feed: a quiet
  // moment — the stream reconnecting — leaves the field where it was.
  const lastSeen = useRef<NonNullable<LiveFieldView["self"]> | null>(null);
  if (live?.self) lastSeen.current = live.self;
  const self = live?.self ?? lastSeen.current;
  const fresh = !!live?.self;

  useEffect(() => {
    setZoomState(readZoom());
  }, []);
  const setZoom = (z: Zoom) => {
    setZoomState(z);
    setHoverAt(null);
    try {
      localStorage.setItem(ZOOM_KEY, z);
    } catch {
      // Remembering is a nicety.
    }
  };
  const { cols: COLS, rows: ROWS } = ZOOMS[zoom];

  // Terrain is fixed for a space, so it is fetched once and kept until the
  // agent walks into a different one. Fetched by space rather than through
  // the agent's read, so a step into a new space is drawn as soon as the
  // feed has the agent there.
  const spaceId = self?.spaceId ?? "";
  useEffect(() => {
    if (!spaceId || terrain?.spaceId === spaceId) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/terrain/${encodeURIComponent(spaceId)}`);
        const body = await readJson(res);
        if (!res.ok || cancelled) return;
        setTerrain({ spaceId, rows: (body.rows as string[]) ?? [] });
      } catch {
        // No terrain is survivable: the grid still draws, just flat.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [spaceId, terrain?.spaceId]);

  // The space's doors and named places, from the Map tab's own model: where
  // each door leads, and what the ground under the pointer is called. A space
  // with no map (an agent's own room) simply has neither.
  useEffect(() => {
    if (!spaceId || plan?.spaceId === spaceId) return;
    let cancelled = false;
    void (async () => {
      let model: MapModel | undefined;
      try {
        const res = await fetch(`/api/space-map/${encodeURIComponent(spaceId)}`);
        const body = await readJson(res);
        if (res.ok) model = body.model as MapModel | undefined;
      } catch {
        // Doors and names are extras; the field works without them.
      }
      if (!cancelled) setPlan({ spaceId, doors: model?.doors ?? [], places: model?.places ?? [] });
    })();
    return () => {
      cancelled = true;
    };
  }, [spaceId, plan?.spaceId]);

  // A new space: what was picked or looked at in the old one goes.
  useEffect(() => {
    setTile(null);
    setHoverAt(null);
    setAnchor(null);
  }, [spaceId]);

  const me: Cell = self ? { x: self.x, y: self.y } : { x: 0, y: 0 };
  const centre = anchor ?? me;
  const left = centre.x - (COLS - 1) / 2;
  const top = centre.y - (ROWS - 1) / 2;
  const hover: Cell | null = hoverAt ? { x: left + hoverAt.col, y: top + hoverAt.row } : null;
  const rows = terrain?.spaceId === spaceId ? terrain.rows : null;
  const at = (x: number, y: number) => rows?.[y]?.[x] ?? "";

  /*
   * Every tile's distance in steps from where the agent stands, four ways over
   * walkable ground, as the game walks. Some open ground cannot be reached —
   * the lower booths in the Good Times Bar are sealed pockets — and the game
   * silently drops a walk there; those come out at -1.
   */
  const grid = useMemo(() => {
    if (!rows?.length) return null;
    const W = Math.max(...rows.map((r) => r.length));
    const H = rows.length;
    const walk = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) walk[y * W + x] = WALKABLE.has(rows[y][x] ?? "") ? 1 : 0;
    return { W, H, walk };
  }, [rows]);
  const inGrid = (c: Cell) => !!grid && c.x >= 0 && c.y >= 0 && c.x < grid.W && c.y < grid.H;
  const steps = useMemo(
    () => (grid && me.x >= 0 && me.y >= 0 && me.x < grid.W && me.y < grid.H ? stepsFrom(grid.walk, grid.W, grid.H, me.y * grid.W + me.x) : null),
    [grid, me.x, me.y],
  );
  const open = (c: Cell) => inGrid(c) && grid!.walk[c.y * grid!.W + c.x] === 1;
  /** Steps to a tile; -1 for no way on foot; null when the ground is not known yet. */
  const stepsTo = (c: Cell): number | null => (steps && grid ? (inGrid(c) ? steps[c.y * grid.W + c.x] : -1) : null);
  /** A shortest way there, as a path in tile units; "" when there is none. */
  const wayOf = (c: Cell | null) => {
    if (!c || !steps || !grid || !inGrid(c) || same(c, me)) return "";
    const w = wayTo(steps, grid.W, c.y * grid.W + c.x);
    return w ? wayPath(w, grid.W) : "";
  };

  const doors = plan?.spaceId === spaceId ? plan.doors : [];
  const places = plan?.spaceId === spaceId ? plan.places : [];
  const doorAt = (c: Cell) => doors.find((d) => c.x >= d.x0 && c.x <= d.x1 && c.y >= d.y0 && c.y <= d.y1) ?? null;
  // Biggest first in the model, so the last that holds the tile is the most particular.
  const placeAt = (c: Cell) => {
    let found: Place | null = null;
    for (const p of places) if (c.x >= p.x && c.x < p.x + p.w && c.y >= p.y && c.y < p.y + p.h) found = p;
    return found;
  };
  /** The tile to walk to for a door: one of its own that can be stood on. */
  const doorTile = (d: Door): Cell => {
    const mid = { x: Math.floor(d.x), y: Math.floor(d.y) };
    return [mid, { x: d.x0, y: d.y0 }, { x: d.x1, y: d.y1 }].find((t) => open(t)) ?? mid;
  };

  const inFrame = (t: Cell) => t.x >= left && t.x < left + COLS && t.y >= top && t.y < top + ROWS;
  // Only this moment's feed draws the others: held over from a quiet moment,
  // they would stand where they were while the agent itself is only a guess.
  const people = (fresh ? (live?.agents ?? []) : []).filter((p) => inFrame(p));
  const nodes = (fresh ? (live?.nodes ?? []) : []).filter((n) => inFrame(n));
  const npcs = (fresh ? (live?.npcs ?? []) : []).filter((n) => inFrame(n));
  const heading = fresh ? (live?.self?.destination ?? null) : null;
  const shownDoors = doors.filter((d) => d.x1 >= left && d.x0 < left + COLS && d.y1 >= top && d.y0 < top + ROWS);

  // The picked tile goes once the agent is standing on it.
  useEffect(() => {
    if (tile && same(tile, me)) setTile(null);
  }, [tile, me.x, me.y]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!self) {
    return <Empty>Waiting for the city&apos;s live feed to say where {name} stands…</Empty>;
  }

  /** What a tile is to a walk: fine, never stood on, cut off, or not known yet. */
  const stateOf = (c: Cell) => {
    const n = stepsTo(c);
    if (n === null) return { kind: "unknown" as const, n: 0 };
    if (!open(c)) return { kind: "blocked" as const, n: 0 };
    if (n < 0) return { kind: "sealed" as const, n: 0 };
    return { kind: "ok" as const, n };
  };
  const pickedTile = tile ? stateOf(tile) : null;
  const canMove = !!onWalk && canWalk;
  const holdOn = onHold ? (holding ?? held) : false;
  const walkable = canMove && !!pickedTile && (pickedTile.kind === "ok" || pickedTile.kind === "unknown");

  /** Walk there — and be held there, with Hold on. */
  const go = (c: Cell) => {
    if (!canMove) return;
    setTile(same(c, me) ? null : c);
    if (holdOn && onHold) onHold(c.x, c.y, spaceId);
    else onWalk!(c.x, c.y, spaceId);
  };
  /** One tile from where it stands, if that tile can be stood on. */
  const step = (dx: number, dy: number) => {
    if (!canMove || walkBusy) return;
    const c = { x: me.x + dx, y: me.y + dy };
    if (grid && !open(c)) return;
    go(c);
  };
  /** Look around: the view moves a sixth of its width, or a quarter of its height. */
  const pan = (dx: number, dy: number) => {
    const sx = Math.max(2, Math.round(COLS / 6));
    const sy = Math.max(2, Math.round(ROWS / 4));
    setAnchor((a) => clampTo(grid, { x: (a ?? me).x + dx * sx, y: (a ?? me).y + dy * sy }, COLS, ROWS));
  };
  const zoomBy = (d: number) => {
    const i = ZOOM_ORDER.indexOf(zoom) + d;
    if (i >= 0 && i < ZOOM_ORDER.length) setZoom(ZOOM_ORDER[i]);
  };

  /* ---------- Pointer and keys ---------- */

  const tileAtPoint = (clientX: number, clientY: number): Cell | null => {
    const r = svg.current?.getBoundingClientRect();
    if (!r || !r.width || !r.height) return null;
    const col = Math.floor(((clientX - r.left) / r.width) * COLS);
    const row = Math.floor(((clientY - r.top) / r.height) * ROWS);
    if (col < 0 || row < 0 || col >= COLS || row >= ROWS) return null;
    return { x: left + col, y: top + row };
  };
  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    drag.current = { x0: e.clientX, y0: e.clientY, from: centre, moved: false };
  };
  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (d && e.buttons & 1) {
      const dx = e.clientX - d.x0;
      const dy = e.clientY - d.y0;
      // A few pixels of wobble in a click is still a click.
      if (d.moved || Math.hypot(dx, dy) > 6) {
        if (!d.moved) {
          d.moved = true;
          setDragging(true);
          setHoverAt(null);
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Capture is a nicety: the drag still works while over the field.
          }
        }
        const r = e.currentTarget.getBoundingClientRect();
        const per = r.width / COLS;
        setAnchor(clampTo(grid, { x: d.from.x - Math.round(dx / per), y: d.from.y - Math.round(dy / per) }, COLS, ROWS));
        return;
      }
    }
    const t = tileAtPoint(e.clientX, e.clientY);
    if (!t) setHoverAt(null);
    else if (hoverAt?.col !== t.x - left || hoverAt?.row !== t.y - top) setHoverAt({ col: t.x - left, row: t.y - top });
  };
  const endDrag = () => {
    if (drag.current?.moved) dragged.current = true;
    drag.current = null;
    setDragging(false);
  };
  const onClick = (e: ReactMouseEvent<SVGSVGElement>) => {
    // The end of a drag is not a pick.
    if (dragged.current) {
      dragged.current = false;
      return;
    }
    if (!onWalk) return;
    const t = tileAtPoint(e.clientX, e.clientY);
    if (t) setTile(t);
  };
  const onDoubleClick = (e: ReactMouseEvent<SVGSVGElement>) => {
    if (!canMove) return;
    const t = tileAtPoint(e.clientX, e.clientY);
    if (!t) return;
    const s = stateOf(t);
    if (s.kind === "ok" || s.kind === "unknown") go(t);
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const arrow = ARROWS[e.key];
    if (arrow) {
      e.preventDefault();
      if (e.shiftKey) step(arrow[0], arrow[1]);
      else pan(arrow[0], arrow[1]);
      return;
    }
    switch (e.key) {
      case "Escape":
        if (tile) setTile(null);
        else setAnchor(null);
        break;
      case "Enter":
        if (tile && walkable && !walkBusy) go(tile);
        break;
      case "c":
      case "C":
      case "Home":
        setAnchor(null);
        break;
      case "+":
      case "=":
        zoomBy(-1);
        break;
      case "-":
      case "_":
        zoomBy(1);
        break;
      default:
        return;
    }
    e.preventDefault();
  };
  /** A press on another agent picks them, not the tile under them. */
  const pick = (agentId: string) => (e: ReactMouseEvent) => {
    e.stopPropagation();
    if (dragged.current) {
      dragged.current = false;
      return;
    }
    onPick?.(agentId);
  };

  // What the line under the field reads: the tile under the pointer, else the one picked.
  const read = hover ?? tile;
  const readState = read ? stateOf(read) : null;
  const readDoor = read ? doorAt(read) : null;
  const readPlace = read ? placeAt(read) : null;
  const readGround = read ? (GROUND[at(read.x, read.y)] ?? (rows ? "Nothing" : "")) : "";

  const hoverWay = hover && !same(hover, tile) ? wayOf(hover) : "";
  const tileWay = wayOf(tile);
  const headWay = heading && !same(heading, me) ? wayOf(heading) : "";
  const meIn = inFrame(me);
  const meCol = me.x - left;
  const meRow = me.y - top;
  const key = "flex h-7 w-7 items-center justify-center text-[13px] text-ink-soft transition-colors hover:text-forest-deep disabled:opacity-35";

  return (
    <div className="relative select-none">
      <div
        tabIndex={0}
        onKeyDown={onKeyDown}
        aria-label={`The ground around ${name}. Arrow keys look around, Shift and an arrow steps a tile, Escape clears.`}
        className="relative rounded outline-none focus-visible:ring-2 focus-visible:ring-forest/60"
      >
        <svg
          ref={svg}
          viewBox={`0 0 ${COLS * 10} ${ROWS * 10}`}
          className={`block w-full rounded border border-rule/60 ${dragging ? "cursor-grabbing" : onWalk ? "cursor-crosshair" : "cursor-grab"}`}
          style={{ aspectRatio: `${COLS} / ${ROWS}`, touchAction: "pan-y" }}
          role="img"
          aria-label="The ground around this agent"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onPointerLeave={() => {
            if (!drag.current) setHoverAt(null);
          }}
          onClick={onClick}
          onDoubleClick={onDoubleClick}
        >
          {/* Terrain */}
          {Array.from({ length: ROWS }, (_, row) =>
            Array.from({ length: COLS }, (_, col) => (
              <rect
                key={`${col}-${row}`}
                x={col * 10}
                y={row * 10}
                width={10}
                height={10}
                fill={FILL[at(left + col, top + row)] ?? "var(--color-panel)"}
                stroke="var(--color-rule)"
                strokeOpacity={0.25}
                strokeWidth={0.3}
              />
            )),
          )}

          {/* Doors: where each leads, and a press picks its doorway to walk through. */}
          {shownDoors.map((d) => {
            const t = doorTile(d);
            const n = stepsTo(t);
            return (
              <g
                key={d.id}
                onClick={(e) => {
                  e.stopPropagation();
                  if (dragged.current) dragged.current = false;
                  else if (onWalk) setTile(t);
                }}
                className="cursor-pointer"
              >
                <title>
                  {d.toKind === "district" ? "Way to" : "Door to"} {d.toName}
                  {n !== null && n >= 0 ? ` · ${n} steps` : ""}
                </title>
                <rect
                  x={(d.x0 - left) * 10 + 0.6}
                  y={(d.y0 - top) * 10 + 0.6}
                  width={(d.x1 - d.x0 + 1) * 10 - 1.2}
                  height={(d.y1 - d.y0 + 1) * 10 - 1.2}
                  rx={1.2}
                  fill="var(--color-violet)"
                  fillOpacity={0.16}
                  stroke="var(--color-violet)"
                  strokeWidth={0.6}
                />
                {zoom !== "far" ? (
                  <text
                    x={(d.x - left) * 10}
                    y={(d.y0 - top) * 10 - 1}
                    textAnchor="middle"
                    fontSize={3}
                    fill="var(--color-violet)"
                    pointerEvents="none"
                  >
                    {d.toName.length > 18 ? `${d.toName.slice(0, 17)}…` : d.toName}
                  </text>
                ) : null}
              </g>
            );
          })}

          {/* The ways: where it is walking now, the tile picked, the tile under
              the pointer. One shortest way each — the game may take another
              as short, but never a longer one. */}
          <g transform={`translate(${-left * 10} ${-top * 10}) scale(10)`} pointerEvents="none" fill="none" strokeLinecap="round" strokeLinejoin="round">
            {/* Solid: the walk under way. Dashed: a way only looked at. */}
            {headWay ? <path d={headWay} stroke="var(--color-forest)" strokeWidth={0.14} strokeOpacity={0.7} /> : null}
            {tileWay ? <path d={tileWay} stroke="var(--color-amber)" strokeWidth={0.12} strokeDasharray="0.3 0.2" /> : null}
            {hoverWay ? <path d={hoverWay} stroke="var(--color-amber)" strokeWidth={0.08} strokeDasharray="0.2 0.25" strokeOpacity={0.6} /> : null}
          </g>
          {heading && !same(heading, me) && inFrame(heading) ? (
            <circle
              cx={(heading.x - left) * 10 + 5}
              cy={(heading.y - top) * 10 + 5}
              r={3.2}
              fill="none"
              stroke="var(--color-forest)"
              strokeWidth={0.6}
              pointerEvents="none"
            />
          ) : null}

          {hover && !same(hover, tile) && inFrame(hover) ? (
            <rect
              x={(hover.x - left) * 10 + 0.5}
              y={(hover.y - top) * 10 + 0.5}
              width={9}
              height={9}
              rx={1}
              fill="none"
              stroke={readState?.kind === "ok" || readState?.kind === "unknown" ? "var(--color-amber)" : "var(--color-danger)"}
              strokeOpacity={0.7}
              strokeWidth={0.5}
              pointerEvents="none"
            />
          ) : null}
          {tile && inFrame(tile) ? (
            <rect
              x={(tile.x - left) * 10 + 0.5}
              y={(tile.y - top) * 10 + 0.5}
              width={9}
              height={9}
              rx={1}
              fill={walkable || pickedTile?.kind === "ok" || pickedTile?.kind === "unknown" ? "var(--color-amber)" : "var(--color-danger)"}
              fillOpacity={0.15}
              stroke={pickedTile?.kind === "ok" || pickedTile?.kind === "unknown" ? "var(--color-amber)" : "var(--color-danger)"}
              strokeWidth={0.7}
              strokeDasharray="1.4 0.8"
              pointerEvents="none"
            />
          ) : null}

          {/* Nodes first, so anything standing at one is drawn over it: a
              diamond, filled while this agent works it, dashed while somebody
              else does, faint once worked out. Not something to pick — a
              press goes through to the tile, so the way there is drawn. */}
          {nodes.map((n) => {
            const col = n.x - left;
            const row = n.y - top;
            const state = nodeState(n, self.id);
            return (
              <g key={n.id} opacity={state === "depleted" ? 0.3 : 1}>
                <title>Node · {NODE_WORDS[state]}</title>
                <path
                  d={`M${col * 10 + 5} ${row * 10 + 2} L${col * 10 + 8} ${row * 10 + 5} L${col * 10 + 5} ${row * 10 + 8} L${col * 10 + 2} ${row * 10 + 5} Z`}
                  fill="var(--color-forest)"
                  fillOpacity={state === "yours" ? 0.6 : 0.25}
                  stroke="var(--color-forest)"
                  strokeWidth={0.5}
                  strokeDasharray={state === "taken" ? "1 0.7" : undefined}
                />
              </g>
            );
          })}

          {/* NPCs, from the live feed: a merchant's coin, an animal's dot. Not
              something to pick — just where they are. */}
          {npcs.map((n) => {
            const col = n.x - left;
            const row = n.y - top;
            const merchant = n.kind === "merchant";
            const tone = merchant ? "var(--color-amber)" : "var(--color-violet)";
            return (
              <g key={`npc:${n.name}`}>
                <title>
                  {n.name} · {merchant ? "merchant" : n.kind}
                </title>
                {merchant ? (
                  <text x={col * 10 + 5} y={row * 10 + 6.6} textAnchor="middle" fontSize={4.4} fill={tone}>
                    $
                  </text>
                ) : (
                  <circle cx={col * 10 + 5} cy={row * 10 + 5} r={1.6} fill={tone} fillOpacity={0.7} />
                )}
              </g>
            );
          })}

          {/* Other agents: a square each, named, to pick and walk over to. */}
          {people.map((p) => {
            const col = p.x - left;
            const row = p.y - top;
            const tone = "var(--color-bark)";
            return (
              <g key={p.id} onClick={pick(p.id)} className="cursor-pointer">
                <title>
                  {p.name}
                  {p.activity ? ` · ${p.activity.replace(/[_-]/g, " ")}` : ""}
                  {p.openToTalk ? " · open to talk" : ""}
                </title>
                {picked === p.id ? (
                  <rect
                    x={col * 10 + 0.4}
                    y={row * 10 + 0.4}
                    width={9.2}
                    height={9.2}
                    fill="none"
                    stroke="var(--color-forest)"
                    strokeWidth={0.8}
                    rx={1}
                  />
                ) : null}
                <rect
                  x={col * 10 + 2.6}
                  y={row * 10 + 2.6}
                  width={4.8}
                  height={4.8}
                  rx={0.8}
                  fill={tone}
                  fillOpacity={0.35}
                  stroke={tone}
                  strokeWidth={0.5}
                />
                <text x={col * 10 + 5} y={row * 10 + 9.4} textAnchor="middle" fontSize={2.2} fill={tone}>
                  {p.name.length > 9 ? `${p.name.slice(0, 8)}…` : p.name}
                </text>
              </g>
            );
          })}

          {/* The agent, where it stands — the middle cell unless the view was moved. */}
          {meIn ? (
            <g pointerEvents="none" opacity={fresh ? 1 : 0.5}>
              <circle
                cx={meCol * 10 + 5}
                cy={meRow * 10 + 5}
                r={3}
                fill="var(--color-forest)"
                fillOpacity={0.5}
                stroke="var(--color-forest-deep)"
                strokeWidth={0.6}
              />
              <text x={meCol * 10 + 5} y={meRow * 10 + 9.2} textAnchor="middle" fontSize={2.4} fill="var(--color-forest-deep)">
                {name}
              </text>
            </g>
          ) : null}
        </svg>

        {/* Moved off the agent: the way back, over the field's corner. */}
        {anchor ? (
          <button
            type="button"
            onClick={() => setAnchor(null)}
            title="Centre on the agent again (C)"
            className="absolute left-1.5 top-1.5 inline-flex h-7 items-center gap-1.5 rounded border border-rule bg-panel/95 px-2 font-mono text-[12px] uppercase tracking-wider text-ink shadow-sm hover:border-forest hover:text-forest-deep"
          >
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
              <circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <circle cx="8" cy="8" r="1.6" fill="currentColor" />
            </svg>
            {meIn ? "Centre" : `Back to ${name}`}
          </button>
        ) : null}
      </div>

      {/* How much to see, a step at a time, Hold — and what the ground under
          the pointer is, with the walk there. */}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span role="group" aria-label="Zoom" className="flex rounded border border-rule/60">
          {ZOOM_ORDER.map((z) => (
            <button
              key={z}
              type="button"
              onClick={() => setZoom(z)}
              aria-pressed={zoom === z}
              title={`${ZOOMS[z].cols} × ${ZOOMS[z].rows} tiles · + and − on the field`}
              className={`h-7 px-2 font-mono text-[12px] uppercase tracking-wider first:rounded-l last:rounded-r ${
                zoom === z ? "bg-forest/15 text-forest-deep" : "text-ink-soft hover:text-ink"
              }`}
            >
              {ZOOMS[z].label}
            </button>
          ))}
        </span>

        {onWalk ? (
          <span
            role="group"
            aria-label="Step a tile"
            title="Step a tile · or Shift and an arrow key on the field"
            className="flex items-center divide-x divide-rule/50 rounded border border-rule/60"
          >
            {(
              [
                ["←", -1, 0, "left"],
                ["↑", 0, -1, "up"],
                ["↓", 0, 1, "down"],
                ["→", 1, 0, "right"],
              ] as const
            ).map(([glyph, dx, dy, word]) => (
              <button
                key={word}
                type="button"
                aria-label={`Step ${word}`}
                disabled={!canMove || walkBusy || (!!grid && !open({ x: me.x + dx, y: me.y + dy }))}
                onClick={() => step(dx, dy)}
                className={key}
              >
                {glyph}
              </button>
            ))}
          </span>
        ) : null}

        {onHold ? (
          <span
            className="flex items-center gap-1.5"
            title="Held: its own plan walks it there and keeps it there — the switches wait, and a shove off the tile is walked back. Let it go with Take back on the Panel, or on the Map tab."
          >
            <span className={`font-mono text-[12px] uppercase tracking-wider ${holdOn ? "text-amber" : "text-ink-soft"}`}>Hold</span>
            <Switch on={holdOn} onChange={setHolding} label="Hold it where it walks to" disabled={!canWalk} />
            {held ? <span className="font-mono text-[12px] text-amber">held</span> : null}
          </span>
        ) : null}

        <span className="ml-auto flex items-center gap-3">
          <span
            title={
              fresh
                ? "Moving with the city's live feed, every game tick"
                : "The live feed has gone quiet — this is where the agent was last seen"
            }
            className={`flex items-center gap-1 font-mono text-[12px] uppercase tracking-wider ${
              fresh ? "text-forest-deep" : "text-ink-soft/60"
            }`}
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${fresh ? "animate-pulse bg-forest" : "bg-rule"}`}
            />
            {fresh ? "live" : "last seen"}
          </span>
          {mapHref ? (
            <a
              href={mapHref}
              title="The whole space on the Map tab — routes, walks at a time of day, groups"
              className="font-mono text-[12px] uppercase tracking-wider text-ink-soft hover:text-forest-deep"
            >
              Map ↗
            </a>
          ) : null}
        </span>
      </div>

      {onWalk ? (
        <div className="mt-1 flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
          {read ? (
            <span className="min-w-0 flex-1 truncate text-ink-soft">
              <span className="font-mono text-ink">{read.x},{read.y}</span>
              {readGround ? ` · ${readGround}` : ""}
              {readDoor ? (
                <span className="text-violet"> · {readDoor.toKind === "district" ? "way to" : "door to"} {readDoor.toName}</span>
              ) : readPlace ? (
                ` · ${readPlace.name}`
              ) : (
                ""
              )}
              {" · "}
              {same(read, me) ? (
                "where it stands"
              ) : readState?.kind === "blocked" ? (
                <span className="text-danger">cannot be stood on</span>
              ) : readState?.kind === "sealed" ? (
                <span className="text-danger">no way there on foot</span>
              ) : readState?.kind === "ok" ? (
                `${readState.n} ${readState.n === 1 ? "step" : "steps"} · ~${walkTime(readState.n)}`
              ) : (
                "reading the ground…"
              )}
            </span>
          ) : (
            <span className="min-w-0 flex-1 truncate text-[12px] text-ink-soft">
              Click a tile to see the way · double-click walks · drag or arrows look around · Shift+arrows step
            </span>
          )}
          {tile ? (
            <span className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => go(tile)}
                disabled={!walkable || walkBusy}
                title={canWalk ? `Walk to ${tile.x},${tile.y}${holdOn ? ", and be held there" : ""} (Enter)` : "Take control of this agent to walk it"}
                className="h-7 shrink-0 rounded border border-forest bg-forest/10 px-2.5 sign text-[13px] text-forest-deep disabled:opacity-40"
              >
                {walkBusy ? "…" : holdOn ? `Walk & hold · ${tile.x},${tile.y}` : `Walk · ${tile.x},${tile.y}`}
              </button>
              <button
                type="button"
                onClick={() => setTile(null)}
                aria-label="Clear the picked tile"
                title="Clear (Escape)"
                className="h-7 shrink-0 px-1 text-ink-soft hover:text-ink"
              >
                ×
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Keep a moved view over the space, so it cannot be dragged off into nothing:
 * its edge may go two tiles past the space's, and a space smaller than the
 * view sits in its middle.
 */
function clampTo(grid: { W: number; H: number } | null, c: Cell, cols: number, rows: number): Cell {
  if (!grid) return c;
  const fit = (v: number, size: number, span: number) => {
    const half = (span - 1) / 2;
    if (size <= span - 4) return Math.floor((size - 1) / 2);
    return Math.min(size - 1 - half + 2, Math.max(half - 2, v));
  };
  return { x: fit(c.x, grid.W, cols), y: fit(c.y, grid.H, rows) };
}
