import "server-only";

import { shared } from "./shared";
import { settleWrites } from "./write-atomic";

/**
 * A signal stops the server the way a stop on purpose does: writes already
 * under way are let finish (two seconds at most), then process.exit runs the
 * exit handlers — persist.ts's save of the history not yet written.
 *
 * Next's own SIGTERM and SIGINT handlers first wait for every open connection
 * to close, and the pages' live streams never do, while SIGHUP it leaves to
 * end the process outright. So `docker stop`, a Linux logout or a closed
 * terminal could end the server before anything was saved. The same signal
 * again while the first waits stops it at once, still through process.exit —
 * but not a different one: a logout sends SIGTERM and SIGHUP together, and
 * that is one request, not two. Nor the same one within a second: one Ctrl+C
 * reaches every process in the terminal's group, and npm passes on a copy of
 * its own, so it arrives twice, milliseconds apart (Next ignores that
 * duplicate too). (The desktop app keeps Next's handlers out altogether; see
 * desktop/server-entry.cjs.)
 *
 * Its own module, loaded by instrumentation.ts only in the Node runtime: Next
 * also compiles instrumentation for its Edge runtime, which has no
 * process.exit.
 */
export function exitOnSignals(): void {
  const signals = shared("exit-on-signal", () => ({ hooked: false, first: null as NodeJS.Signals | null, at: 0 }));
  if (signals.hooked) return;
  signals.hooked = true;
  const stop = (signal: NodeJS.Signals) => {
    if (signals.first) {
      if (signal === signals.first && Date.now() - signals.at >= 1_000) process.exit(0);
      return;
    }
    signals.first = signal;
    signals.at = Date.now();
    void settleWrites(2_000).finally(() => process.exit(0));
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => stop(signal));
}
