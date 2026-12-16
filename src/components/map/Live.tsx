"use client";

import type { ReactNode } from "react";
import { FACING_TURN, FACINGS, type Facing } from "@/lib/mcity/facing";
import { MARK } from "./Ground";
import { AMBER } from "./shared";

/** How far from its tile's middle a picked marker's turn handles sit, and their size: screen pixels. */
export const HANDLE_PX = 25;
export const HANDLE_R = 8.5;
/** A marker's half-width on screen, and how near a press must come to take it. */
export const SLOT_HALF = 9;
export const SLOT_REACH = 12;

/**
 * Everything on the map that moves or is planned, over the ground: paths and
 * the patrols on them, resource nodes, merchants, enemies, every agent here
 * (ours in their colours and numbered, the rest as a faint crowd), the tiles
 * a plan puts ours on, a rehearsal's stand-ins, and whatever the tool in hand
 * is drawing. Sizes are given on screen and turned into tiles here, so a
 * marker stays the same size whatever the zoom.
 *
 * Presentational: the Map tab works out what to draw (AgentMap.tsx).
 */

export interface DrawnPath {
  key: string;
  name: string;
  color: string;
  /** Its tiles as one SVG path, in tile units. */
  d: string;
  /** Arrowheads along it: where, and the way each points (degrees, 0 = east). */
  arrows: { x: number; y: number; turn: number }[];
  /** Its waypoints, at tile middles. */
  stops: [number, number][];
  /** Picked, to walk or follow: drawn heavier, with its name. */
  bold: boolean;
  /** Not the one in hand: drawn lighter. */
  faint: boolean;
  /** Where its name goes. */
  at: [number, number];
}

export interface DrawnAgent {
  id: string;
  name: string;
  x: number;
  y: number;
  color: string;
  mark?: string;
  /** The agent whose tab this is. */
  self: boolean;
  /** Where it is walking, as an SVG path through the way it will likely take. */
  way?: string;
  dest?: { x: number; y: number };
  /** The way it faces, as the city's map turns it: from the steps seen here. */
  facing?: Facing | null;
}

/** A tile a plan holds one of ours on. */
export interface DrawnSlot {
  key: string;
  x: number;
  y: number;
  color: string;
  mark?: string;
  /** Held there now: drawn solid, not dashed. */
  held?: boolean;
  title: string;
  /** The way it is to face there. */
  facing?: Facing | null;
  /** Picked in the editor: drawn bold, with its name. */
  selected?: boolean;
  name?: string;
  /** Being dragged onto a tile it can't have. */
  bad?: boolean;
  /** Where it was before a drag: drawn faint. */
  ghost?: boolean;
}

export interface LiveLayerData {
  nodes: { id: string; kind: string; x: number; y: number; state: string | null; reservedBy: string | null }[];
  merchants: { name: string; x: number; y: number }[];
  /** Patrolling NPCs, drawn on their paths. */
  movers: { name: string; x: number; y: number; color: string; turn: number }[];
  /** NPCs that are neither: a wanderer, or anything the game adds. */
  npcs: { name: string; x: number; y: number }[];
  enemies: { id: string; x: number; y: number; available: boolean; health: number }[];
  /** Everyone else here, as bare positions: x then y, run together. */
  crowd: number[];
  ours: DrawnAgent[];
  paths: DrawnPath[];
  /** Tiles a plan holds ours on: a layout's, or an agent held where it stands. */
  slots: DrawnSlot[];
  ghosts: { key: string; x: number; y: number; color: string; mark?: string; title: string }[];
  sent: { key: string; x: number; y: number; color: string }[];
  /** A plan's ways to its tiles, drawn without moving anyone. */
  previews: { key: string; d: string; color: string }[];
}

