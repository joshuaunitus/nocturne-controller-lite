"use client";

import { useState } from "react";
import { Pill } from "../primitives";
import { mini, small } from "../controls";
import { useBeat } from "./CueForm";
import { clockTime, tiles, wait, type RunView } from "./shared";

/**
 * A walk under way, or just ended: where it has got to, how well it is
 * keeping time, and — opened — every order it sent and why.
 */

const STATE_WORD: Record<RunView["state"], string> = {
  arriving: "to its mark",
  waiting: "waiting",
  tuning: "timing",
  walking: "walking",
  stopping: "stopping",
  done: "done",
  stopped: "stopped",
  failed: "failed",
};
const STATE_TONE: Record<RunView["state"], "good" | "warn" | "muted" | "danger"> = {
  arriving: "muted",
  waiting: "muted",
  tuning: "warn",
  walking: "good",
  stopping: "warn",
  done: "good",
  stopped: "muted",
  failed: "danger",
};

/** How a walk kept to its plan, as shares of the ticks walked. */
function kept(r: RunView): string | null {
  const total = r.ticks.on + r.ticks.late1 + r.ticks.late2 + r.ticks.early;
  if (!total) return null;
  const pct = (n: number) => `${Math.round((100 * n) / total)}%`;
  const parts = [`on its tick ${pct(r.ticks.on)} of the way`];
  if (r.ticks.late1) parts.push(`a tick late ${pct(r.ticks.late1)}`);
  if (r.ticks.late2) parts.push(`more than one late ${pct(r.ticks.late2)}`);
  if (r.ticks.early) parts.push(`early ${pct(r.ticks.early)}`);
  return parts.join(", ");
}

export function RunStatus({ run, onStop, onClear, busy }: { run: RunView; onStop: () => void; onClear: () => void; busy: boolean }) {
  const [showLog, setShowLog] = useState(false);
  const live = run.endedAtMs === null;
  useBeat(500, live && run.state !== "walking");
  const startsIn = run.startsAtMs === null ? null : run.startsAtMs - Date.now();
  const walked = run.at ? Math.max(0, Math.min(run.at.steps, run.steps ?? Infinity)) : 0;

  let line: string;
  if (run.state === "arriving") {
    line = run.note ?? "On its way to its mark.";
    if (startsIn !== null && startsIn > 0) line += ` It sets off at ${clockTime(run.startsAtMs!)}, in ${wait(startsIn)}.`;
  } else if (run.state === "waiting") {
    line =
      startsIn === null
        ? "On its mark. Waiting for the others to reach theirs."
        : startsIn > 0
          ? `On its mark. First step at ${clockTime(run.startsAtMs!)}, in ${wait(startsIn)} — tick ${run.startTick!.toLocaleString("en-US")}.`
          : "Setting off.";
  } else if (run.state === "tuning") {
    line = `Learning the timing first: a step aside and back, each a lesson (${run.lessons} so far).${startsIn !== null && startsIn > 0 ? ` First step in ${wait(startsIn)}.` : ""}`;
  } else if (run.state === "walking" || run.state === "stopping") {
    const where = run.steps === null ? `${tiles(walked)} walked` : `tile ${walked} of ${run.steps}`;
    // Following a patrol: how far along its lap behind it — or ahead of it — the walk is.
    const gap =
      run.gap === null
        ? ""
        : run.gap === 0
          ? ` · on ${run.pathName}'s tile`
          : run.gap > 0
            ? ` · ${tiles(run.gap)} behind ${run.pathName}`
            : ` · ${tiles(-run.gap)} ahead of ${run.pathName}`;
    const late = run.behind >= 1 ? ` · ${run.behind} tick${run.behind === 1 ? "" : "s"} behind its plan` : run.behind <= -1 ? ` · ${-run.behind} ahead of its plan` : "";
    line = `${run.state === "stopping" ? "Stopping — " : ""}${where}${gap}${late}`;
  } else if (run.state === "done") {
    line = `Walked ${tiles(walked)}.${run.rehearsal ? "" : run.then === "end" ? " Held where it ended." : run.then === "mark" ? " Walking back to its mark." : " Given back to its work."}`;
  } else {
    line = run.note ?? (run.state === "stopped" ? "Stopped." : "It did not finish.");
  }
  const how = kept(run);
  const share = run.steps ? Math.min(1, walked / run.steps) : null;

  return (
    <div className={`rounded border px-2.5 py-2 ${run.rehearsal ? "border-dashed border-rule" : "border-rule/70"} bg-paper`}>
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone={STATE_TONE[run.state]}>{STATE_WORD[run.state]}</Pill>
        <span className={small}>{run.rehearsal ? "Rehearsal · nobody moves" : "For real"}</span>
        <span className="ml-auto flex gap-1.5">
          {live ? (
            <button type="button" onClick={onStop} disabled={busy} className={mini}>
              Stop
            </button>
          ) : (
            <button type="button" onClick={onClear} disabled={busy} className={mini}>
              Clear
            </button>
          )}
        </span>
      </div>
      <p className={`mt-1.5 text-[14px] leading-snug ${run.state === "failed" ? "text-danger" : "text-ink"}`}>{line}</p>
      {share !== null && (run.state === "walking" || run.state === "stopping") ? (
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-panel-2" aria-hidden="true">
          <div className="h-full bg-forest" style={{ width: `${Math.round(share * 100)}%` }} />
        </div>
      ) : null}
      {live && run.note && run.state !== "failed" && run.state !== "arriving" ? <p className="mt-1 text-[13px] text-amber">{run.note}</p> : null}
      {how || run.orders ? (
        <p className="mt-1 text-[13px] leading-snug text-ink-soft">
          {how ? `${how[0].toUpperCase()}${how.slice(1)}. ` : ""}
          {run.orders} order{run.orders === 1 ? "" : "s"}
          {run.lessons ? `, ${run.lessons} of them lessons` : ""}
          {run.exact ? `; ${run.exactHit} of ${run.exact} timed to a tick landed on it` : ""}
          {run.lost ? `; ${run.lost} never showed` : ""}.
        </p>
      ) : null}
      {run.log.length ? (
        <>
          <button type="button" onClick={() => setShowLog(!showLog)} aria-expanded={showLog} className="mt-1 text-[12.5px] text-ink-soft underline decoration-dotted hover:text-ink">
            {showLog ? "Hide what it did" : "What it did"}
          </button>
          {showLog ? (
            <ol className="mt-1 max-h-44 space-y-0.5 overflow-auto font-mono text-[11.5px] leading-snug text-ink-soft">
              {run.log.map((l, i) => (
                <li key={`${l.atMs}:${i}`}>
                  <span className="opacity-70">{clockTime(l.atMs)}</span> {l.text}
                </li>
              ))}
            </ol>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
