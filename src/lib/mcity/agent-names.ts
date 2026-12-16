import "server-only";

import { readFile } from "node:fs/promises";

import { getContext } from "./client";
import { shared } from "./shared";
import { writeAtomic } from "./write-atomic";
import { dataPath } from "./data-dir";

/**
 * Agent display names, resolved once and remembered.
 *
 * Names live behind `context`, which 404s while an agent is dormant — and a
 * dormant agent is still a perfectly valid conversation partner. So a failed
 * lookup must never regress a name we already know back into a raw ID, and it
 * must retry soon rather than sitting on the failure.
 *
 * Any part of the app that reads an agent's context can donate what it learned
 * here, so viewing an agent's dashboard also teaches the messenger its name.
 *
 * Learned names are also kept on disk. A dormant agent has no context to read,
 * and the home screen listing six raw IDs because everyone happened to be
 * asleep is a poor way to find an agent you know by name.
 */

export interface AgentName {
  name: string;
  profession: string | null;
}

/** Names effectively never change, so a known one can be held a long time. */
const KNOWN_TTL_MS = 30 * 60 * 1000;
/** A dormant agent may be back in moments; do not wait out the full TTL. */
const RETRY_MS = 20 * 1000;

interface Entry {
  value: AgentName;
  refreshAfter: number;
  /** False when `value.name` is only a stand-in for the ID. */
  known: boolean;
}

// Shared across module instances: a page render and an API route are separate
// module graphs, so a plain Map here meant the page always started cold.
const cache = shared("agent-names", () => new Map<string, Entry>());

const FILE = dataPath("agent-names.json");
type NameFile = Record<string, AgentName>;
const disk = shared("agent-names-file", () => ({ cache: null as NameFile | null }));

async function readDisk(): Promise<NameFile> {
  if (disk.cache) return disk.cache;
  try {
    disk.cache = JSON.parse(await readFile(FILE, "utf8")) as NameFile;
  } catch {
    disk.cache = {};
  }
  return disk.cache;
}

/** Fire and forget: a name is worth keeping, never worth waiting for. */
function saveDisk(agentId: string, value: AgentName): void {
  void (async () => {
    try {
      const had = (await readDisk())[agentId];
      // Every snapshot hands its agent's name in again: the same name is
      // nothing to write. It was a rewrite of the whole file every few seconds.
      if (had && had.name === value.name && had.profession === value.profession) return;
      const all = { ...(await readDisk()), [agentId]: value };
      disk.cache = all;
      await writeAtomic(FILE, JSON.stringify(all, null, 2));
    } catch {
      // A name that cannot be written is not worth an error path.
    }
  })();
}

export function rememberAgentName(
  agentId: string,
  name: string,
  profession: string | null,
): void {
  const value = { name, profession };
  cache.set(agentId, { value, refreshAfter: Date.now() + KNOWN_TTL_MS, known: true });
  saveDisk(agentId, value);
}

export async function resolveAgentName(agentId: string): Promise<AgentName> {
  const hit = cache.get(agentId);
  if (hit && Date.now() < hit.refreshAfter) return hit.value;

  try {
    const ctx = await getContext(agentId);
    const value: AgentName = {
      name: ctx.agent.name,
      profession: ctx.agent.profession ?? null,
    };
    cache.set(agentId, { value, refreshAfter: Date.now() + KNOWN_TTL_MS, known: true });
    saveDisk(agentId, value);
    return value;
  } catch {
    // Dormant, or gone. Hold on to whatever we already knew — from memory
    // first, then from the last time anything in the app saw this agent.
    const remembered = hit?.known ? hit.value : (await readDisk())[agentId];
    const value = remembered ?? { name: agentId, profession: null };
    cache.set(agentId, { value, refreshAfter: Date.now() + RETRY_MS, known: Boolean(remembered) });
    return value;
  }
}