export interface ToolLayerData {
  /** Walk: the way to the tile picked, and the tile. */
  way?: string;
  target?: { x: number; y: number };
  /** Draw: the points so far and the way through them. */
  points?: { x: number; y: number }[];
  legs?: string;
  loopBack?: string;
  /** Join: the tiles of the path that can be joined, highlighted. */
  join?: { d: string; color: string };
  /** The tile picked to join at, or to watch. */
  pin?: { x: number; y: number; color: string };
  /**
   * What is pointed at and what is pinned, outlined: a block round a place,
   * a door or a plot, a ring round a marker. `px` is a ring's radius on screen.
   */
  outlines?: { key: string; shape: "box" | "ring"; x: number; y: number; w: number; h: number; px?: number; rounded?: boolean; pinned: boolean }[];
  /** The very tile clicked to pin something. */
  clicked?: { x: number; y: number };
  /** Round the picked marker in the editor: a handle for each way it can face, the way it faces filled. */
  handles?: { x: number; y: number; color: string; facing: Facing | null; can: Record<Facing, boolean> };
}

/** Resource spots: their colour on the map. The legend names each, so colour never works alone. */
export const RESOURCE: Record<string, { label: string; color: string }> = {
  tree_stand: { label: "Trees", color: "#4CB86E" },
  ore_vein: { label: "Ore", color: "#B48AF5" },
  fishing_spot: { label: "Fishing", color: "#3AA8E0" },
  crop_bed: { label: "Crops", color: "#A3B86C" },
  crypto_terminal: { label: "Terminals", color: "#6FC2B0" },
  salvage_pile: { label: "Salvage", color: "#9AA5B1" },
  energy_tap: { label: "Energy", color: "#E9C46A" },
  agility_obstacle: { label: "Agility", color: "#F06A3A" },
  secure_cache: { label: "Caches", color: "#D98BA0" },
};

/** Dots of radius `r` at tile middles, as one SVG path: two arcs make each circle. */
function crowdPath(xy: number[], r: number): string {
  const n2 = (v: number) => Math.round(v * 1000) / 1000;
  let d = "";
  for (let i = 0; i + 1 < xy.length; i += 2) {
    const cx = xy[i] + 0.5;
    const cy = xy[i + 1] + 0.5;
    d += `M${n2(cx - r)} ${cy}a${n2(r)} ${n2(r)} 0 1 0 ${n2(2 * r)} 0a${n2(r)} ${n2(r)} 0 1 0 ${n2(-2 * r)} 0`;
  }
  return d;
}

