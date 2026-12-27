"use client";

import { useEffect, useState } from "react";
import { liveMade, liveProgress } from "@/lib/craft-pace";
import type { CraftJob, CraftQueueView } from "@/lib/mcity/craft-queue";
import { ArrowUpIcon } from "./glyphs";
import { ItemSprite } from "./Inventory";
import { Meter, Panel } from "./primitives";

/**
 * The craft queue, at the top of the Crafting tab: the craft at work, with
 * how far it has got, and everything lined up behind it — each starts on
 * its own when the one before finishes. A stop pauses what waits; a skip
 * goes straight on to the next.
 */

/** The game takes at most this many batches in one order. */
const ORDER_LIMIT = 100;

const duration = (seconds: number) =>
  seconds < 90
    ? `${Math.max(1, Math.round(seconds))}s`
    : seconds < 5400
      ? `${Math.round(seconds / 60)} min`
      : `${(seconds / 3600).toFixed(seconds < 36000 ? 1 : 0)} h`;

/**
 * Batches made so far, counted on each second between the server's reads —
 * see liveMade — and the same with the batch at work counted in part, for
 * the bar and the time left. Zero with no craft at work.
 */
export function useLiveMade(job: CraftJob | null): { made: number; progress: number } {
  const [now, setNow] = useState(() => Date.now());
  const running = job?.status === "running";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  return job ? { made: liveMade(job, now), progress: liveProgress(job, now) } : { made: 0, progress: 0 };
}

const xp = (n: number) => `${Math.round(n).toLocaleString()} xp`;

const small =
  "inline-flex h-7 items-center justify-center rounded border px-2 sign text-[13px] transition-colors disabled:opacity-40";

