import type { CraftJob } from "@/lib/mcity/craft-queue";

/**
 * Where the craft at work stands this moment: the batches settled by the
 * server's last count, and how far past them it has got since, in batches.
 *
 * The server counts the bag every few seconds and the page reads it every
 * few more, so between reads this carries the count on. Where the server
 * kept the game's own end of the batch at work (`order.batchEndsAtMs`, read
 * with the count it goes with), the batches run back to back from there, a
 * recipe's length each. Otherwise it goes at the pace the order has shown
 * since crafting began; each count is taken a little after the batch
 * landed, so that estimate runs slightly slow and the next read moves it
 * forward rather than back. Never past the order in flight.
 */
function pace(job: CraftJob, nowMs: number): { settled: number; into: number } {
  const o = job.order;
  const done = o?.done ?? 0;
  const settled = job.made + done;
  // Before the bench is reached, or from a server not yet stamping its counts.
  if (!o?.seenCrafting || o.walking || !o.craftingSinceMs) return { settled, into: 0 };
  const left = Math.max(0, o.batches - done);
  if (!left) return { settled, into: 0 };
  const recipeMs = job.secondsPerBatch * 1000;
  let into: number;
  if (o.batchEndsAtMs && o.batchEndsDone === done) {
    // The batch after the counted ones began a recipe's length before the end the game gave it.
    into = (nowMs - (o.batchEndsAtMs - recipeMs)) / recipeMs;
  } else {
    const since = o.doneAtMs ?? o.craftingSinceMs;
    const per = done > 0 && o.doneAtMs ? Math.max(recipeMs, (o.doneAtMs - o.craftingSinceMs) / done) : recipeMs;
    into = (nowMs - since) / per;
  }
  return { settled, into: Math.max(0, Math.min(left, into)) };
}

/**
 * How many batches a craft has made by this moment. Whole batches only,
 * since experience comes a batch at a time.
 */
export function liveMade(job: CraftJob, nowMs: number): number {
  const { settled, into } = pace(job, nowMs);
  return settled + Math.floor(into);
}

/**
 * The same, with the batch at work counted in part: what the bar draws, so a
 * batch of a minute and a half fills it as it goes rather than all at the
 * end (a single Alloy Machete sat at 0 / 1 for 83 seconds, 2026-12-12).
 */
export function liveProgress(job: CraftJob, nowMs: number): number {
  const { settled, into } = pace(job, nowMs);
  return settled + into;
}
