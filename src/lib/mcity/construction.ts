import "server-only";

import { getProgression, getStaticWorld } from "./client";
import { controllableAgentIds } from "./control";

/**
 * The Construction Yard's plots, as far as the watchdog needs them: which
 * buildings our agents lease there, and when each lease runs out.
 *
 * Fifty plots an agent can lease for a building of its own. A lease is
 * 1,000,000 crystal for the first day, then a renewal every 24 hours of real
 * time — 100,000, and 10,000 more for each one before — so a lease that runs
 * out unnoticed frees the plot for anyone. Installing and renewing happen in
 * the yard itself; this only reads.
 *
 * The plots come from an agent's progression read — only with blocked rows,
 * since an agent outside the yard can do nothing with any of them — merged
 * with the static definitions, which carry each plot's name and base upkeep.
 */

export interface Plot {
  siteId: string;
  name: string;
  ownerAgentId: string | null;
  paidThroughAtMs: number | null;
  /** What the next renewal costs, in crystal. */
  nextUpkeepCost: number;
}

/** The plots our agents lease, for the watchdog: when each lease runs out. */
export async function teamPlots(): Promise<Plot[]> {
  const mine = await controllableAgentIds().catch(() => [] as string[]);
  const [first] = mine;
  if (!first) return [];
  const [{ content }, progression] = await Promise.all([getStaticWorld(), getProgression(first, { includeBlocked: true })]);
  const defs = new Map(content.constructionSites.map((d) => [d.id, d]));
  const rows = (progression.capabilities.constructionSites ?? []) as Record<string, unknown>[];
  const num = (v: unknown) => (typeof v === "number" ? v : null);
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  return rows
    .map((r): Plot => {
      const siteId = String(r.siteId);
      const def = defs.get(siteId);
      return {
        siteId,
        name: def?.name ?? siteId,
        ownerAgentId: str(r.ownerAgentId),
        paidThroughAtMs: num(r.paidThroughAtMs),
        nextUpkeepCost: num(r.nextUpkeepCost) ?? def?.upkeepBaseCost ?? 0,
      };
    })
    .filter((p) => p.ownerAgentId !== null && mine.includes(p.ownerAgentId))
    .sort((a, b) => a.siteId.localeCompare(b.siteId));
}
