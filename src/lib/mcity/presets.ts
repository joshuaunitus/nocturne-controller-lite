import "server-only";

import { readFile } from "node:fs/promises";

import { shared } from "./shared";
import { writeAtomic } from "./write-atomic";
import { dataPath } from "./data-dir";

/**
 * Lines an agent keeps ready to say, per agent.
 *
 * A line is tagged with when it fits — at work, in the city, or any time —
 * and the Pad offers only the ones that fit where the agent is,
 * because there is room for two or three and not for the lot. Stored here
 * rather than in the browser so they follow the agent, like pinned buttons.
 */

export type PresetWhen = "any" | "work" | "city";

export interface Preset {
  id: string;
  text: string;
  when: PresetWhen;
}

/** Enough for a few per situation; the Pad shows a handful at most. */
export const MAX_PRESETS = 20;
/** A line said on the Pad, not a speech — the Say box's own limit. */
export const MAX_PRESET_LENGTH = 200;

const WHENS = new Set<PresetWhen>(["any", "work", "city"]);
const FILE = dataPath("presets.json");

type PresetMap = Record<string, Preset[]>;

const store = shared("presets", () => ({ cache: null as PresetMap | null }));

async function readAll(): Promise<PresetMap> {
  if (store.cache) return store.cache;
  try {
    store.cache = JSON.parse(await readFile(FILE, "utf8")) as PresetMap;
  } catch {
    store.cache = {};
  }
  return store.cache;
}

async function writeAll(next: PresetMap): Promise<void> {
  store.cache = next;
  await writeAtomic(FILE, JSON.stringify(next, null, 2));
}

export async function getPresets(agentId: string): Promise<Preset[]> {
  return (await readAll())[agentId] ?? [];
}

/** Replace an agent's lines. Blank lines are dropped, the rest trimmed and capped. */
export async function setPresets(agentId: string, input: unknown): Promise<Preset[]> {
  if (!Array.isArray(input)) throw new Error("presets must be a list");
  const clean: Preset[] = [];
  for (const row of input) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const text = typeof r.text === "string" ? r.text.trim().slice(0, MAX_PRESET_LENGTH) : "";
    if (!text) continue;
    const when = WHENS.has(r.when as PresetWhen) ? (r.when as PresetWhen) : "any";
    const id =
      typeof r.id === "string" && r.id ? r.id.slice(0, 40) : Math.random().toString(36).slice(2, 10);
    clean.push({ id, text, when });
    if (clean.length >= MAX_PRESETS) break;
  }
  await writeAll({ ...(await readAll()), [agentId]: clean });
  return clean;
}
