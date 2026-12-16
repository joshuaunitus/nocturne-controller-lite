"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import type { MapModel } from "@/lib/maps/model";
import { walkTime } from "@/lib/maps/walk";
import { Ground, gridSteps, RULER_H, RULER_W, type Box4, type GroundShown } from "./Ground";
import { AMBER } from "./shared";

/**
 * The map's viewport: drag to pan; scroll, pinch or use the
 * buttons to zoom; rulers number the grid along the top and left, a scale bar
 * says how far a stretch is and how long it takes on foot, and a chip by the
 * pointer names its tile. What a click does is the page's to say — this only
 * says which tile was clicked.
 *
 * The tile under the pointer goes straight into the chip, the highlight and
 * the tool's preview line, without a redraw, so moving the pointer stays cheap
 * on a map with a few hundred agents on it.
 */

export interface MapCanvasHandle {
  /** Bring a box of tiles into view, with some of its surroundings. */
  focusOn: (b: Box4, min?: number) => void;
  fitAll: () => void;
  /** Look again at the tile under the pointer: what the chip and preview say has changed. */
  repaint: () => void;
}

export interface MapCanvasProps {
  model: MapModel;
  shown: GroundShown;
  /** The district's line colour, for the frame. */
  accent: string;
  cursor: string;
  /** What sits on the ground, in tile units; told how many tiles a screen pixel is. */
  children: (ctx: { k: number; fs: (px: number) => number; view: Box4 }) => ReactNode;
  /** A click or a tap that did not drag. */
  onTile: (x: number, y: number, how: { touch: boolean; fx: number; fy: number; k: number }) => void;
  /** The tile under the pointer, as it changes; null when it leaves. Cheap: called only on a new tile. */
  onHover?: (x: number | null, y: number | null, fx: number, fy: number, k: number) => void;
  /** A second line in the chip by the pointer, for the tile at (x, y). */
  chipLine?: (x: number, y: number) => string;
  /** The tool's line to the pointer, as an SVG path in tile units, for the tile at (x, y). */
  previewPath?: (x: number, y: number) => string;
  /**
   * Keys the page may take, told whether Shift and Ctrl (or ⌘) are held;
   * true when it took one. An arrow it does not take pans the map — or, with
   * Shift, steps the agent (`onStep`).
   */
  onKey?: (key: MapKey, mods: { shift: boolean; ctrl: boolean }) => boolean | void;
  onStep?: (dx: number, dy: number) => void;
  /**
   * A press on something the page lets be dragged — a plan's marker: told
   * where, in tiles, it says whether it takes the press. Taken, the pointer
   * drags it instead of the map: `onDragMove` on each new tile, `onDragEnd`
   * where it is let go, or with nulls when the drag is called off. A press
   * that never moves is a click, like any other.
   */
  onDragStart?: (fx: number, fy: number, k: number) => boolean;
  onDragMove?: (x: number, y: number) => void;
  onDragEnd?: (x: number | null, y: number | null) => void;
  /** Buttons over the map's top-right corner, under the zoom buttons. */
  corner?: ReactNode;
  label: string;
}

/** The keys a page can be told of; letters lower case. */
export type MapKey = "Escape" | "Enter" | "Backspace" | "Delete" | "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "r" | "z";
const PAGE_KEYS = new Set<string>(["Escape", "Enter", "Backspace", "Delete", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "r", "z"]);

/** The scale bar's lengths, in tiles: the shortest that is at least 56 px on screen. */
const SCALE_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500];
/** The map box is never shorter than this, so a very wide map stays usable on a phone. */
const MIN_HEIGHT = 260;

