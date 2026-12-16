/**
 * How the game stacks an agent's look from its parts — the rules its own map
 * code uses, ported here: which parts show over which, which hues are colours
 * of their own, and when the feminine eyes and lips are drawn. Pure, so both
 * the server (looks.ts) and the page (the Agents page's portraits) read the
 * same rules.
 */

export type PartType = "base" | "bodysuit" | "pants" | "shoes" | "arms" | "tshirt" | "coat" | "hair" | "beard" | "hat" | "special";
type Part = { id: number; hue: number };
/** Shoes, arms and special came with skill 2026-11-25 (the HOSKY items): a look made before has none of them. */
type NewerPart = "shoes" | "arms" | "special";
export type Appearance = Record<Exclude<PartType, NewerPart>, Part> & Partial<Record<NewerPart, Part>> & { characterSheetId?: string };

/** One sheet to draw, over those before it: its name, the one to draw if it is missing, and a CSS filter for its hue. */
export interface LookLayer {
  sheet: string;
  fallback: string | null;
  filter: string | null;
  /**
   * Colours swapped in it, pixel for exact pixel, where it has any: a HOSKY
   * jersey is the blue one's sheet in colours of its own (`JERSEYS`).
   */
  swaps?: { from: string; to: string }[];
  /**
   * Only these rows of its sheet are drawn, where not all of them: the HOSKY
   * tail goes behind a figure seen from the front or the side, and over one
   * seen from behind (`special`).
   */
  rows?: number[];
}
export interface AgentLook {
  /** The same for every agent who looks the same: a picture drawn for one serves all. */
  key: string;
  layers: LookLayer[];
}

/**
 * The order the game draws an agent's parts in, body first — shoes and arms
 * between the pants and the top since 2026-11-25; special after them all.
 * (Its client's layerSheets, read 2026-11-25, and again with its
 * composeSpriteSheet on 2026-12-10: the order and the hiding rules held.)
 */
const ORDER: PartType[] = ["base", "bodysuit", "pants", "shoes", "arms", "tshirt", "coat", "hair", "beard", "hat"];
/**
 * The highest of each part the game has a sheet of its own for, at
 * /characters/<part>_<id>.png (layerSheets, 2026-12-10). Past it, a part is
 * an item of the city's shop with a sheet elsewhere, which this does not read:
 * nothing is drawn for it, as the game draws nothing until its shop says.
 */
const BUILT_IN: Partial<Record<PartType, number>> = { hat: 8, tshirt: 10, pants: 10, coat: 10, bodysuit: 8, arms: 1, shoes: 1, special: 1 };
/**
 * The HOSKY jerseys: tops 11 to 16 are the blue one, tshirt_10, with its two
 * blues swapped, pixel for pixel, for colours of their own. The game has no
 * sheet of their own for them (layerSheets and composeSpriteSheet, 2026-12-10).
 */
const JERSEY_SHEET = "tshirt_10";
const JERSEY_BLUES = ["#183965", "#1D5CA2"] as const;
const JERSEYS: Record<number, readonly [string, string]> = {
  11: ["#643825", "#885742"], // brown
  12: ["#ADAA9D", "#E6E6E6"], // white
  13: ["#53AB10", "#84D33D"], // lime green
  14: ["#C03376", "#FF5DA9"], // bright pink
  15: ["#df8c00", "#f7c409"], // gold
  16: ["#737D89", "#8F9BB1"], // silver
};
/** The HOSKY tail's rows: drawn before everything for front and side, after everything for the back. */
const SPECIAL_UNDER = [0, 1, 3, 4];
const SPECIAL_OVER = [2, 5];
/** The parts the game counts feminine: a look with any of them has the pink eyes and lips. */
const FEMININE: Partial<Record<PartType, number[]>> = {
  bodysuit: [3, 4, 6],
  pants: [2, 6],
  tshirt: [7, 8, 9],
  coat: [7, 8, 9, 10],
  hair: [8, 9, 11, 12, 14, 15, 16, 17, 18, 19, 26, 32, 33, 34, 35, 36, 37, 38, 39, 41, 42, 43, 44],
  hat: [3, 4, 5, 6, 7],
};
/** Some hues of hair and beard are not a turn of the colour wheel but colours of their own. */
const HUES: Record<number, string> = {
  0: "hue-rotate(330deg) saturate(0.4) brightness(0.4)",
  18: "hue-rotate(4deg) saturate(1) brightness(0.8)",
  28: "hue-rotate(2deg) saturate(1.1) brightness(1.5)",
  40: "hue-rotate(4deg) saturate(0.5) brightness(2.2)",
  200: "saturate(0) brightness(2.9)",
};
/** The bodysuit worn alone — Midnight Rex — and the one that covers hair, hat and special. */
const ALONE = 8;
const HOODED = 2;
/** Clothes a bodysuit covers. */
const UNDER_A_SUIT: PartType[] = ["pants", "shoes", "arms", "tshirt", "coat"];
/** The pants that hide shoes, and the hat — the HOSKY dog head — that hides a beard. */
const LONG_PANTS = 9;
const DOG_HEAD = 8;

