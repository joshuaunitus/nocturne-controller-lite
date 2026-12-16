import "server-only";

import { readFile } from "node:fs/promises";

import { shared } from "./shared";
import { writeAtomic } from "./write-atomic";
import { dataPath } from "./data-dir";

/**
 * Which tiles each agent keeps on its panel, in order.
 *
 * Stored server-side rather than in the browser so a panel follows the agent
 * rather than the device, and so it shares a home with the credential store the
 * setup screen will need. Keyed by agent ID, which is the shape the eventual
 * per-user tables want too.
 */

const FILE = dataPath("pins.json");

type PinMap = Record<string, string[]>;

// Shared across module instances — see shared.ts for why a plain `let` went stale.
const store = shared("pins", () => ({ cache: null as PinMap | null }));

async function readAll(): Promise<PinMap> {
  if (store.cache) return store.cache;
  try {
    store.cache = JSON.parse(await readFile(FILE, "utf8")) as PinMap;
  } catch {
    // No file yet, or it was hand-edited into something unreadable. An empty
    // panel is the right answer either way — this is preference, not data.
    store.cache = {};
  }
  return store.cache;
}

async function writeAll(next: PinMap): Promise<void> {
  store.cache = next;
  await writeAtomic(FILE, JSON.stringify(next, null, 2));
}

export async function getPins(agentId: string): Promise<string[]> {
  return (await readAll())[agentId] ?? [];
}

export async function setPins(agentId: string, tileIds: string[]): Promise<string[]> {
  const clean = [...new Set(tileIds.filter((id) => typeof id === "string" && id.length > 0))];
  const all = await readAll();
  await writeAll({ ...all, [agentId]: clean });
  return clean;
}
