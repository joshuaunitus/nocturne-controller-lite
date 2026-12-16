import "server-only";

import { ART_ORIGIN } from "./item-icons";
import { shared } from "./shared";

/**
 * The workstations' pictures, from the game itself.
 *
 * midnight.city draws all nine benches from one sheet — 192 × 192, a 64-pixel
 * frame each — under a file name that carries a build hash and so changes
 * when the game's art does. Its own table of which bench wears which frame
 * sits in a small module of the game's site; the name of that module is in
 * the game's main script. So both are read from there now and then, and the
 * browser loads the sheet straight from the game — nothing of the game's art
 * is carried in this repository. Should the game's code ever change shape,
 * the table as it stood in October 2026 stands in.
 */

export interface StationArt {
  url: string;
  /** The frame, in sheet pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
  sheetW: number;
  sheetH: number;
}

interface Sheet {
  url: string;
  /** By workstation id, as the game names them: central_forge, hacker_terminal… */
  frames: Map<string, { x: number; y: number; w: number; h: number }>;
  sheetW: number;
  sheetH: number;
}

/** The game's table as it was read on 2026-10-18, for when it cannot be read. */
const FALLBACK: Sheet = {
  url: `${ART_ORIGIN}/assets/workstations-v2-pVmukC4H.png`,
  frames: new Map(
    (
      [
        ["central_farm_plot", 0, 0],
        ["central_kitchen", 64, 0],
        ["central_forge", 128, 0],
        ["central_recycler", 0, 64],
        ["central_workbench", 64, 64],
        ["hacker_terminal", 128, 64],
        ["charging_laboratory", 0, 128],
        ["charging_generator", 64, 128],
        ["central_construction_yard", 128, 128],
      ] as const
    ).map(([id, x, y]) => [id, { x, y, w: 64, h: 64 }]),
  ),
  sheetW: 192,
  sheetH: 192,
};

const FRESH_MS = 12 * 60 * 60_000;
const RETRY_MS = 60 * 60_000;
const state = shared("workstation-art", () => ({ sheet: null as Sheet | null, atMs: 0, reading: null as Promise<Sheet> | null }));

async function text(url: string): Promise<string> {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.text();
}

/** Read the sheet's name and table from the game's own site. */
async function read(): Promise<Sheet> {
  const page = await text(`${ART_ORIGIN}/`);
  const main = /\/assets\/index-[\w-]+\.js/.exec(page)?.[0];
  if (!main) throw new Error("no main script");
  const chunk = /assets\/workstationPlacements-[\w-]+\.js/.exec(await text(`${ART_ORIGIN}${main}`))?.[0];
  if (!chunk) throw new Error("no workstation module");
  const code = await text(`${ART_ORIGIN}/${chunk}`);
  const url = /\/assets\/workstations-v2-[\w-]+\.png/.exec(code)?.[0];
  if (!url) throw new Error("no sheet");
  const frames = new Map<string, { x: number; y: number; w: number; h: number }>();
  for (const m of code.matchAll(/frame:\{h:(\d+),w:(\d+),x:(\d+),y:(\d+)\},id:`([\w-]+)`/g)) {
    frames.set(m[5], { h: Number(m[1]), w: Number(m[2]), x: Number(m[3]), y: Number(m[4]) });
  }
  if (!frames.size) throw new Error("no frames");
  const sheetW = Math.max(...[...frames.values()].map((f) => f.x + f.w));
  const sheetH = Math.max(...[...frames.values()].map((f) => f.y + f.h));
  return { url: `${ART_ORIGIN}${url}`, frames, sheetW, sheetH };
}

async function sheet(): Promise<Sheet> {
  const age = Date.now() - state.atMs;
  if (state.sheet && age < (state.sheet === FALLBACK ? RETRY_MS : FRESH_MS)) return state.sheet;
  state.reading ??= read()
    .catch(() => FALLBACK)
    .then((s) => {
      state.sheet = s;
      state.atMs = Date.now();
      state.reading = null;
      return s;
    });
  return state.reading;
}

/** Each workstation type's picture: the frame of the game's bench of that type. */
export async function stationArtByType(workstations: readonly { id: string; workstationType: string }[]): Promise<Map<string, StationArt>> {
  const s = await sheet();
  const out = new Map<string, StationArt>();
  for (const w of workstations) {
    if (out.has(w.workstationType)) continue;
    const f = s.frames.get(w.id) ?? FALLBACK.frames.get(w.id);
    if (f) out.set(w.workstationType, { url: s.url, ...f, sheetW: s.sheetW, sheetH: s.sheetH });
  }
  return out;
}
