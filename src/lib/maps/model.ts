import { expandRows, regionPath, type TileClass } from "./geometry";

/**
 * A space, ready to draw as a guide map: smooth terrain paths plus the named
 * places on it, all in tile units — the same model
 * midnightcity.directory draws from, built here from the app's own read of the
 * game's static world.
 *
 * Pure: the server builds it once per space and content version (spacemodel.ts).
 */

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Layout {
  id: string;
  name: string;
  kind: string;
  width: number;
  height: number;
  entry: { x: number; y: number } | null;
  /** The controller's terrain rows: one char a tile, g ground, r road, w water, i interior; upper case blocked. */
  rows: string[];
  areas: { id: string; name: string; kind: string; bounds: Bounds }[];
  doors: { id: string; bounds: Bounds; to: string; toName: string; toKind: string; toDistrict: string | null }[];
  plots: { id: string; name: string; plot: Bounds }[];
  enemies: { id: string; name: string; x: number; y: number }[];
}

export interface Place {
  id: string;
  name: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Where its label goes: the middle of the block. */
  cx: number;
  cy: number;
  /**
   * A place that covers a large share of the map (a whole cave, a ranch) is a
   * zone: tinted under the streets rather than drawn as a block on top of
   * them, so the streets inside it still show.
   */
  zone: boolean;
}

export interface Door {
  id: string;
  /** Its middle, in tile units. */
  x: number;
  y: number;
  /** The tiles it covers. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  to: string;
  toName: string;
  /** "district" for an exit to another district; "interior" for a building. */
  toKind: string;
  toDistrict: string | null;
}

export interface MapModel {
  id: string;
  name: string;
  kind: string;
  width: number;
  height: number;
  /** The district it is in, by name; itself for a district. */
  district: string | null;
  entry: { x: number; y: number } | null;
  terrain: Partial<Record<TileClass, string>>;
  /**
   * What every tile is, one character each, row by row from the top-left
   * (see TILE_CHAR): the exact grid behind the smoothed drawing, for walking
   * and for the readout of the tile under the pointer.
   */
  tiles: string;
  /** Named areas drawn as blocks (buildings, parks, inns), biggest first so small ones sit on top. */
  places: Place[];
  doors: Door[];
  plots: { id: string; name: string; x: number; y: number; w: number; h: number }[];
  /** Where each enemy lives, at its tile's middle. */
  enemies: { id: string; name: string; x: number; y: number }[];
}

const box = (b: Bounds) => ({ x: b.minX, y: b.minY, w: b.maxX - b.minX + 1, h: b.maxY - b.minY + 1 });

/** One character per kind of tile, for MapModel.tiles. */
export const TILE_CHAR: Record<TileClass, string> = { street: "s", open: "o", water: "w", land: "l", floor: "f", wall: "x" };

/** What the map's readout calls each kind of tile. */
export const TILE_LABEL: Record<string, string> = {
  s: "Road, walkable",
  o: "Open ground, walkable",
  f: "Floor, walkable",
  w: "Water",
  l: "Blocked",
  x: "Wall",
};

export function buildModel(layout: Layout, district: string | null): MapModel {
  const { width, height } = layout;
  const terrain: MapModel["terrain"] = {};
  let tileChars = "";
  if (layout.rows.length) {
    const tiles = expandRows(layout.rows, width, height);
    const present = new Set(tiles);
    const is = (c: TileClass) => (x: number, y: number) => tiles[y * width + x] === c;
    for (const c of ["water", "open", "street", "floor"] as TileClass[]) {
      if (present.has(c)) terrain[c] = regionPath(width, height, is(c), c === "street" || c === "floor" ? 1 : 2);
    }
    tileChars = tiles.map((c) => TILE_CHAR[c] ?? "l").join("");
  }
  const places: Place[] = layout.areas
    // The district itself is the whole map, not a block on it.
    .filter((a) => a.kind !== "district" && a.bounds)
    .map((a) => {
      const b = box(a.bounds);
      const zone = (b.w * b.h) / (width * height) >= 0.2;
      return { id: a.id, name: a.name, kind: a.kind, ...b, cx: b.x + b.w / 2, cy: b.y + b.h / 2, zone };
    })
    .sort((p, q) => q.w * q.h - p.w * p.h);
  return {
    id: layout.id,
    name: layout.name,
    kind: layout.kind,
    width,
    height,
    district,
    entry: layout.entry,
    terrain,
    tiles: tileChars,
    places,
    doors: layout.doors.map((d) => ({
      id: d.id,
      x: (d.bounds.minX + d.bounds.maxX + 1) / 2,
      y: (d.bounds.minY + d.bounds.maxY + 1) / 2,
      x0: d.bounds.minX,
      y0: d.bounds.minY,
      x1: d.bounds.maxX,
      y1: d.bounds.maxY,
      to: d.to,
      toName: d.toName,
      toKind: d.toKind,
      toDistrict: d.toDistrict,
    })),
    plots: layout.plots.map((p) => ({ id: p.id, name: p.name, ...box(p.plot) })),
    enemies: layout.enemies.map((e) => ({ id: e.id, name: e.name, x: e.x + 0.5, y: e.y + 0.5 })),
  };
}
