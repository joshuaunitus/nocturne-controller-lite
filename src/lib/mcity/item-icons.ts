/**
 * Item pictures, from the game itself.
 *
 * midnight.city draws every item from a set of sheets at
 * /assets/ui/items/catalog/<sheet>.webp — one sheet family per item category,
 * eight by eight frames, sixty-four items to a sheet. Its own table of which
 * item wears which frame lives in a bundle whose name changes with every
 * release, but the table is not arbitrary: an item's frame is simply its
 * place in its category, in the order the game's content lists items. That
 * was checked against the game's table for all 941 items and matched every
 * one. So the frame is worked out here from the static content already read,
 * and the browser loads the sheet straight from the game — nothing of the
 * game's art is carried in this repository.
 *
 * Safe on both sides: the page imports the type and the URL, the server the
 * lookup.
 */

/** Where the game serves its art. The Map tab loads its sprites from here too. */
export const ART_ORIGIN = "https://midnight.city";

export interface ItemIcon {
  /** e.g. "medicine-0", "processed-material-1". */
  sheet: string;
  col: number;
  row: number;
}

export const itemSheetUrl = (sheet: string) => `${ART_ORIGIN}/assets/ui/items/catalog/${sheet}.webp`;

const PER_SHEET = 64;

/**
 * Every item's frame, from the game's content. Keyed by the content array
 * itself, so it is built once per static-world version.
 */
const built = new WeakMap<object, Map<string, ItemIcon>>();

export function itemIcons(items: readonly { id: string; category: string }[]): Map<string, ItemIcon> {
  const hit = built.get(items);
  if (hit) return hit;
  const seen = new Map<string, number>();
  const out = new Map<string, ItemIcon>();
  for (const item of items) {
    const at = seen.get(item.category) ?? 0;
    seen.set(item.category, at + 1);
    const cell = at % PER_SHEET;
    out.set(item.id, {
      sheet: `${item.category.replace(/_/g, "-")}-${Math.floor(at / PER_SHEET)}`,
      col: cell % 8,
      row: Math.floor(cell / 8),
    });
  }
  built.set(items, out);
  return out;
}