export const MapCanvas = forwardRef<MapCanvasHandle, MapCanvasProps>(function MapCanvas(
  { model, shown, accent, cursor, children, onTile, onHover, chipLine, previewPath, onKey, onStep, onDragStart, onDragMove, onDragEnd, corner, label },
  ref,
) {
  const W = model.width;
  const H = model.height;
  const [view, setView] = useState<Box4>({ x: 0, y: 0, w: W, h: H });
  const [px, setPx] = useState(800);
  const [ar, setAr] = useState(W / H);

  const box = useRef<HTMLDivElement>(null);
  const chip = useRef<HTMLDivElement>(null);
  const chipXY = useRef<HTMLSpanElement>(null);
  const chipNote = useRef<HTMLSpanElement>(null);
  const cell = useRef<SVGRectElement>(null);
  const preview = useRef<SVGPathElement>(null);
  const viewRef = useRef(view);
  const clampRef = useRef<(v: Box4) => Box4>((v) => v);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<
    | { kind: "pan"; id: number; x: number; y: number; vx: number; vy: number; moved: boolean }
    | { kind: "pinch"; d0: number; tx: number; ty: number; w0: number }
    | { kind: "drag"; id: number; x: number; y: number; moved: boolean; tile: number }
    | null
  >(null);
  const lastTile = useRef(-2);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  const sized = useRef(false);
  const pendingFocus = useRef<{ b: Box4; min: number } | null>(null);

  // The box's width (screen pixels per tile come from it) and its shape.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const { width, height } = e.contentRect;
      // Hidden, or caught mid-resize at no size: keep the last good size, or the view would turn to NaN.
      if (width <= 0 || height <= 0) return;
      sized.current = true;
      setPx(width);
      setAr(width / height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const k = view.w / Math.max(1, px); // tiles per screen pixel
  const ppt = 1 / k; // screen px per tile
  const fs = useCallback((pxSize: number) => pxSize * k, [k]);

  const clamp = useCallback(
    (v: Box4) => {
      // The widest view that fits the box's shape: the whole map, or its full height.
      const fit = Math.min(W, H * ar);
      const most = fit > W * 0.995 ? W : fit;
      // As close as a sixteenth of the map across, or ten tiles on a small one.
      const least = Math.min(most, Math.max(most / 16, 10));
      const w = Math.min(most, Math.max(least, Number.isFinite(v.w) && v.w > 0 ? v.w : most));
      const h = Math.min(H, w / ar);
      const x = Number.isFinite(v.x) ? v.x : 0;
      const y = Number.isFinite(v.y) ? v.y : 0;
      return { w, h, x: Math.min(W - w, Math.max(0, x)), y: Math.min(H - h, Math.max(0, y)) };
    },
    [W, H, ar],
  );
  /** A view round a box: the box and its surroundings, at least `min` tiles across. */
  const fitTo = useCallback(
    (b: Box4, min = 36) => {
      const w = Math.max(b.w * 1.8, b.h * 1.8 * ar, min);
      return clamp({ w, h: 0, x: b.x + b.w / 2 - w / 2, y: b.y + b.h / 2 - w / ar / 2 });
    },
    [ar, clamp],
  );

  useEffect(() => {
    viewRef.current = view;
    clampRef.current = clamp;
  });
  // When the box changes shape, fit the view to it.
  useEffect(() => {
    const aim = pendingFocus.current;
    if (aim && sized.current) {
      pendingFocus.current = null;
      setView(fitTo(aim.b, aim.min));
    } else setView((v) => clamp(v));
  }, [clamp, fitTo]);
  // A new space starts at the whole map.
  useEffect(() => {
    setView({ x: 0, y: 0, w: W, h: H });
  }, [model.id, W, H]);

  const zoom = (factor: number, cx = view.x + view.w / 2, cy = view.y + view.h / 2) =>
    setView((v) => {
      const w = v.w * factor;
      return clamp({ w, h: 0, x: cx - ((cx - v.x) * w) / v.w, y: cy - ((cy - v.y) * w) / v.w });
    });
  const fitAll = useCallback(() => setView(clamp({ x: 0, y: 0, w: W, h: 0 })), [clamp, W]);

  // Wheel zoom, around the pointer. Registered by hand so it can stop the page scrolling, which it
  // does only while the map can still zoom that way: at either end, the wheel scrolls the page.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const v = viewRef.current;
      const r = el.getBoundingClientRect();
      const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? r.height : 1);
      const factor = Math.exp(Math.max(-0.5, Math.min(0.5, dy * 0.0015)));
      const cx = v.x + ((e.clientX - r.left) / r.width) * v.w;
      const cy = v.y + ((e.clientY - r.top) / r.height) * v.h;
      const w = v.w * factor;
      const next = clampRef.current({ w, h: 0, x: cx - ((cx - v.x) * w) / v.w, y: cy - ((cy - v.y) * w) / v.w });
      if (Math.abs(next.w - v.w) < 1e-6 && Math.abs(next.x - v.x) < 1e-6 && Math.abs(next.y - v.y) < 1e-6) return;
      e.preventDefault();
      viewRef.current = next;
      setView(next);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  /** Where a screen point falls on the map, in tiles. */
  const at = (clientX: number, clientY: number) => {
    const r = box.current!.getBoundingClientRect();
    const fx = view.x + ((clientX - r.left) / r.width) * view.w;
    const fy = view.y + ((clientY - r.top) / r.height) * view.h;
    return { r, fx, fy, tx: Math.floor(fx), ty: Math.floor(fy) };
  };

  /** The chip's words, the tile highlight and the tool's preview line, for the tile at `idx` (-1: none). */
  const paintTile = (idx: number) => {
    const tx = idx % W;
    const ty = Math.floor(idx / W);
    const line = idx >= 0 && chipLine ? chipLine(tx, ty) : "";
    const d = idx >= 0 && previewPath ? previewPath(tx, ty) : "";
    const c = cell.current;
    if (c) {
      c.setAttribute("display", idx >= 0 ? "inline" : "none");
      if (idx >= 0) {
        c.setAttribute("x", String(tx));
        c.setAttribute("y", String(ty));
      }
    }
    if (chipXY.current) chipXY.current.textContent = idx >= 0 ? `x ${tx} · y ${ty}` : "";
    if (chipNote.current) {
      chipNote.current.textContent = line;
      chipNote.current.style.display = line ? "block" : "none";
    }
    preview.current?.setAttribute("d", d);
  };

  /** Follows a mouse or pen over the map: the tile's chip by the pointer. */
  const track = (clientX: number, clientY: number) => {
    if (!box.current) return;
    lastPointer.current = { x: clientX, y: clientY };
    const { r, fx, fy, tx, ty } = at(clientX, clientY);
    const inside = tx >= 0 && ty >= 0 && tx < W && ty < H;
    const idx = inside ? ty * W + tx : -1;
    if (idx !== lastTile.current) {
      lastTile.current = idx;
      paintTile(idx);
      onHover?.(inside ? tx : null, inside ? ty : null, fx, fy, k);
    }
    const c = chip.current;
    if (c) {
      if (!inside) c.style.visibility = "hidden";
      else {
        // Below and to the right of the pointer, flipped where it would run off the map.
        const lx = clientX - r.left;
        const ly = clientY - r.top;
        const cw = c.offsetWidth;
        const ch = c.offsetHeight;
        const x = lx + 16 + cw > r.width - 6 ? lx - 10 - cw : lx + 16;
        const y = ly + 20 + ch > r.height - 6 ? ly - 10 - ch : ly + 20;
        c.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
        c.style.visibility = "visible";
      }
    }
  };
  const untrack = () => {
    lastPointer.current = null;
    lastTile.current = -2;
    if (chip.current) chip.current.style.visibility = "hidden";
    paintTile(-1);
    onHover?.(null, null, 0, 0, k);
  };
  const repaint = () => {
    lastTile.current = -2;
    const p = lastPointer.current;
    if (p) track(p.x, p.y);
    else preview.current?.setAttribute("d", "");
  };
  const repaintRef = useRef(repaint);
  repaintRef.current = repaint;

  useImperativeHandle(
    ref,
    () => ({
      focusOn: (b: Box4, min = 36) => {
        if (!sized.current) pendingFocus.current = { b, min };
        setView(fitTo(b, min));
      },
      fitAll,
      repaint: () => repaintRef.current(),
    }),
    [fitTo, fitAll],
  );

  const endPointer = (e: React.PointerEvent, maybeClick: boolean) => {
    const g = gesture.current;
    pointers.current.delete(e.pointerId);
    if (g?.kind === "drag") {
      if (g.id !== e.pointerId) return;
      gesture.current = null;
      const { fx, fy, tx, ty } = at(e.clientX, e.clientY);
      const inside = tx >= 0 && ty >= 0 && tx < W && ty < H;
      if (g.moved && maybeClick && inside) onDragEnd?.(tx, ty);
      else {
        onDragEnd?.(null, null);
        // Pressed and let go without moving: a click.
        if (!g.moved && maybeClick && inside) onTile(tx, ty, { touch: e.pointerType === "touch", fx, fy, k });
      }
      if (e.pointerType === "mouse" && maybeClick) track(e.clientX, e.clientY);
      return;
    }
    if (g?.kind === "pinch") {
      // A finger left of two: go on panning with the other, and do not count the lift as a tap.
      const rest = [...pointers.current.entries()][0];
      gesture.current = rest ? { kind: "pan", id: rest[0], x: rest[1].x, y: rest[1].y, vx: viewRef.current.x, vy: viewRef.current.y, moved: true } : null;
      return;
    }
    if (g?.kind === "pan" && g.id === e.pointerId) {
      gesture.current = null;
      if (maybeClick && !g.moved) {
        const { fx, fy, tx, ty } = at(e.clientX, e.clientY);
        if (tx >= 0 && ty >= 0 && tx < W && ty < H) onTile(tx, ty, { touch: e.pointerType === "touch", fx, fy, k });
      }
    }
    if (e.pointerType === "mouse" && maybeClick) track(e.clientX, e.clientY);
  };

  /* ---------- Rulers and scale ---------- */

  const { major } = gridSteps(k);
  const vx0 = Math.max(0, view.x);
  const vx1 = Math.min(W, view.x + view.w);
  const vy0 = Math.max(0, view.y);
  const vy1 = Math.min(H, view.y + view.h);
  const marks = (from: number, to: number) => {
    const out: number[] = [];
    for (let v = Math.ceil(from / major) * major; v < to; v += major) out.push(v);
    return out;
  };
  const scale = SCALE_STEPS.find((s) => s * ppt >= 56) ?? SCALE_STEPS[SCALE_STEPS.length - 1];

  return (
    <div className="overflow-hidden rounded-t-md border border-b-0" style={{ borderColor: accent }}>
      <div
        ref={box}
        tabIndex={0}
        role="group"
        aria-roledescription="map"
        aria-label={label}
        className="relative w-full touch-none overflow-hidden select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-forest"
        style={{ aspectRatio: `${W} / ${H}`, minHeight: MIN_HEIGHT, maxHeight: "74vh", cursor }}
        onPointerDown={(e) => {
          if (e.pointerType === "mouse" && e.button !== 0) return;
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // A pointer the browser has already let go of; the drag works without capture.
          }
          if (pointers.current.size === 1) {
            const { fx, fy, tx, ty } = at(e.clientX, e.clientY);
            gesture.current = onDragStart?.(fx, fy, k)
              ? { kind: "drag", id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, tile: ty * W + tx }
              : { kind: "pan", id: e.pointerId, x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false };
          } else if (pointers.current.size === 2) {
            // A second finger: whatever was being dragged is let go where it was, and the two pinch.
            if (gesture.current?.kind === "drag") onDragEnd?.(null, null);
            const [a, b] = [...pointers.current.values()];
            const r = box.current!.getBoundingClientRect();
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2;
            gesture.current = {
              kind: "pinch",
              d0: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
              tx: view.x + ((mx - r.left) / r.width) * view.w,
              ty: view.y + ((my - r.top) / r.height) * view.h,
              w0: view.w,
            };
          }
        }}
        onPointerMove={(e) => {
          const p = pointers.current.get(e.pointerId);
          if (p) {
            p.x = e.clientX;
            p.y = e.clientY;
          }
          const g = gesture.current;
          if (g?.kind === "drag") {
            if (g.id !== e.pointerId) return;
            if (!g.moved && Math.hypot(e.clientX - g.x, e.clientY - g.y) > (e.pointerType === "mouse" ? 4 : 8)) g.moved = true;
            if (!g.moved) return;
            const { tx, ty } = at(e.clientX, e.clientY);
            const inside = tx >= 0 && ty >= 0 && tx < W && ty < H;
            const tile = inside ? ty * W + tx : -1;
            if (tile !== g.tile && inside) {
              g.tile = tile;
              onDragMove?.(tx, ty);
            }
            if (e.pointerType !== "touch") track(e.clientX, e.clientY);
            return;
          }
          if (g?.kind === "pinch") {
            if (pointers.current.size < 2) return;
            const [a, b] = [...pointers.current.values()];
            const r = box.current!.getBoundingClientRect();
            const w = (g.w0 * g.d0) / Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2;
            setView(clamp({ w, h: 0, x: g.tx - ((mx - r.left) / r.width) * w, y: g.ty - ((my - r.top) / r.height) * (w / ar) }));
            return;
          }
          if (g?.kind === "pan" && g.id === e.pointerId) {
            const dx = e.clientX - g.x;
            const dy = e.clientY - g.y;
            if (!g.moved && Math.hypot(dx, dy) > (e.pointerType === "mouse" ? 4 : 8)) {
              g.moved = true;
              if (chip.current) chip.current.style.visibility = "hidden";
            }
            if (g.moved) {
              const s = view.w / box.current!.getBoundingClientRect().width;
              setView(clamp({ w: view.w, h: 0, x: g.vx - dx * s, y: g.vy - dy * s }));
              return;
            }
          }
          if (e.pointerType === "touch" || g) return;
          // Over the buttons: no chip or pointing at the map under them.
          if ((e.target as Element).closest("button")) untrack();
          else track(e.clientX, e.clientY);
        }}
        onPointerUp={(e) => endPointer(e, true)}
        onPointerCancel={(e) => endPointer(e, false)}
        onPointerLeave={(e) => {
          if (e.pointerType !== "touch" && !gesture.current) untrack();
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          const nudge = 0.15;
          // The page first: a key it takes is not the map's.
          const name = e.key.length === 1 ? e.key.toLowerCase() : e.key;
          if (PAGE_KEYS.has(name) && onKey?.(name as MapKey, { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey })) {
            e.preventDefault();
            return;
          }
          if (e.shiftKey && onStep && e.key.startsWith("Arrow")) {
            const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key as "ArrowLeft"];
            if (d) {
              onStep(d[0], d[1]);
              e.preventDefault();
            }
            return;
          }
          switch (e.key) {
            case "ArrowLeft":
              setView((v) => clamp({ ...v, x: v.x - v.w * nudge }));
              break;
            case "ArrowRight":
              setView((v) => clamp({ ...v, x: v.x + v.w * nudge }));
              break;
            case "ArrowUp":
              setView((v) => clamp({ ...v, y: v.y - v.h * nudge }));
              break;
            case "ArrowDown":
              setView((v) => clamp({ ...v, y: v.y + v.h * nudge }));
              break;
            case "+":
            case "=":
              zoom(1 / 1.4);
              break;
            case "-":
            case "_":
              zoom(1.4);
              break;
            case "0":
              fitAll();
              break;
            default:
              return;
          }
          e.preventDefault();
        }}
      >
        <svg viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`} className="block h-full w-full" aria-hidden="true">
          <Ground model={model} shown={shown} k={k} view={view} />
          {children({ k, fs, view })}
          {/* The tool's line to the pointer, and the tile under it. Drawn by paintTile(), not by React. */}
          <path ref={preview} fill="none" stroke={AMBER} strokeWidth={fs(2.5)} strokeDasharray={`${fs(6)} ${fs(4)}`} strokeLinecap="round" strokeLinejoin="round" opacity={0.9} pointerEvents="none" />
          <rect ref={cell} width={1} height={1} fill={AMBER} fillOpacity={0.14} stroke={AMBER} strokeWidth={fs(1.5)} display="none" pointerEvents="none" />
        </svg>

        {/* Rulers along the top and left edges, numbering the labelled grid lines; each number names the tile that starts there. */}
        {shown.grid ? (
          <>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 overflow-hidden border-b border-rule/60 bg-panel/85 font-mono text-[10.5px] leading-none text-ink-soft"
              style={{ height: RULER_H }}
            >
              {marks(vx0, vx1).map((x) => {
                const left = (x - view.x) * ppt;
                return left < RULER_W + 2 || left > px - 24 ? null : (
                  <span key={x} className="absolute top-0 flex h-full items-center border-l border-ink-soft/60 pl-1" style={{ left }}>
                    {x}
                  </span>
                );
              })}
            </div>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 overflow-hidden border-r border-rule/60 bg-panel/85 font-mono text-[10.5px] leading-none text-ink-soft"
              style={{ width: RULER_W }}
            >
              {marks(vy0, vy1).map((y) => {
                const top = (y - view.y) * ppt;
                return top < RULER_H + 2 ? null : (
                  <span key={y} className="absolute left-0 w-full border-t border-ink-soft/60 pt-0.5 pr-1 text-right" style={{ top }}>
                    {y}
                  </span>
                );
              })}
            </div>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 left-0 flex items-center justify-center border-r border-b border-rule/60 bg-panel font-mono text-[9.5px] text-ink-soft"
              style={{ width: RULER_W, height: RULER_H }}
            >
              x,y
            </div>
          </>
        ) : null}

        {/* The scale: a bar of a round number of tiles, and how long it takes to walk. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute right-2 bottom-2 flex flex-col items-end rounded bg-panel/75 px-1.5 pt-0.5 pb-1 font-mono text-[10.5px] leading-tight text-ink-soft"
        >
          <div>
            {scale} {scale === 1 ? "tile" : "tiles"} · {walkTime(scale)} on foot
          </div>
          <div className="mt-0.5 h-1.5 border-x border-b border-ink-soft" style={{ width: scale * ppt }} />
        </div>

        {/* The pointer's tile, by the pointer. Moved and filled in by track() and paintTile(). */}
        <div
          ref={chip}
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 z-20 rounded border border-rule bg-panel/95 px-1.5 py-0.5 font-mono text-[11.5px] leading-snug text-ink shadow-sm"
          style={{ visibility: "hidden" }}
        >
          <span ref={chipXY} className="block whitespace-nowrap" />
          <span ref={chipNote} className="block whitespace-nowrap text-[10.5px] text-ink-soft" style={{ display: "none" }} />
        </div>

        {/* Zoom, and whatever the page puts beside it, under the top ruler. */}
        <div className="absolute top-7 right-2 flex flex-col gap-1.5">
          <div className="flex flex-col overflow-hidden rounded border border-rule bg-panel/95 shadow-sm">
            {[
              { label: "Zoom in", text: "+", run: () => zoom(1 / 1.4) },
              { label: "Zoom out", text: "−", run: () => zoom(1.4) },
              { label: "Show the whole map", text: "⤢", run: fitAll },
            ].map((b) => (
              <button
                key={b.label}
                type="button"
                aria-label={b.label}
                title={b.label}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={b.run}
                className="h-9 w-9 border-b border-rule/60 text-[18px] leading-none text-ink last:border-b-0 hover:bg-panel-2"
              >
                {b.text}
              </button>
            ))}
          </div>
          {corner ? <div onPointerDown={(e) => e.stopPropagation()}>{corner}</div> : null}
        </div>
      </div>
    </div>
  );
});
