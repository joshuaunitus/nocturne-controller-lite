/**
 * The city drawn as a transit map: each district is a line, with a colour and
 * a letter, and that is the only thing colour means on a badge. Whatever an
 * agent is doing is said in a glyph or a word beside it.
 *
 * Keyed by the game's district names. One the game adds later still gets a
 * badge — its first letter, on a neutral line — until it is given its own.
 */

export interface Line {
  letter: string;
  /** The badge's fill. The letter on it is always the page's darkest ink. */
  color: string;
}

const LINES: Record<string, Line> = {
  Central: { letter: "C", color: "#F2B134" },
  Forest: { letter: "F", color: "#4CB86E" },
  "Miners Cave": { letter: "M", color: "#B48AF5" },
  "Amoeba Wilds": { letter: "A", color: "#3AA8E0" },
  "Construction Yard": { letter: "Y", color: "#9AA5B1" },
  Volcano: { letter: "V", color: "#F06A3A" },
  "Bison Valley": { letter: "B", color: "#A3B86C" },
  North: { letter: "N", color: "#8FA9C4" },
  South: { letter: "S", color: "#D98BA0" },
  East: { letter: "E", color: "#6FC2B0" },
  West: { letter: "W", color: "#C2A36F" },
  // The Bison districts' own woods and caves: greens as the Forest is, violets as the Miners Cave is.
  "Ash Bison Forest": { letter: "A", color: "#8ED1A2" },
  "Cedar Bison Forest": { letter: "C", color: "#39A56B" },
  "Copper Bison Miners Cave": { letter: "C", color: "#CDB3F8" },
  "Iron Bison Miners Cave": { letter: "I", color: "#9A7FE0" },
  // Portside, its own wood and mine, and the Eastern Wilderness (2026-12-04).
  Portside: { letter: "P", color: "#6E9BF2" },
  "Portside Forest": { letter: "P", color: "#6CC98A" },
  "Portside Mine": { letter: "P", color: "#B99CF6" },
  "Eastern Wilderness": { letter: "E", color: "#E08A5B" },
};

/** The order districts are listed in, always the same so a hand learns it: the middle and its four sides, then out to the work, then the Bison districts, then Portside's. One the game adds later goes on the end. */
const ORDER = [
  "Central", "North", "East", "South", "West", "Forest", "Miners Cave", "Amoeba Wilds", "Eastern Wilderness", "Volcano", "Construction Yard",
  "Bison Valley", "Ash Bison Forest", "Cedar Bison Forest", "Copper Bison Miners Cave", "Iron Bison Miners Cave",
  "Portside", "Portside Forest", "Portside Mine",
];
export const lineOrder = (district: string): number => (ORDER.includes(district) ? ORDER.indexOf(district) : ORDER.length);

const OFF_LINE: Line = { letter: "·", color: "#6B7684" };

/** The line for a district, by name; off the map or unknown, a neutral one. */
export function lineOf(district: string | null | undefined): Line {
  if (!district) return OFF_LINE;
  return LINES[district] ?? { letter: district.slice(0, 1).toUpperCase(), color: OFF_LINE.color };
}
