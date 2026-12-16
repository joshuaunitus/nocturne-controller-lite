import type { AsyncHook, HookCallbacks } from "node:async_hooks";

type CreateHook = (callbacks: HookCallbacks) => AsyncHook;

/**
 * Development only: keep React's async debug tracking switched off.
 *
 * Under `next dev`, React's server renderer (Next's app-page dev runtime)
 * installs a process-wide async_hooks hook. It records every promise and I/O
 * call the process makes, most with a captured stack trace, so the dev tools
 * can show what a render waited on, and every record points back at the one
 * that ran before it. A server that only answers page loads lets that chain go
 * between requests. This one never stops: the automation loops, the craft
 * queues and the watchdog keep calling the game around the clock. So the chain
 * is never freed.
 *
 * Measured 2026-11-15 after 33 hours: a 13 GB heap. Each full garbage
 * collection of it stopped the server for 5 s out of every 6.5, so every page
 * and every API call waited behind it.
 *
 * Production builds have no such hook. Here it is still created but never
 * enabled, and the only loss is the dev tools' "suspended by" detail. Any
 * other async hook is left alone. instrumentation.ts calls this first, before
 * any page has loaded React's renderer.
 */
export function quietReactAsyncDebug(): void {
  const g = globalThis as typeof globalThis & { __mcityQuietAsyncDebug?: { caught: number } };
  if (g.__mcityQuietAsyncDebug) return;
  const state = { caught: 0 };
  g.__mcityQuietAsyncDebug = state;

  // The module object itself, as `require` hands it out, so the renderer's own
  // `require("async_hooks").createHook(...)` goes through this.
  const asyncHooks = process.getBuiltinModule("node:async_hooks") as unknown as { createHook: CreateHook };
  const create = asyncHooks.createHook;
  asyncHooks.createHook = (callbacks) => {
    const hook = create(callbacks);
    if (isReactDebugHook(callbacks)) {
      hook.enable = () => hook;
      state.caught += 1;
    }
    return hook;
  };
}

/** React's: init/before/promiseResolve/destroy over a table it calls `pendingOperations`. */
function isReactDebugHook(callbacks: HookCallbacks): boolean {
  return (
    typeof callbacks.init === "function" &&
    typeof callbacks.promiseResolve === "function" &&
    typeof callbacks.destroy === "function" &&
    String(callbacks.init).includes("pendingOperations")
  );
}
