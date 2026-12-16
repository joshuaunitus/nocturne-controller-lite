import type { RosterStatus } from "@/lib/mcity/roster";

/** One of our agents, with whatever the live feed has said about it so far. */
export type StatusAgent = { id: string; name: string } & Partial<RosterStatus>;

/** "craft:saw planks" reads "Craft: saw planks". */
const cap = (s: string) =>
  s
    .replace(/[_-]/g, " ")
    .replace(/:(?=\S)/, ": ")
    .replace(/^\w/, (c) => c.toUpperCase());

/**
 * What an agent is up to, as a glyph: on the map or not, and busy with what.
 * Shared by the agent tabs and the Agents page, so a mark means the same in
 * both. Colour is the district badge's (see lib/lines.ts); a glyph is ink,
 * softer where there is less to see, with the accent for one on the move. Any
 * other business the feed names reads as at work, in the feed's own words.
 */
export function dotFor(a: StatusAgent): { glyph: string; className: string; label: string } {
  if (a.live === undefined) return { glyph: "·", className: "text-ink-soft/60", label: "" };
  if (!a.live) return { glyph: "◌", className: "text-ink-soft", label: "not on the map" };
  const act = (a.activity ?? "").toLowerCase();
  if (!act) return { glyph: "○", className: "text-ink-soft", label: "idle" };
  const label = cap(act);
  if (/move|travel|walk|enter|exit/.test(act)) return { glyph: "→", className: "text-forest-deep", label };
  if (/sleep|rest|linger/.test(act)) return { glyph: "☾", className: "text-ink-soft", label };
  return { glyph: "●", className: "text-ink", label };
}

/** What each glyph means, for the line under a list of agents. */
export const GLYPH_KEY = "● at work · → on the move · ☾ resting · ○ idle · ◌ off the map";

/** Health as a share of the most, or null when the feed has not said. */
export function healthPct(a: StatusAgent): number | null {
  return a.health != null && a.maxHealth ? Math.round((a.health / a.maxHealth) * 100) : null;
}
