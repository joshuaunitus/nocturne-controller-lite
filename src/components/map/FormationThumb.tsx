"use client";

import { FACING_TURN, type Facing } from "@/lib/mcity/facing";

/**
 * A formation at a glance: each agent's tile as a small square in its
 * colour, a nub on the side it faces, laid out as on the map and scaled to
 * fit. For the list of formations.
 */
export function FormationThumb({
  slots,
  colorOf,
  width = 64,
  height = 44,
}: {
  slots: { agentId: string; x: number; y: number; facing?: Facing | null }[];
  colorOf: (id: string) => string;
  width?: number;
  height?: number;
}) {
  if (!slots.length) {
    return (
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" className="shrink-0 rounded border border-rule/50 bg-panel-2/40">
        <text x={width / 2} y={height / 2} textAnchor="middle" dominantBaseline="central" className="fill-ink-soft font-mono" fontSize={10}>
          empty
        </text>
      </svg>
    );
  }
  const xs = slots.map((s) => s.x);
  const ys = slots.map((s) => s.y);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  const w = Math.max(...xs) - x0 + 1;
  const h = Math.max(...ys) - y0 + 1;
  const pad = 7;
  // Tiles as big as fit, but never so big a pair looks like a crowd.
  const s = Math.min(11, (width - 2 * pad) / w, (height - 2 * pad) / h);
  const ox = (width - w * s) / 2;
  const oy = (height - h * s) / 2;
  const box = Math.max(3, s * 0.72);
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" className="shrink-0 rounded border border-rule/50 bg-panel-2/40">
      {slots.map((t) => {
        const cx = ox + (t.x - x0 + 0.5) * s;
        const cy = oy + (t.y - y0 + 0.5) * s;
        const c = colorOf(t.agentId);
        return (
          <g key={t.agentId}>
            <rect x={cx - box / 2} y={cy - box / 2} width={box} height={box} rx={Math.min(2, box / 4)} fill={c} />
            {t.facing ? (
              <path d={`M${-box * 0.38} ${-box / 2}L${box * 0.38} ${-box / 2}L0 ${-box / 2 - box * 0.5}Z`} transform={`translate(${cx} ${cy}) rotate(${FACING_TURN[t.facing]})`} fill={c} />
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}
