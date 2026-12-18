import "server-only";

import { shared } from "./shared";

/**
 * How many tries at the password are let through, for a server opened to a network.
 *
 * Nothing slowed guessing until 2026-12-17: a peer review made 118 guesses a second against a password set in the
 * browser, and 1,743 against one in .env. A pause after a wrong answer alone would not have stopped many sent at
 * once, so the tries themselves are counted, each as it arrives (a burst cannot slip past while the first answers
 * are still being worked out): 20 from one address in 15 minutes, and 200 from all of them together, since the
 * address a request gives can be made up. A right password clears its address's count. The sign-in route also
 * answers every wrong one a second late.
 */
const WINDOW_MS = 15 * 60_000;
const PER_ADDRESS = 20;
const FROM_ALL = 200;

const tries = shared("sign-in-tries", () => ({ by: new Map<string, number[]>(), all: [] as number[] }));

export type SignInTurn = { ok: true; done: (right: boolean) => void } | { ok: false; waitMs: number };

/** A try at the password from `address`, let through or turned away, with how long until the next would be let through. */
export function admitSignIn(address: string, now = Date.now()): SignInTurn {
  const recent = (list: number[]) => list.filter((at) => now - at < WINDOW_MS);
  tries.all = recent(tries.all);
  const mine = recent(tries.by.get(address) ?? []);
  const full = mine.length >= PER_ADDRESS ? mine : tries.all.length >= FROM_ALL ? tries.all : null;
  if (full) {
    tries.by.set(address, mine);
    return { ok: false, waitMs: Math.max(1_000, full[0] + WINDOW_MS - now) };
  }
  mine.push(now);
  tries.by.set(address, mine);
  tries.all.push(now);
  return {
    ok: true,
    done: (right) => {
      if (!right) return;
      tries.by.delete(address);
      const i = tries.all.indexOf(now);
      if (i >= 0) tries.all.splice(i, 1);
    },
  };
}

/**
 * Who is asking, as far as can be told: the first address a proxy in front names, or the connection's own, which
 * Next passes on the same way. It can be made up, which is why `admitSignIn` counts every address together as well.
 */
export function addressOf(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || req.headers.get("x-real-ip")?.trim() || "unknown";
}