/** An agent's sheets in the order the game draws them, by its rules; null for one drawn from a sheet of its own. */
export function lookOf(a: Appearance): AgentLook | null {
  if (a.characterSheetId) return null;
  const part = (k: PartType): Part => ({ id: Number(a[k]?.id) || 0, hue: Number(a[k]?.hue) || 0 });
  const base = Math.max(1, part("base").id);
  const suit = part("bodysuit").id;
  const hat = part("hat").id > 0;
  const shown: { type: PartType; id: number; hue: number }[] = [];
  if (suit === ALONE) shown.push({ type: "bodysuit", id: ALONE, hue: 0 });
  else {
    for (const type of ORDER) {
      const p = part(type);
      if (type === "base") {
        shown.push({ type, id: base, hue: 0 });
        continue;
      }
      if (p.id <= 0) continue;
      if (suit > 0 && UNDER_A_SUIT.includes(type)) continue;
      if (type === "shoes" && part("pants").id === LONG_PANTS) continue;
      if (suit === HOODED && (type === "hair" || type === "hat")) continue;
      if (hat && type === "hair") continue;
      if (type === "beard" && part("hat").id === DOG_HEAD) continue;
      shown.push({ type, id: p.id, hue: type === "hair" || type === "beard" ? p.hue : 0 });
    }
    // Special goes over everything, but not under the hood.
    const special = part("special");
    if (special.id > 0 && suit !== HOODED) shown.push({ type: "special", id: special.id, hue: 0 });
  }
  const feminine = shown.some((s) => s.type !== "base" && FEMININE[s.type]?.includes(s.id));
  const layers: LookLayer[] = [];
  for (const s of shown) {
    const jersey = s.type === "tshirt" ? JERSEYS[s.id] : undefined;
    // Past the sheets the game has of its own, the part 1 in its place would be the wrong thing: none, as the game.
    const past = !jersey && s.id > (BUILT_IN[s.type] ?? Infinity);
    const layer: LookLayer = {
      sheet: jersey ? JERSEY_SHEET : `${s.type}_${s.id}`,
      fallback: s.id === 1 || past ? null : `${s.type}_1`,
      filter: s.type === "hair" || s.type === "beard" ? (HUES[s.hue] ?? `hue-rotate(${s.hue}deg)`) : null,
      ...(jersey ? { swaps: [0, 1].map((i) => ({ from: JERSEY_BLUES[i], to: jersey[i] })) } : {}),
    };
    if (s.type === "special") {
      layers.unshift({ ...layer, rows: SPECIAL_UNDER });
      layers.push({ ...layer, rows: SPECIAL_OVER });
      continue;
    }
    layers.push(layer);
    if (s.type === "base") {
      layers.push({ sheet: `${feminine ? "eyes_pink" : "male_eyes"}_${base}`, fallback: feminine ? `male_eyes_${base}` : null, filter: null });
      if (feminine) layers.push({ sheet: `lips_${base}`, fallback: base === 1 ? null : "lips_1", filter: null });
    }
  }
  // A jersey's colours and the tail's rows are part of how it looks: two jerseys on one sheet are two looks.
  const keyOf = (l: LookLayer) =>
    `${l.sheet}${l.filter ? `~${l.filter}` : ""}${l.swaps ? `^${l.swaps.map((w) => w.to).join(",")}` : ""}${l.rows ? `@${l.rows.join("")}` : ""}`;
  return { key: layers.map(keyOf).join("|"), layers };
}
