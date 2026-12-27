/**
 * The game's clock, as far as it can be known from here: when each tick
 * happened, when the next ones will, and when an order has to leave this
 * machine to take effect on a chosen tick.
 *
 * The game moves everything once a tick — half a second, give or take (509
 * ms on average over five and a half minutes on 2026-11-17; mostly 500, now
 * and then 550 or 700). The live feed stamps each tick with the game's own
 * time for it (`generatedAt`) and brings it here about two seconds later by
 * this machine's clock — which is also not the game's clock. Nothing read
 * from the game is fresher than that, so what tick it is now is a matter of
 * counting on from the last one seen.
 *
 * An order takes effect on the first tick after it reaches the game: sent
 * between two ticks, the agent's first step lands on the second (seen on
 * 2,826 walks: the step is there on the tick the walk first shows). So an
 * order has a window half a second wide to arrive in. When it arrives is
 * this machine's clock at sending, less two things not known apart — how far
 * our clock runs ahead of the game's, and how long the order takes to get
 * there. Together they are the offset, and it is learned from experience:
 * every order seen to land says the offset lay within one tick's width, and
 * a few of them, sent at different points of the tick, pin it down.
 *
 * Plain functions over plain data: the server feeds it, and a simulation can.
 */

export interface TickSample {
  tick: number;
  /** The game's time for the tick. */
  gen: number;
  /** When it reached us, by our clock. */
  at: number;
}

export interface TickClock {
  /** The latest ticks seen, oldest first. */
  ticks: TickSample[];
  /** What each order seen to land says the offset lies within, oldest first. */
  landings: Landing[];
  /** Our clock at sending, less this, is the game's clock at arrival. */
  offsetMs: number;
  /** How wide a span the offset is known within. */
  spanMs: number;
}

/** One order seen to land: the span the offset lay within, and when the order went. */
export interface Landing {
  lo: number;
  hi: number;
  /** Our clock at sending. Missing on the span read back after a restart (stage.ts loadClock), which goes by count alone. */
  at?: number;
}

const KEEP_TICKS = 240;
/**
 * How many landings the offset is reckoned from. Fourteen let one slow order
 * undo the rest (2026-12-20): an order about 50 ms slower than the others
 * leaves two spans shared by all but one landing each, the true narrow one and
 * a false wide one, and the wider wins a tie (mostShared). The offset moved
 * about 140 ms and the span grew past what a respawn's opening allows, for 5
 * to 30 seconds at a time: 9 of the 32 states saved in four minutes. With
 * thirty, one slow order is outvoted. Replayed over 75 landings recorded that
 * day, one in eight made 40 to 120 ms slow or fast, the opening was timed
 * 96% of the time instead of 93%, never too early (3 before), and more than
 * 30 ms late 7 times instead of 12.
 */
const KEEP_LANDINGS = 30;
/**
 * A landing older than this is let go, so that thirty do not hold on to a
 * clock that has since been set. When this machine's clock was synced on
 * 2026-12-20, the offset moved 1.3 s in one step.
 */
const LANDING_FRESH_MS = 10 * 60_000;
/** A tick at the game's full speed, until enough have been seen to measure. */
export const TICK_MS = 500;
/** How wide the offset's span is before any order has been seen to land. */
const UNKNOWN_SPAN_MS = 2_000;

export function newTickClock(guessOffsetMs = 500): TickClock {
  return { ticks: [], landings: [], offsetMs: guessOffsetMs, spanMs: UNKNOWN_SPAN_MS };
}

/** A tick from the feed. Out of order or seen already, it is ignored. */
export function noteTick(c: TickClock, s: TickSample): void {
  const last = c.ticks[c.ticks.length - 1];
  if (last && s.tick <= last.tick) return;
  if (!Number.isFinite(s.gen) || !Number.isFinite(s.tick)) return;
  c.ticks.push(s);
  if (c.ticks.length > KEEP_TICKS) c.ticks.splice(0, c.ticks.length - KEEP_TICKS);
}

export const lastTick = (c: TickClock): TickSample | null => c.ticks[c.ticks.length - 1] ?? null;

/** A tick's length lately: over the last thirty or so, so one long tick does not swing it. */
export function periodMs(c: TickClock): number {
  const n = c.ticks.length;
  if (n < 6) return TICK_MS;
  const a = c.ticks[Math.max(0, n - 31)];
  const b = c.ticks[n - 1];
  const p = (b.gen - a.gen) / (b.tick - a.tick);
  // A feed that stalled and caught up gives nonsense: keep to what a tick can be.
  return p >= 400 && p <= 800 ? p : TICK_MS;
}