export function CraftQueuePanel({
  job,
  queue,
  busy,
  disabled,
  onOp,
  onOpen,
}: {
  /** The craft at work, if one is. */
  job: CraftJob | null;
  queue: CraftQueueView | null;
  busy: string | null;
  /** No control, or an event lock. */
  disabled: boolean;
  onOp: (op: string, extra?: Record<string, unknown>) => void;
  /** Open a recipe in the book below. */
  onOpen: (recipeId: string) => void;
}) {
  const items = queue?.items ?? [];
  const { made, progress } = useLiveMade(job);
  if (!job && !items.length) return null;

  const left = job ? Math.max(0, job.target - made) : 0;
  // The order is taken but the agent is not at the bench yet: nothing is being made.
  const walking = job?.order?.walking === true;
  // Counted down through the batch at work too, not a batch at a time.
  const jobSeconds = job ? Math.max(0, job.target - progress) * job.secondsPerBatch : 0;
  const total = jobSeconds + (queue?.secondsLeft ?? 0);
  // Experience still to come: what the craft at work has left, counted down
  // as its batches land, and everything waiting behind it.
  const jobXp = left * (queue?.jobXpPerBatch ?? 0);
  const totalXp = jobXp + (queue?.xpLeft ?? 0);

  return (
    <Panel
      title="Craft queue"
      subtitle={
        items.length
          ? `${items.length} waiting · about ${duration(total)}${totalXp ? ` and ${xp(totalXp)}` : ""} in all`
          : job
            ? "Nothing waiting — with a craft at work, the book's button adds to the queue"
            : undefined
      }
      right={
        items.length ? (
          <button
            type="button"
            onClick={() => onOp("craft-queue-clear")}
            disabled={disabled || busy !== null}
            className={`${small} border-rule/70 text-ink-soft hover:border-danger hover:text-danger`}
          >
            Clear
          </button>
        ) : undefined
      }
    >
      {job ? (
        <div className="flex items-center gap-3">
          <ItemSprite icon={queue?.jobIcon ?? null} name={job.outputName} size={40} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span
                className={`h-2 w-2 shrink-0 translate-y-[-1px] rounded-full ${walking ? "border border-amber" : "animate-pulse bg-forest"}`}
                aria-hidden="true"
              />
              <button type="button" onClick={() => onOpen(job.recipeId)} className="text-[14px] hover:text-forest-deep">
                {job.outputName}
              </button>
              {job.forName ? (
                <span className="text-[13px] text-amber" title={`Made for ${job.forName}, and sent to it once made (its Keep tool's helpers)`}>
                  for {job.forName}
                </span>
              ) : null}
              <span className="font-mono text-[14px] tabular-nums">
                {made.toLocaleString()} <span className="text-ink-soft">/ {job.target.toLocaleString()}</span>
              </span>
              <span className="text-[13.5px] text-ink-soft">
                {walking ? "walking to the bench" : left ? `${duration(jobSeconds)} left` : "finishing"}
                {Math.ceil(left / ORDER_LIMIT) > 1 ? ` · ${Math.ceil(left / ORDER_LIMIT)} orders to go` : ""}
              </span>
            </div>
            {jobXp > 0 ? (
              <p className="mt-1 flex items-center gap-1 text-forest-deep" title={`${(queue?.jobXpPerBatch ?? 0).toLocaleString()} xp a batch`}>
                <ArrowUpIcon size={13} />
                <span className="font-mono text-[15px] tabular-nums">{xp(jobXp)}</span>
                <span className="text-[13.5px] text-ink-soft">to go</span>
              </p>
            ) : null}
            <div className="mt-1.5">
              <Meter value={progress} max={Math.max(1, job.target)} tone="forest" />
            </div>
          </div>
          <div className="flex shrink-0 flex-col gap-1 sm:flex-row">
            {items.length ? (
              <button
                type="button"
                onClick={() => onOp("craft-queue-skip")}
                disabled={disabled || busy !== null}
                title="Leave this one where it stands and start the next"
                className={`${small} border-rule/70 text-ink-soft hover:border-forest hover:text-forest-deep`}
              >
                Skip
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => onOp("craft-queue-stop")}
              disabled={disabled || busy !== null}
              title={items.length ? "Stop, and pause what waits behind it" : "Stop crafting"}
              className={`${small} border-danger/60 text-danger hover:bg-danger/10`}
            >
              {busy === "craft-queue-stop" ? "…" : "Stop"}
            </button>
          </div>
        </div>
      ) : null}

      {queue?.paused && items.length ? (
        <div className={`flex flex-wrap items-center gap-2 rounded border border-amber/50 bg-amber/10 px-3 py-2 text-[14.5px] ${job ? "mt-3" : ""}`}>
          <span className="min-w-0 flex-1">
            <span className="font-medium">Paused.</span> <span className="text-ink-soft">{queue.pausedWhy ?? "Stopped by hand."}</span>
          </span>
          <button
            type="button"
            onClick={() => onOp("craft-queue-resume")}
            disabled={disabled || busy !== null}
            className={`${small} border-forest bg-forest/15 text-forest-deep hover:bg-forest/25`}
          >
            Resume
          </button>
        </div>
      ) : null}

      {items.length ? (
        <ol className={`divide-y divide-rule/40 rounded border border-rule/50 ${job || queue?.paused ? "mt-3" : ""}`}>
          {items.map((item, i) => (
            <li key={item.id} className="flex items-center gap-2.5 px-2.5 py-1.5">
              <span className="w-5 shrink-0 text-right font-mono text-[12px] tabular-nums text-ink-soft">{i + 1}</span>
              <ItemSprite icon={item.icon} name={item.outputName} size={28} />
              <span className="min-w-0 flex-1">
                <button type="button" onClick={() => onOpen(item.recipeId)} className="block max-w-full truncate text-left text-[15px] hover:text-forest-deep">
                  {item.batches.toLocaleString()} × {item.outputName}
                </button>
                <span className="flex flex-wrap items-center gap-x-1.5 text-[13px] text-ink-soft">
                  {item.forName ? (
                    <span className="text-amber" title={`Made for ${item.forName}, and sent to it once made (its Keep tool's helpers)`}>
                      for {item.forName}
                    </span>
                  ) : null}
                  <span>about {duration(item.batches * item.secondsPerBatch)}</span>
                  {item.xpPerBatch ? (
                    <span className="inline-flex items-center gap-0.5 text-forest-deep" title={`${item.xpPerBatch.toLocaleString()} xp a batch`}>
                      <ArrowUpIcon size={11} />
                      <span className="font-mono tabular-nums">{xp(item.batches * item.xpPerBatch)}</span>
                    </span>
                  ) : null}
                  {item.outputPerBatch > 1 ? <span>{(item.batches * item.outputPerBatch).toLocaleString()} made</span> : null}
                </span>
              </span>
              <span className="flex shrink-0 gap-1">
                <button
                  type="button"
                  aria-label={`Move ${item.outputName} up`}
                  onClick={() => onOp("craft-queue-move", { itemId: item.id, by: -1 })}
                  disabled={disabled || busy !== null || i === 0}
                  className={`${small} w-7 border-rule/60 px-0 text-ink-soft hover:border-forest hover:text-forest-deep`}
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`Move ${item.outputName} down`}
                  onClick={() => onOp("craft-queue-move", { itemId: item.id, by: 1 })}
                  disabled={disabled || busy !== null || i === items.length - 1}
                  className={`${small} w-7 border-rule/60 px-0 text-ink-soft hover:border-forest hover:text-forest-deep`}
                >
                  ↓
                </button>
                <button
                  type="button"
                  aria-label={`Remove ${item.outputName} from the queue`}
                  onClick={() => onOp("craft-queue-remove", { itemId: item.id })}
                  disabled={disabled || busy !== null}
                  className={`${small} w-7 border-rule/60 px-0 text-ink-soft hover:border-danger hover:text-danger`}
                >
                  ✕
                </button>
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      {items.length ? (
        <p className="mt-2 text-[13px] text-ink-soft">
          Each starts on its own when the one before it finishes. One the game will not take — out of materials, say — is set aside with a line in the log,
          and the next one goes.
        </p>
      ) : null}
    </Panel>
  );
}
