"use client";

import { memo } from "react";
import type { MapModel } from "@/lib/maps/model";
import { AMBER } from "./shared";

/**
 * The ground of a space as the directory draws its maps: smooth terrain,
 * places as blocks (parks green, big zones tinted under the streets), the
 * grid, building plots, names that keep a readable size whatever the zoom,
 * and the doors. Everything that moves sits on top of this, elsewhere.
 *
 * It depends only on the view and the layer switches, so pointing at things
 * and everything live redraw only what sits on top.
 */

export interface Box4 {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GroundShown {
  grid: boolean;
  labels: boolean;
  doors: boolean;
  plots: boolean;
}

/** Grid spacings, in tiles. Labelled lines are at least 40 px apart; the faint lines between, at least 10 px. */
const STEPS = [1, 2, 5, 10, 20, 50, 100, 200];

export function gridSteps(k: number) {
  const ppt = 1 / k;
  const major = STEPS.find((s) => s * ppt >= 40) ?? STEPS[STEPS.length - 1];
  const minor = STEPS.find((s) => s * ppt >= 10 && major % s === 0) ?? major;
  return { major, minor };
}

/** The rulers' thickness, in px: the left one wide enough for "333", the top one for a line of 10.5 px type. */
export const RULER_W = 28;
export const RULER_H = 20;

/** Markers' radius on screen, in px: what they are drawn at, and what a hit test allows round them. */
export const MARK = { door: 5, exit: 7, enemy: 6, merchant: 6, resource: 3.2, agent: 3, ours: 7.5, npc: 6 };

export const Ground = memo(function Ground({ model, shown, k, view }: { model: MapModel; shown: GroundShown; k: number; view: Box4 }) {
  const W = model.width;
  const H = model.height;
  const fs = (pxSize: number) => pxSize * k; // a screen size, in tile units
  // A label sized to its block: as large as fits, between 9 and 14 px; hidden below 9.
  const labelSize = (name: string, wTiles: number) => {
    const fit = (wTiles / k - 8) / (name.length * 0.56);
    return fit < 9 ? null : Math.min(14, fit);
  };
  // The grid: lines on tile edges, as fine as the zoom allows. Labelled lines are heavier.
  const { major, minor } = gridSteps(k);
  const vx0 = Math.max(0, view.x);
  const vx1 = Math.min(W, view.x + view.w);
  const vy0 = Math.max(0, view.y);
  const vy1 = Math.min(H, view.y + view.h);
  const gridLines = (step: number, skip: number) => {
    let d = "";
    for (let x = Math.ceil(vx0 / step) * step; x <= vx1; x += step) if (!skip || x % skip) d += `M${x} ${vy0}V${vy1}`;
    for (let y = Math.ceil(vy0 / step) * step; y <= vy1; y += step) if (!skip || y % skip) d += `M${vx0} ${y}H${vx1}`;
    return d;
  };

  return (
    <g pointerEvents="none">
      <rect x={0} y={0} width={W} height={H} fill="var(--map-land)" />
      {model.terrain.water ? <path d={model.terrain.water} fill="var(--map-water)" fillRule="evenodd" /> : null}
      {model.terrain.open ? <path d={model.terrain.open} fill="var(--map-open)" fillRule="evenodd" /> : null}
      {model.terrain.floor ? <path d={model.terrain.floor} fill="var(--map-floor)" fillRule="evenodd" /> : null}
      {/* Zones: large places tinted under the streets. */}
      {model.places
        .filter((p) => p.zone)
        .map((p) => (
          <rect
            key={p.id}
            x={p.x}
            y={p.y}
            width={p.w}
            height={p.h}
            fill={p.kind === "park" ? "var(--map-park)" : "transparent"}
            fillOpacity={0.55}
            stroke={p.kind === "park" ? "var(--map-park-edge)" : "var(--map-block-edge)"}
            strokeWidth={fs(1)}
            strokeDasharray={`${fs(6)} ${fs(4)}`}
          />
        ))}
      {model.terrain.street ? <path d={model.terrain.street} fill="var(--map-street)" fillRule="evenodd" /> : null}

      {/* Places: parks green, everything else a building block. */}
      {model.places
        .filter((p) => !p.zone)
        .map((p) => {
          const park = p.kind === "park";
          return (
            <rect
              key={p.id}
              x={p.x + 0.15}
              y={p.y + 0.15}
              width={Math.max(0.2, p.w - 0.3)}
              height={Math.max(0.2, p.h - 0.3)}
              rx={0.8}
              fill={park ? "var(--map-park)" : "var(--map-block)"}
              stroke={park ? "var(--map-park-edge)" : "var(--map-block-edge)"}
              strokeWidth={fs(1)}
            />
          );
        })}

      {/* The grid: over the ground and the blocks, under everything placed on them. */}
      {shown.grid ? (
        <g>
          {minor < major ? <path d={gridLines(minor, major)} fill="none" stroke="var(--map-ink)" strokeOpacity={0.07} strokeWidth={fs(1)} /> : null}
          <path d={gridLines(major, 0)} fill="none" stroke="var(--map-ink)" strokeOpacity={0.18} strokeWidth={fs(1)} />
        </g>
      ) : null}

      {shown.plots
        ? model.plots.map((p) => (
            <g key={p.id}>
              <rect x={p.x} y={p.y} width={p.w} height={p.h} fill="transparent" stroke={AMBER} strokeWidth={fs(1.25)} strokeDasharray={`${fs(4)} ${fs(3)}`} />
              {p.w / k > 22 ? (
                <text x={p.x + p.w / 2} y={p.y + p.h / 2} fontSize={fs(10.5)} textAnchor="middle" dominantBaseline="central" fill="var(--map-ink-soft)" className="font-mono">
                  {p.name.replace(/^Plot\s*/i, "")}
                </text>
              ) : null}
            </g>
          ))
        : null}

      {shown.labels
        ? model.places.map((p) => {
            const size = labelSize(p.name, p.w);
            if (!size) return null;
            if (p.zone) {
              // A zone's name sits in the top-left corner of the part of it in view, clear of the
              // rulers, so it stays in sight however the map is moved.
              const z = Math.min(13, size);
              const x = Math.max(p.x + fs(8), view.x + fs((shown.grid ? RULER_W : 0) + 8));
              const y = Math.max(p.y + fs(z + 6), view.y + fs((shown.grid ? RULER_H : 0) + z + 6));
              if (x > p.x + p.w - fs(60) || y > p.y + p.h - fs(4)) return null;
              return (
                <text key={p.id} x={x} y={y} fontSize={fs(z)} fill="var(--map-ink-soft)" className="font-cond font-semibold uppercase" style={{ letterSpacing: "0.06em" }}>
                  {p.name}
                </text>
              );
            }
            return (
              <text
                key={p.id}
                x={p.cx}
                y={p.cy}
                fontSize={fs(size)}
                textAnchor="middle"
                dominantBaseline="central"
                fill="var(--map-ink)"
                className="font-cond font-semibold uppercase"
                style={{ letterSpacing: "0.04em" }}
              >
                {p.name}
              </text>
            );
          })
        : null}

      {shown.doors
        ? model.doors.map((d) => {
            const exit = d.toKind === "district";
            return (
              <g key={d.id}>
                <circle cx={d.x} cy={d.y} r={fs(exit ? MARK.exit : MARK.door)} fill={exit ? "var(--map-ink)" : AMBER} stroke="var(--map-land)" strokeWidth={fs(2)} />
                {exit ? (
                  <path
                    d={`M${d.x - fs(2.5)} ${d.y - fs(3)}L${d.x + fs(2)} ${d.y}L${d.x - fs(2.5)} ${d.y + fs(3)}`}
                    fill="none"
                    stroke="var(--map-land)"
                    strokeWidth={fs(1.6)}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ) : null}
              </g>
            );
          })
        : null}
    </g>
  );
});
