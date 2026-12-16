/**
 * Small text helpers shared by the server and the pages. Each of these was
 * once written out again in every file that wanted it — `titleCase` in a dozen.
 */

/** A game id as words: "iron_ore" → "Iron Ore", "forest-rivers" → "Forest Rivers". */
export const titleCase = (s: string): string => s.replace(/[_-]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
