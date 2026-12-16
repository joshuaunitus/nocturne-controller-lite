"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AgentLook, LookLayer } from "@/lib/mcity/look-rules";

/**
 * An agent in a frame, for its card on the Agents page, drawn flat as the
 * game draws it: its parts stacked in the order and by the hiding rules the
 * game's own code uses (lib/mcity/look-rules.ts), each part the frame of it
 * that stands facing us, over the city's night sky lit from behind in the
 * agent's colour. Its letter stands in until every part has come, and for
 * good where the look cannot be drawn from parts: an agent the game draws
 * from a sheet of its own has no parts to stack, and a part that will not
 * load would leave a figure the game never shows.
 *
 * Every part is one of the game's sheets of 32×37 frames, four across — the
 * steps of a walk — and six down: walking towards us, to the side and away,
 * then standing the same three ways. The sheets come through our own server
 * (/api/look-sheet), never straight from the city. Each layer shows its
 * frame as a background scaled up by a whole number with no smoothing, so
 * every one of the game's pixels stays a sharp square, and hair and beard
 * take their hue as the CSS filter the rules give them.
 *
 * As the game's composeSpriteSheet has it (read 2026-12-10): a HOSKY jersey
 * is the blue jersey's sheet with its two blues swapped, pixel for exact
 * pixel, for its own colours, so it is recoloured here first; a layer drawn
 * in some rows only (the HOSKY tail, behind a figure facing us) is left out
 * where the standing front is not among them; and a sheet of walking rows
 * alone stands as it walks.
 */

/** A frame's size on its sheet, and the frame drawn: standing, facing us — the fourth row down, the first across. */
const FRAME_W = 32;
const FRAME_H = 37;
const STANDING_FRONT = { row: 3, col: 0 };

const sheetUrl = (name: string) => `/api/look-sheet?name=${encodeURIComponent(name)}`;

/** A sheet that came, with its size, so it can be scaled whole, and its picture, for a jersey to be recoloured from. */
interface Sheet {
  url: string;
  w: number;
  h: number;
  img?: HTMLImageElement;
}
/** A layer ready to draw: its sheet, the hue filter its part takes, if any, and the row its standing frame is read from. */
type Ready = Sheet & { filter: string | null; row: number };

/** Each sheet asked for once a visit; one that failed is asked again the next time it is wanted. */
const asked = new Map<string, Promise<Sheet | null>>();

function loadSheet(name: string): Promise<Sheet | null> {
  let p = asked.get(name);
  if (!p) {
    p = new Promise<Sheet | null>((done) => {
      const img = new Image();
      img.onload = () => {
        const { naturalWidth: w, naturalHeight: h } = img;
        // Whole frames, and at least the walking rows (a sheet of those alone
        // stands as it walks): anything else is not laid out the way this
        // reads it, and is not used.
        const laidOut = w % FRAME_W === 0 && h % FRAME_H === 0 && w >= FRAME_W * (STANDING_FRONT.col + 1) && h >= FRAME_H;
        done(laidOut ? { url: img.src, w, h, img } : null);
      };
      img.onerror = () => done(null);
      img.src = sheetUrl(name);
    });
    asked.set(name, p);
    void p.then((sheet) => {
      if (!sheet) asked.delete(name);
    });
  }
  return p;
}

/** `#rrggbb` as its three numbers. */
const rgb = (hex: string): [number, number, number] | null => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** Each recoloured sheet made once a visit, by its sheet and colours. */
const recolours = new Map<string, Promise<Sheet | null>>();

/** A sheet with colours swapped, pixel for exact pixel, the first that matches: a HOSKY jersey from the blue one. */
function recoloured(sheet: Sheet, swaps: { from: string; to: string }[]): Promise<Sheet | null> {
  const key = `${sheet.url}^${swaps.map((w) => `${w.from}>${w.to}`).join(",")}`;
  let p = recolours.get(key);
  if (!p) {
    p = (async () => {
      if (!sheet.img) return null;
      const canvas = document.createElement("canvas");
      canvas.width = sheet.w;
      canvas.height = sheet.h;
      const g = canvas.getContext("2d", { willReadFrequently: true });
      if (!g) return null;
      g.drawImage(sheet.img, 0, 0);
      const pairs = swaps.flatMap((w) => {
        const from = rgb(w.from);
        const to = rgb(w.to);
        return from && to ? [{ from, to }] : [];
      });
      const data = g.getImageData(0, 0, sheet.w, sheet.h);
      const d = data.data;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] === 0) continue;
        const hit = pairs.find(({ from }) => d[i] === from[0] && d[i + 1] === from[1] && d[i + 2] === from[2]);
        if (hit) [d[i], d[i + 1], d[i + 2]] = hit.to;
      }
      g.putImageData(data, 0, 0);
      return { url: canvas.toDataURL("image/png"), w: sheet.w, h: sheet.h };
    })();
    recolours.set(key, p);
  }
  return p;
}