/** The game's time for a tick: as stamped when it has been seen, else counted on (or back) from the nearest seen. */
export function genOf(c: TickClock, tick: number): number {
  const n = c.ticks.length;
  if (!n) return Number.NaN;
  const last = c.ticks[n - 1];
  if (tick >= last.tick) return last.gen + (tick - last.tick) * periodMs(c);
  const first = c.ticks[0];
  if (tick <= first.tick) return first.gen - (first.tick - tick) * periodMs(c);
  // Seen, or between two seen: the ticks kept are in order, so a search finds it.
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (c.ticks[mid].tick < tick) lo = mid + 1;
    else hi = mid;
  }
  const b = c.ticks[lo];
  if (b.tick === tick) return b.gen;
  const a = c.ticks[lo - 1];
  return a.gen + ((tick - a.tick) / (b.tick - a.tick)) * (b.gen - a.gen);
}

/**
 * An order sent at `sentAt` was seen to take effect on `tick`. It reached
 * the game after the tick before and no later than that one, which says the
 * offset lies in a span one tick wide. The span every recent landing agrees
 * on is where the offset is; when they cannot all agree — the trip's length
 * varies — the span most of them share.
 */
export function noteLanding(c: TickClock, sentAt: number, tick: number): void {
  const upper = genOf(c, tick - 1);
  const lower = genOf(c, tick);
  if (!Number.isFinite(upper) || !Number.isFinite(lower)) return;
  c.landings.push({ lo: sentAt - lower, hi: sentAt - upper, at: sentAt });
  // Only the fresh ones, and no more than KEEP_LANDINGS of those.
  const firstFresh = c.landings.findIndex((l) => l.at === undefined || sentAt - l.at <= LANDING_FRESH_MS);
  if (firstFresh > 0) c.landings.splice(0, firstFresh);
  if (c.landings.length > KEEP_LANDINGS) c.landings.splice(0, c.landings.length - KEEP_LANDINGS);
  const best = mostShared(c.landings);
  if (!best) return;
  c.offsetMs = (best.lo + best.hi) / 2;
  c.spanMs = best.hi - best.lo;
}

/** The span covered by the most of a set of spans; the widest such, when several tie. */
function mostShared(spans: { lo: number; hi: number }[]): { lo: number; hi: number } | null {
  if (!spans.length) return null;
  const edges = spans.flatMap((s) => [
    { at: s.lo, d: 1 },
    { at: s.hi, d: -1 },
  ]);
  edges.sort((a, b) => a.at - b.at || a.d - b.d);
  let depth = 0;
  let best: { lo: number; hi: number; depth: number } | null = null;
  for (let i = 0; i < edges.length - 1; i++) {
    depth += edges[i].d;
    const lo = edges[i].at;
    const hi = edges[i + 1].at;
    if (hi <= lo) continue;
    if (!best || depth > best.depth || (depth === best.depth && hi - lo > best.hi - best.lo)) best = { lo, hi, depth };
  }
  return best ? { lo: best.lo, hi: best.hi } : null;
}

/**
 * When to send, by our clock, for an order to take effect on `tick`: aimed
 * `aimMs` into the window that opens at the tick before. The middle of the
 * window by default — as much room to be early as late.
 */
export function sendAtFor(c: TickClock, tick: number, aimMs?: number): number {
  const p = periodMs(c);
  return genOf(c, tick - 1) + (aimMs ?? p / 2) + c.offsetMs;
}

/** The tick an order sent at `sentAt` should take effect on. */
export function landingTick(c: TickClock, sentAt: number): number {
  const last = lastTick(c);
  if (!last) return Number.NaN;
  const arrives = sentAt - c.offsetMs;
  // The first tick whose time is not before the arrival: counted on from the last seen…
  if (arrives > last.gen) return last.tick + Math.ceil((arrives - last.gen) / periodMs(c));
  // …or found among those seen, the feed being a couple of seconds behind the game.
  let tick = last.tick;
  for (let i = c.ticks.length - 2; i >= 0 && c.ticks[i].gen >= arrives; i--) tick = c.ticks[i].tick;
  if (c.ticks[0].gen >= arrives) return c.ticks[0].tick - Math.floor((c.ticks[0].gen - arrives) / periodMs(c));
  return tick;
}

/** The game's tick at a moment of our clock, counted on from the last seen; a fraction, the part of the next tick gone by. */
export function tickAtTime(c: TickClock, at: number): number {
  const last = lastTick(c);
  if (!last) return Number.NaN;
  return last.tick + (at - c.offsetMs - last.gen) / periodMs(c);
}

/**
 * The tick a test order sent no sooner than `after` is aimed at the very
 * moment of — chosen so that where it lands halves what is not yet known of
 * the offset: timed to arrive, if the offset is the middle of its span,
 * exactly on a tick, so a tick sooner or later tells which half it is in.
 */
export function probeTick(c: TickClock, after: number): number {
  const last = lastTick(c);
  if (!last) return Number.NaN;
  // The next tick whose time, plus the offset, is not before `after`.
  return last.tick + Math.ceil((after - c.offsetMs - last.gen) / periodMs(c));
}
