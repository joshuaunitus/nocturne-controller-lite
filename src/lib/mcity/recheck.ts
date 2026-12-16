import "server-only";

import { resolveAgentName } from "./agent-names";
import { recheckControl } from "./control";

/**
 * The Keys page's "Check again": every key asked about now, and the answer
 * taken up across the app at once, instead of when the map of who controls
 * whom next runs out (two minutes). With it, what changed, so a new agent
 * shows the moment its key covers it.
 */

export interface RecheckResult {
  checkedAtMs: number;
  /** Newly under a key since the map was last built. */
  gained: { id: string; name: string }[];
  /** No longer under any key. */
  lost: { id: string; name: string }[];
}

const named = async (id: string) => ({ id, name: (await resolveAgentName(id).catch(() => ({ name: id }))).name });

export async function recheckKeys(): Promise<RecheckResult> {
  const { before, after } = await recheckControl();
  const now = new Set(after);
  const was = new Set(before ?? after);
  const [gained, lost] = await Promise.all([
    Promise.all(after.filter((id) => !was.has(id)).map(named)),
    Promise.all([...was].filter((id) => !now.has(id)).map(named)),
  ]);
  return { checkedAtMs: Date.now(), gained, lost };
}