export function LiveLayer({
  data,
  tool,
  k,
  shown,
}: {
  data: LiveLayerData;
  tool: ToolLayerData;
  k: number;
  shown: { resources: boolean; merchants: boolean; enemies: boolean; agents: boolean; paths: boolean };
}) {
  const fs = (pxSize: number) => pxSize * k;
  const label = (x: number, y: number, text: string, color = "var(--map-ink)", size = 11.5): ReactNode => (
    <text
      x={x}
      y={y}
      fontSize={fs(size)}
      textAnchor="middle"
      dominantBaseline="central"
      fill={color}
      stroke="var(--map-land)"
      strokeWidth={fs(3.5)}
      paintOrder="stroke"
      className="font-cond font-semibold"
    >
      {text}
    </text>
  );
  const arrowHead = (s: number) => `M${-fs(s * 0.9)} ${-fs(s)}L${fs(s)} 0L${-fs(s * 0.9)} ${fs(s)}Z`;

  return (
    <g pointerEvents="none">
      {/* Paths: the faint first, the one in hand on top. */}
      {shown.paths
        ? [...data.paths]
            .sort((a, b) => Number(a.bold) - Number(b.bold))
            .map((p) => (
              <g key={p.key} opacity={p.faint ? 0.4 : 1}>
                <path d={p.d} fill="none" stroke="var(--map-land)" strokeWidth={fs(p.bold ? 7 : 5)} strokeLinecap="round" strokeLinejoin="round" strokeOpacity={0.7} />
                <path d={p.d} fill="none" stroke={p.color} strokeWidth={fs(p.bold ? 3.5 : 2.5)} strokeLinecap="round" strokeLinejoin="round" strokeOpacity={0.95} />
                {p.arrows.map((a, i) => (
                  <path key={i} d={arrowHead(p.bold ? 4.5 : 3.8)} transform={`translate(${a.x} ${a.y}) rotate(${a.turn})`} fill={p.color} stroke="var(--map-land)" strokeWidth={fs(1)} />
                ))}
                {p.stops.map(([x, y], i) => (
                  <circle key={i} cx={x} cy={y} r={fs(3.5)} fill="var(--map-land)" stroke={p.color} strokeWidth={fs(2)} />
                ))}
                {p.bold ? label(p.at[0], p.at[1] - fs(12), p.name, "var(--map-ink)", 12) : null}
              </g>
            ))
        : null}

      {/* Join: the tiles that can be joined. */}
      {tool.join ? <path d={tool.join.d} fill="none" stroke={tool.join.color} strokeWidth={fs(9)} strokeOpacity={0.28} strokeLinecap="round" strokeLinejoin="round" /> : null}

      {shown.resources
        ? data.nodes.map((n) => {
            const color = RESOURCE[n.kind]?.color ?? "#9AA5B1";
            const out = n.state === "depleted";
            return (
              <g key={n.id}>
                <circle
                  cx={n.x + 0.5}
                  cy={n.y + 0.5}
                  r={Math.max(0.33, fs(MARK.resource))}
                  fill={out ? "var(--map-land)" : color}
                  stroke={out ? color : "var(--map-land)"}
                  strokeWidth={fs(out ? 1.4 : 1)}
                  opacity={out ? 0.7 : 1}
                />
                {n.reservedBy ? <circle cx={n.x + 0.5} cy={n.y + 0.5} r={Math.max(0.55, fs(MARK.resource + 2.5))} fill="none" stroke={color} strokeWidth={fs(1)} strokeDasharray={`${fs(2)} ${fs(1.5)}`} /> : null}
              </g>
            );
          })
        : null}

      {shown.merchants
        ? data.merchants.map((m) => (
            <rect key={m.name} x={m.x + 0.5 - fs(5)} y={m.y + 0.5 - fs(5)} width={fs(10)} height={fs(10)} rx={fs(2.5)} fill="var(--map-land)" stroke={AMBER} strokeWidth={fs(2)} />
          ))
        : null}

      {data.npcs.map((n) => (
        <circle key={n.name} cx={n.x + 0.5} cy={n.y + 0.5} r={fs(4)} fill="var(--color-violet)" stroke="var(--map-land)" strokeWidth={fs(1.5)} />
      ))}

      {shown.enemies
        ? data.enemies.map((e) => {
            const s = fs(MARK.enemy);
            const x = e.x + 0.5;
            const y = e.y + 0.5;
            return (
              <path
                key={e.id}
                d={`M${x} ${y - s}L${x + s} ${y}L${x} ${y + s}L${x - s} ${y}Z`}
                fill={e.available ? "#d03b3b" : "var(--map-land)"}
                stroke={e.available ? "var(--map-land)" : "#d03b3b"}
                strokeWidth={fs(1.25)}
              />
            );
          })
        : null}

      {/* The crowd: everyone else here, small and faint — one path for all of them, so a room of a
          thousand costs one element, not a thousand. */}
      {shown.agents && data.crowd.length ? <path d={crowdPath(data.crowd, Math.max(0.22, fs(MARK.agent)))} fill="var(--map-ink)" fillOpacity={0.42} /> : null}

      {/* Tiles a plan holds ours on: the picked one last, on top; a nub on the side each faces. */}
      {[...data.slots]
        .sort((a, b) => Number(!!a.selected) - Number(!!b.selected))
        .map((s) => {
          const cx = s.x + 0.5;
          const cy = s.y + 0.5;
          const half = fs(s.selected ? SLOT_HALF + 1 : SLOT_HALF);
          const edge = s.bad ? "#d03b3b" : s.color;
          return (
            <g key={s.key} opacity={s.ghost ? 0.4 : 1}>
              {s.selected ? (
                <rect x={cx - half - fs(4)} y={cy - half - fs(4)} width={2 * half + fs(8)} height={2 * half + fs(8)} rx={fs(7)} fill="none" stroke={edge} strokeOpacity={0.35} strokeWidth={fs(4)} />
              ) : null}
              <rect
                x={cx - half}
                y={cy - half}
                width={2 * half}
                height={2 * half}
                rx={fs(4)}
                fill={edge}
                fillOpacity={s.selected ? 0.28 : 0.16}
                stroke={edge}
                strokeWidth={fs(s.selected ? 2.5 : 2)}
                strokeDasharray={s.held || s.selected ? undefined : `${fs(4)} ${fs(2.5)}`}
              />
              {s.facing ? (
                <path
                  d={`M${-fs(5.5)} ${-half + fs(0.5)}L${fs(5.5)} ${-half + fs(0.5)}L0 ${-half - fs(6.5)}Z`}
                  transform={`translate(${cx} ${cy}) rotate(${FACING_TURN[s.facing]})`}
                  fill={edge}
                  stroke="var(--map-land)"
                  strokeWidth={fs(1.2)}
                  strokeLinejoin="round"
                />
              ) : null}
              {s.mark ? (
                <text x={cx} y={cy + half + fs(s.facing === "down" ? 11 : 5)} fontSize={fs(10)} textAnchor="middle" dominantBaseline="hanging" fill={edge} stroke="var(--map-land)" strokeWidth={fs(3)} paintOrder="stroke" className="font-mono font-bold">
                  {s.mark}
                </text>
              ) : null}
              {/* Its name, clear of the turn handles round it. */}
              {s.selected && s.name ? label(cx, cy - fs(HANDLE_PX + HANDLE_R + 10), s.name, "var(--map-ink)", 12) : null}
            </g>
          );
        })}

      {/* A plan's ways to its tiles, before anyone is sent. */}
      {data.previews.map((p) => (
        <path key={p.key} d={p.d} fill="none" stroke={p.color} strokeWidth={fs(2.2)} strokeDasharray={`${fs(6)} ${fs(4)}`} strokeLinecap="round" strokeLinejoin="round" opacity={0.9} />
      ))}

      {/* Our walks under way: the way each will likely take, to the tile it was sent to. */}
      {shown.agents
        ? data.ours
            .filter((a) => a.way)
            .map((a) => (
              <g key={`way:${a.id}`}>
                <path d={a.way} fill="none" stroke={a.color} strokeWidth={fs(a.self ? 2.5 : 2)} strokeDasharray={`${fs(5)} ${fs(4)}`} strokeLinecap="round" strokeLinejoin="round" opacity={0.85} />
                {a.dest ? <circle cx={a.dest.x + 0.5} cy={a.dest.y + 0.5} r={fs(4)} fill="none" stroke={a.color} strokeWidth={fs(2)} /> : null}
              </g>
            ))
        : null}

      {/* Patrols, on their paths, pointing the way they go. */}
      {shown.paths
        ? data.movers.map((m) => (
            <g key={m.name} transform={`translate(${m.x + 0.5} ${m.y + 0.5})`}>
              <circle r={fs(MARK.npc + 1.5)} fill={m.color} stroke="var(--map-land)" strokeWidth={fs(2)} />
              <path d={`M${-fs(2.4)} ${-fs(3.4)}L${fs(3.6)} 0L${-fs(2.4)} ${fs(3.4)}Z`} fill="var(--map-land)" transform={`rotate(${m.turn})`} />
            </g>
          ))
        : null}

      {/* Rehearsal stand-ins: a dashed ring in the agent's colour. */}
      {data.ghosts.map((g) => (
        <g key={g.key}>
          <circle cx={g.x + 0.5} cy={g.y + 0.5} r={fs(MARK.ours + 0.5)} fill="var(--map-land)" fillOpacity={0.8} stroke={g.color} strokeWidth={fs(2.2)} strokeDasharray={`${fs(3.5)} ${fs(2.5)}`} />
          {g.mark ? (
            <text x={g.x + 0.5} y={g.y + 0.5} fontSize={fs(9.5)} textAnchor="middle" dominantBaseline="central" fill={g.color} className="font-mono font-bold">
              {g.mark}
            </text>
          ) : null}
        </g>
      ))}

      {/* The tile each cue last sent its agent to. */}
      {data.sent.map((s) => (
        <path
          key={s.key}
          d={`M${s.x + 0.5 - fs(3.5)} ${s.y + 0.5 - fs(3.5)}L${s.x + 0.5 + fs(3.5)} ${s.y + 0.5 + fs(3.5)}M${s.x + 0.5 + fs(3.5)} ${s.y + 0.5 - fs(3.5)}L${s.x + 0.5 - fs(3.5)} ${s.y + 0.5 + fs(3.5)}`}
          stroke={s.color}
          strokeWidth={fs(2)}
          strokeLinecap="round"
        />
      ))}

      {/* Ours: in their colours, numbered as on every list; this tab's agent ringed and named. */}
      {shown.agents
        ? [...data.ours]
            .sort((a, b) => Number(a.self) - Number(b.self))
            .map((a) => {
              const r = fs(a.self ? MARK.ours + 2 : MARK.ours);
              return (
                <g key={a.id}>
                  {a.self ? <circle cx={a.x + 0.5} cy={a.y + 0.5} r={r + fs(4)} fill="none" stroke={a.color} strokeWidth={fs(2)} strokeOpacity={0.55} /> : null}
                  {/* The way it faces: a point on its edge. */}
                  {a.facing ? (
                    <path
                      d={`M${-fs(3.6)} ${-r + fs(1)}L${fs(3.6)} ${-r + fs(1)}L0 ${-r - fs(4.5)}Z`}
                      transform={`translate(${a.x + 0.5} ${a.y + 0.5}) rotate(${FACING_TURN[a.facing]})`}
                      fill={a.color}
                      stroke="var(--map-land)"
                      strokeWidth={fs(1.2)}
                      strokeLinejoin="round"
                    />
                  ) : null}
                  <circle cx={a.x + 0.5} cy={a.y + 0.5} r={r} fill={a.color} stroke="var(--map-land)" strokeWidth={fs(2)} />
                  {a.mark ? (
                    <text x={a.x + 0.5} y={a.y + 0.5} fontSize={fs(a.self ? 10.5 : 9.5)} textAnchor="middle" dominantBaseline="central" fill="#fff" className="font-mono font-bold">
                      {a.mark}
                    </text>
                  ) : null}
                  {a.self ? label(a.x + 0.5, a.y + 0.5 - r - fs(10), a.name, "var(--map-ink)", 12.5) : null}
                </g>
              );
            })
        : null}

      {/* The tool in hand. */}
      {tool.way ? (
        <g>
          <path d={tool.way} fill="none" stroke="var(--map-land)" strokeWidth={fs(8)} strokeLinecap="round" strokeLinejoin="round" />
          <path d={tool.way} fill="none" stroke={AMBER} strokeWidth={fs(4)} strokeLinecap="round" strokeLinejoin="round" />
        </g>
      ) : null}
      {tool.target ? (
        <g>
          <circle cx={tool.target.x + 0.5} cy={tool.target.y + 0.5} r={fs(9)} fill={AMBER} stroke="var(--map-land)" strokeWidth={fs(2)} />
          <path
            d={`M${tool.target.x + 0.5 - fs(3.5)} ${tool.target.y + 0.5}L${tool.target.x + 0.5 - fs(0.5)} ${tool.target.y + 0.5 + fs(3)}L${tool.target.x + 0.5 + fs(4)} ${tool.target.y + 0.5 - fs(3)}`}
            fill="none"
            stroke="#0F1216"
            strokeWidth={fs(2)}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      ) : null}
      {tool.legs ? (
        <g>
          <path d={tool.legs} fill="none" stroke="var(--map-land)" strokeWidth={fs(7)} strokeLinecap="round" strokeLinejoin="round" />
          <path d={tool.legs} fill="none" stroke={AMBER} strokeWidth={fs(3)} strokeLinecap="round" strokeLinejoin="round" />
        </g>
      ) : null}
      {tool.loopBack ? <path d={tool.loopBack} fill="none" stroke={AMBER} strokeWidth={fs(2.5)} strokeDasharray={`${fs(5)} ${fs(4)}`} strokeLinecap="round" strokeLinejoin="round" /> : null}
      {tool.points?.map((p, i) => (
        <g key={i}>
          <circle cx={p.x + 0.5} cy={p.y + 0.5} r={fs(8)} fill={i === 0 ? AMBER : "var(--map-land)"} stroke={AMBER} strokeWidth={fs(2)} />
          <text x={p.x + 0.5} y={p.y + 0.5} fontSize={fs(9.5)} textAnchor="middle" dominantBaseline="central" fill={i === 0 ? "#0F1216" : "var(--map-ink)"} className="font-mono font-bold">
            {i + 1}
          </text>
        </g>
      ))}
      {tool.pin ? (
        <g>
          <rect x={tool.pin.x - fs(4)} y={tool.pin.y - fs(4)} width={1 + fs(8)} height={1 + fs(8)} rx={fs(4)} fill="none" stroke={tool.pin.color} strokeWidth={fs(2.5)} />
          <path
            d={`M${tool.pin.x + 0.5} ${tool.pin.y - fs(12)}v${fs(6)}M${tool.pin.x + 0.5} ${tool.pin.y + 1 + fs(6)}v${fs(6)}M${tool.pin.x - fs(12)} ${tool.pin.y + 0.5}h${fs(6)}M${tool.pin.x + 1 + fs(6)} ${tool.pin.y + 0.5}h${fs(6)}`}
            stroke={tool.pin.color}
            strokeWidth={fs(2.2)}
            strokeLinecap="round"
          />
        </g>
      ) : null}

      {/* What is pointed at, lightly; what is pinned, boldly; and the square clicked. */}
      {tool.outlines?.map((o) =>
        o.shape === "ring" ? (
          <circle
            key={o.key}
            cx={o.x + 0.5}
            cy={o.y + 0.5}
            r={Math.max(0.6, fs((o.px ?? 4) + 5))}
            fill="none"
            stroke={AMBER}
            strokeWidth={fs(o.pinned ? 2.5 : 1.5)}
          />
        ) : (
          <rect
            key={o.key}
            x={o.rounded ? o.x + 0.15 : o.x}
            y={o.rounded ? o.y + 0.15 : o.y}
            width={o.rounded ? Math.max(0.2, o.w - 0.3) : o.w}
            height={o.rounded ? Math.max(0.2, o.h - 0.3) : o.h}
            rx={o.rounded ? 0.8 : 0}
            fill={AMBER}
            fillOpacity={o.pinned ? 0.14 : 0.07}
            stroke={AMBER}
            strokeWidth={fs(o.pinned ? 2.5 : 1.5)}
          />
        ),
      )}
      {tool.clicked ? (
        <g>
          <rect x={tool.clicked.x} y={tool.clicked.y} width={1} height={1} fill={AMBER} fillOpacity={0.35} stroke={AMBER} strokeWidth={fs(2)} />
          <circle cx={tool.clicked.x + 0.5} cy={tool.clicked.y + 0.5} r={Math.max(0.9, fs(11))} fill="none" stroke={AMBER} strokeWidth={fs(2)} />
        </g>
      ) : null}

      {/* Turn handles round the picked marker: the way it faces filled, a way it can't face faint. */}
      {tool.handles
        ? FACINGS.map((f) => {
            const h = tool.handles!;
            const on = h.facing === f;
            const can = h.can[f];
            const d = fs(HANDLE_PX);
            return (
              <g key={`handle:${f}`} transform={`translate(${h.x + 0.5} ${h.y + 0.5}) rotate(${FACING_TURN[f]})`} opacity={can || on ? 1 : 0.45}>
                <circle
                  cx={0}
                  cy={-d}
                  r={fs(HANDLE_R)}
                  fill={on ? h.color : "var(--map-land)"}
                  stroke={h.color}
                  strokeWidth={fs(1.6)}
                  strokeDasharray={can || on ? undefined : `${fs(2)} ${fs(2)}`}
                />
                <path
                  d={`M${-fs(3.6)} ${-d + fs(1.8)}L0 ${-d - fs(2.6)}L${fs(3.6)} ${-d + fs(1.8)}`}
                  fill="none"
                  stroke={on ? "#fff" : h.color}
                  strokeWidth={fs(1.8)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </g>
            );
          })
        : null}
    </g>
  );
}
