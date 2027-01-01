/**
 * Runs once as the server starts.
 *
 * Its main job is to put automation back where the last run left it: every
 * agent with a switch on gets its control retaken and its loop restarted
 * without anyone opening a page, and craft queues left running carry on. Next
 * runs register() before serving the first request, so the resumes are
 * started and deliberately not waited on — retrying a lease can take minutes,
 * and the dashboard should be up long before that. The watchdog starts here
 * too.
 *
 * And a signal stops the server the way a stop on purpose does, history
 * saved — see exit-on-signal.ts.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { exitOnSignals } = await import("@/lib/mcity/exit-on-signal");
  exitOnSignals();

  // First, before any page loads React's renderer: under `next dev` its async
  // debug tracking grew the heap without end — see dev-async-debug.ts.
  if (process.env.NODE_ENV === "development") {
    const { quietReactAsyncDebug } = await import("@/lib/dev-async-debug");
    quietReactAsyncDebug();
  }

  // Saved API keys still in plain text are sealed for this Windows account — see seal.ts.
  const { sealWhenPossible } = await import("@/lib/mcity/credentials");
  sealWhenPossible();

  const { resumeAllOnBoot } = await import("@/lib/mcity/automation");
  resumeAllOnBoot().catch((err: unknown) => {
    // The only console lines in the app. Per-agent trouble goes to each agent's
    // log; this is for the sweep itself failing, when there is no agent to
    // tell and a silent failure would look exactly like success.
    console.error("Resuming automation after start-up failed:", err);
  });

  // Craft queues left running carry on where they stood.
  const { resumeCraftJobs } = await import("@/lib/mcity/craft-queue");
  resumeCraftJobs().catch((err: unknown) => {
    console.error("Resuming craft queues after start-up failed:", err);
  });

  // And a look at every agent once a minute for trouble — see watchdog.ts.
  const { startWatchdog } = await import("@/lib/mcity/watchdog");
  startWatchdog();

  // Lines written by hand, waiting until both sides may talk — see when-free.ts.
  const { startWhenFree } = await import("@/lib/mcity/when-free");
  startWhenFree();

  // Our agents' trade offers followed to their end, for the ledger — see mcity/offer-watch.ts.
  const { startOfferWatch } = await import("@/lib/mcity/offer-watch");
  startOfferWatch();

  // Shop keepers that were on carry on, for agents running a shop on the directory's Market — see mcity/keeper.ts.
  const { startKeepers } = await import("@/lib/mcity/keeper");
  startKeepers();
}