/**
 * The sheet each layer is drawn from — its own, or the one the game draws in
 * its place when it has none, recoloured where the rules say — or null when
 * any layer drawn facing us has neither.
 */
async function readyLayers(layers: LookLayer[]): Promise<Ready[] | null> {
  const facing = layers.filter((l) => !l.rows || l.rows.includes(STANDING_FRONT.row));
  const got = await Promise.all(
    facing.map(async (l): Promise<Ready | null> => {
      let sheet = (await loadSheet(l.sheet)) ?? (l.fallback ? await loadSheet(l.fallback) : null);
      if (sheet && l.swaps?.length) sheet = await recoloured(sheet, l.swaps);
      if (!sheet) return null;
      const { url, w, h } = sheet;
      // Standing rows where the sheet has them, else its walking front.
      return { url, w, h, filter: l.filter, row: h >= FRAME_H * (STANDING_FRONT.row + 1) ? STANDING_FRONT.row : 0 };
    }),
  );
  if (!got.length || !got.every((r): r is Ready => r !== null)) return null;
  return got;
}

/** The city's night sky, lit from behind the figure in its colour. */
const sky = (tone: string) =>
  `radial-gradient(ellipse 75% 55% at 50% 60%, color-mix(in srgb, ${tone} 32%, transparent), transparent 72%), linear-gradient(180deg, #0a0d1f 0%, #171836 55%, #2a1f3c 100%)`;

export function AgentPortrait({
  name,
  tone,
  look,
  footroom = 0,
}: {
  name: string;
  /** Its colour: the glow behind it, and its letter. */
  tone: string;
  /** How it looks in the game (from /api/looks): null while unread, and for one drawn from a sheet of its own. */
  look: AgentLook | null;
  /** Height kept clear along the bottom — the card's health strip — so its feet stand just above it. */
  footroom?: number;
}) {
  // A span, drawn as a block: it sits inside the card's link and its face's span.
  const box = useRef<HTMLSpanElement>(null);
  const [room, setRoom] = useState<{ w: number; h: number } | null>(null);
  const [drawn, setDrawn] = useState<{ key: string; layers: Ready[] } | null>(null);

  // The frame's own size, measured before it is painted and again whenever it
  // changes: the figure is scaled to fit it, whatever the card makes it.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () =>
      setRoom((r) => (r && r.w === el.clientWidth && r.h === el.clientHeight ? r : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Every part's sheet before any is shown, so a figure never arrives a part at a time.
  useEffect(() => {
    if (!look) return;
    let gone = false;
    void readyLayers(look.layers).then((layers) => {
      if (!gone) setDrawn(layers ? { key: look.key, layers } : null);
    });
    return () => {
      gone = true;
    };
  }, [look]);

  // The largest whole number of screen pixels to a game pixel that fits the
  // frame, above the room kept at its foot; centred across, feet at the bottom.
  const scale = room ? Math.floor(Math.min(room.w / FRAME_W, (room.h - footroom) / FRAME_H)) : 0;
  const layers = look && drawn?.key === look.key && scale >= 1 ? drawn.layers : null;
  const w = FRAME_W * scale;
  const h = FRAME_H * scale;

  return (
    <span ref={box} className="relative block h-full w-full overflow-hidden" style={{ background: sky(tone) }}>
      {layers && room ? (
        <span aria-hidden="true" className="absolute" style={{ left: Math.floor((room.w - w) / 2), bottom: footroom, width: w, height: h }}>
          {layers.map((l, i) => (
            <span
              key={`${i}:${l.url}`}
              className="absolute inset-0"
              style={{
                backgroundImage: `url("${l.url}")`,
                backgroundRepeat: "no-repeat",
                backgroundSize: `${l.w * scale}px ${l.h * scale}px`,
                backgroundPosition: `${-STANDING_FRONT.col * w}px ${-l.row * h}px`,
                imageRendering: "pixelated",
                filter: l.filter ?? undefined,
              }}
            />
          ))}
        </span>
      ) : (
        <span
          aria-hidden="true"
          className="absolute inset-0 flex items-center justify-center font-cond text-[40px] font-bold"
          style={{ color: tone }}
        >
          {(Array.from(name)[0] ?? "?").toUpperCase()}
        </span>
      )}
      {/* Glass over it. */}
      <span aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[linear-gradient(165deg,rgba(255,255,255,0.1),transparent_38%)]" />
    </span>
  );
}
