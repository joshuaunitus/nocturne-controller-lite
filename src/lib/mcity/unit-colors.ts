/**
 * One colour per agent, by its place in the name-sorted roster — the same
 * on its card on the Agents page and on the Map, so an agent is the same
 * colour wherever it is drawn.
 */
export const UNIT_PALETTE = [
  "#e07a5f",
  "#3d9970",
  "#4a90d9",
  "#c9a227",
  "#a05195",
  "#2a9d8f",
  "#d1495b",
  "#8d6a9f",
  "#6a994e",
  "#f28482",
];

export const unitColor = (index: number): string => UNIT_PALETTE[((index % UNIT_PALETTE.length) + UNIT_PALETTE.length) % UNIT_PALETTE.length];
