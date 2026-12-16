import "server-only";

/**
 * Process-wide state that every module instance agrees on.
 *
 * Next bundles route handlers and server-rendered pages as separate module
 * graphs inside the same process, so a plain module-level `let cache` exists
 * once per graph. A write through an API route updated one copy while the page
 * render kept reading the other: the dashboard's first paint showed a switch
 * the operator had turned off an hour earlier.
 *
 * Anything a page render reads and a route writes belongs in here.
 */
export function shared<T>(key: string, init: () => T): T {
  const g = globalThis as typeof globalThis & Record<string, unknown>;
  const slot = `__mcityController:${key}`;
  if (!(slot in g)) g[slot] = init();
  return g[slot] as T;
}
