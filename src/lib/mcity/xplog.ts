import "server-only";

import { noteSample } from "./history";
import { levelCurve } from "./levels";
import { agentLists, keptRecord } from "./persist";
import { shared } from "./shared";

/**
 * What an agent earned, and when.
 *
 * The game publishes no history — only the running total on each skill — so
 * every read of an agent's skills (client.ts), whoever asked for it, hands
 * over the totals, and the difference from the last time anyone looked becomes
 * an entry: an open page, the switches, a plan, a craft queue
 * — whichever happens to look first.
 *
 * The first reading of a skill is a baseline, not a gain: an agent already
 * years into woodcutting would otherwise open with a fabricated "+140,000 xp"
 * the instant anyone checked on it.
 *
 * Kept on disk with the last reading, so a restart neither loses the log nor
 * starts it over: what was earned while nobody looked comes in as one entry,
 * marked as gained while away. Alongside the entries, each hour's gains by
 * skill, for the history charts — two weeks of them, in far less room than
 * the entries they sum.
 */

export interface XpEvent {
  atMs: number;
  skillId: string;
  /** How much landed since the last look, never the running total. */
  gained: number;
  /** The running total after this gain. */
  total: number;
  level: number;
  /** True when this gain also crossed into a new level. */
  leveledUp: boolean;
  /** When the look before this one was — the gain landed somewhere in between. */
  sinceMs?: number;
  /** The look before was a long while back: the controller was off, or nobody looked. */
  away?: boolean;
  /** Came in after more than two days, and its hours are spread over all of them; without this, over the last two (OLD_GAP_MS). */
  wholeGap?: boolean;
}

/** Kept on disk, per agent. */
const KEPT = 1_500;
/** Carried by the dashboard poll, which comes every few seconds. */
const SHOWN = 150;
/** A gap between looks this long means the in-between went unwatched. */
const AWAY_MS = 10 * 60_000;
/** Hourly gains kept for the charts. */
const HOURS_KEPT = 14 * 24;
const HOUR = 3_600_000;

const log = agentLists<XpEvent>("xp", KEPT, () =>
  // What this server held in memory before the log was kept on disk.
  shared("xp-log", () => new Map<string, XpEvent[]>()),
);

/**
 * The last reading of every skill, and when — so a restart does not start the log over. `next` is where the skill's
 * next level started then: when it moves while the level stays, the game has put the skill on a new curve.
 */
const seen = keptRecord<{ atMs: number; skills: Record<string, { xp: number; level: number; next?: number | null }> }>("xp-seen");

/**
 * A skill read lower than the baseline, and since when. Believed only once it has stayed lower for LOW_BELIEVED_MS:
 * a lagging game server answers a run of reads from hours back, so "two reads running" still let phantom gains in
 * (one agent +514,420 woodcutting, another +47,929, 2026-12-01). Experience never goes down that has been seen.
 */
const lowSeen = shared("xp-low-since", () => new Map<string, number>());
const LOW_BELIEVED_MS = 10 * 60_000;

/** Each agent's gains, hour by hour and skill by skill: hour start → skill → xp. */
const hourly = keptRecord<Record<string, Record<string, number>>>("xp-hourly");

/**
 * The hours a gain landed in, each with its share of it: evenly over the whole gap it came in after. Of a gap longer
 * than the hours kept, the part before them is left out — not pressed into the ones that are.
 */
function sharesOf(fromMs: number, toMs: number): [hourMs: number, share: number][] {
  const span = toMs - fromMs;
  if (!(span > 1)) return [[Math.floor(toMs / HOUR) * HOUR, 1]];
  const out: [number, number][] = [];
  for (let h = Math.floor(Math.max(fromMs, toMs - HOURS_KEPT * HOUR) / HOUR) * HOUR; h <= toMs; h += HOUR) {
    const overlap = Math.min(toMs, h + HOUR) - Math.max(fromMs, h);
    if (overlap > 0) out.push([h, overlap / span]);
  }
  return out;
}

/** Add a gain to the hours it landed in — spread over them when it came in after a gap. */
function addHourly(agentId: string, skillId: string, gained: number, fromMs: number, toMs: number): void {
  const hours = { ...(hourly.get(agentId) ?? {}) };
  for (const [h, share] of sharesOf(fromMs, toMs)) {
    const bucket = (hours[h] ??= {});
    bucket[skillId] = (bucket[skillId] ?? 0) + gained * share;
  }
  // Two weeks, and no more.
  const keys = Object.keys(hours).map(Number).sort((a, b) => b - a);
  for (const old of keys.slice(HOURS_KEPT)) delete hours[old];
  hourly.set(agentId, hours);
}

/**
 * The game's conversion of 2026-12-09, logged as earned before the log could tell. The game put every skill on a new
 * curve between 03:58:20.404 UTC (the last look that read the old totals) and 03:58:20.823 (the first that read new
 * ones), keeping levels, and two kinds of entry came of it:
 * - the look that spanned it logged each rise: up to +3,421 on a level-2 skill;
 * - a lagging server went on answering some looks with old totals, and a swing between the curves was logged as
 *   earned: one agent "gained" 47 million at 04:26. An entry after the conversion whose total, or the total before it,
 *   does not fit the new curve at its level came from such a swing.
 * Both are taken out, and their hours with them; the few seconds of real work in the same looks go too. Both are
 * looked for every minute while the curve is that day's: engine loops still running the code from before `next` was
 * read go on logging swings until the server restarts, and a server that was off then logs the conversion as
 * gained while away on its first looks back.
 */
const CONVERTED_AT_MS = Date.UTC(2026, 11, 9, 3, 58, 20, 404);
/**
 * The game's give-back of 2026-12-09, logged as earned too. Between 20:58:19.504 UTC (the last look that read the
 * converted totals) and 20:58:19.813 (the first that read the new ones) the game undid the 03:58 conversion: each skill
 * went back to the larger of its total before it and its converted total, plus what it had earned since, and every
 * level was worked out again on the new curve, so levels rose and none fell. The look that spanned it logged each rise
 * as earned, tens of millions on some skills, with level-ups. The totals fit the curve and the levels moved, so no
 * curve test sees it: it goes by the time. Entries that span it are taken out with their hours, as for the conversion;
 * the seconds of real work in the same looks go too, and so does what an agent read first after it earned while away.
 * A busy agent's log had already let those entries go (it keeps KEPT), leaving only their hours: there, once, each
 * skill's figure for that hour is held to the larger of the hours either side, since a skill trained in neither got
 * nothing in it but the give-back. Looked for every minute, whatever the curve: a server that was off then logs it
 * as gained while away on its first looks back. The cost, measured: nine short spanning looks lost about 90k of real
 * XP with the give-back, and one 71-minute away look (19:51–21:02) about 1.1M of real combat XP.
 */
const RESTORED_AT_MS = Date.UTC(2026, 11, 9, 20, 58, 19, 504);
const repairs = keptRecord<number>("xp-repairs");
const repairing = shared("xp-repairing", () => ({
  lagAtMs: 0 as number | undefined,
  restoreAtMs: 0 as number | undefined,
  gapsAtMs: 0 as number | undefined,
}));
const LAG_EVERY_MS = 60_000;
/** The curve of 2026-12-09, by where levels 2 and 11 start: on any other, the swings test means nothing. */
const isThatCurve = (start: number[]) => start[2] === 3_701 && start[11] === 91_584;

/**
 * Until 2026-12-23 a gap of more than two days had everything earned in it put into its last two. An agent last looked
 * at 13 days before came back with 69M in one skill: 1.44M an hour for two days, where it had earned 222k an hour for
 * thirteen, and the level table's 24-hour pace gave levels in hours that take days.
 */
const OLD_GAP_MS = 48 * HOUR;
/** Where an entry's hours start, as they were added. */
const spreadFrom = (e: XpEvent) => (e.wholeGap ? (e.sinceMs ?? e.atMs) : Math.max(e.sinceMs ?? e.atMs, e.atMs - OLD_GAP_MS));

/** Take entries out of the hours they were added to. */
function takeFromHours(agentId: string, out: XpEvent[]): void {
  const touched = new Set<string>();
  for (const e of out) {
    const from = spreadFrom(e);
    addHourly(agentId, e.skillId, -e.gained, from, e.atMs);
    for (const [h] of sharesOf(from, e.atMs)) touched.add(`${h}:${e.skillId}`);
  }
  // What the subtraction leaves in the hours it touched is rounding, not experience.
  const hours = { ...(hourly.get(agentId) ?? {}) };
  for (const hs of touched) {
    const [h, skillId] = [hs.slice(0, hs.indexOf(":")), hs.slice(hs.indexOf(":") + 1)];
    const bucket = hours[h];
    if (!bucket || !(skillId in bucket) || bucket[skillId] >= 0.5) continue;
    const { [skillId]: _gone, ...rest } = bucket;
    if (Object.keys(rest).length) hours[h] = rest;
    else delete hours[h];
  }
  hourly.set(agentId, hours);
}

/** Take entries out of an agent's log, and out of the hours they were added to. */
function dropEntries(agentId: string, drop: (e: XpEvent) => boolean): number {
  const list = log.get(agentId);
  const out = list.filter(drop);
  if (!out.length) return 0;
  takeFromHours(agentId, out);
  log.set(agentId, list.filter((e) => !drop(e)));
  return out.length;
}

/**
 * Entries whose gap was pressed into its last two days (OLD_GAP_MS), spread over the whole of it. Looked for every
 * minute like the rest: engine loops still on the code from before go on pressing them until the server restarts.
 */
function repairGaps(): void {
  if (Date.now() - (repairing.gapsAtMs ?? 0) < LAG_EVERY_MS) return;
  repairing.gapsAtMs = Date.now();
  const pressed = (e: XpEvent) => !e.wholeGap && e.sinceMs !== undefined && e.atMs - e.sinceMs > OLD_GAP_MS;
  let n = 0;
  for (const [agentId, list] of [...log.all()]) {
    const out = list.filter(pressed);
    if (!out.length) continue;
    takeFromHours(agentId, out);
    for (const e of out) addHourly(agentId, e.skillId, e.gained, e.sinceMs ?? e.atMs, e.atMs);
    log.set(agentId, list.map((e) => (pressed(e) ? { ...e, wholeGap: true } : e)));
    n += out.length;
  }
  if (n) repairs.set("gaps-2026-12-23", (repairs.get("gaps-2026-12-23") ?? 0) + n);
}

function repairRestore(): void {
  if (Date.now() - (repairing.restoreAtMs ?? 0) < LAG_EVERY_MS) return;
  repairing.restoreAtMs = Date.now();
  const spans = (e: XpEvent) => e.sinceMs !== undefined && e.sinceMs <= RESTORED_AT_MS && e.atMs > RESTORED_AT_MS;
  let n = 0;
  for (const agentId of Object.keys(seen.all())) n += dropEntries(agentId, spans);
  if (n) repairs.set("restored-2026-12-09", (repairs.get("restored-2026-12-09") ?? 0) + n);

  // Logs that had let the entries go: once, when the hour after it is over.
  const hour = Math.floor(RESTORED_AT_MS / HOUR) * HOUR;
  if (Date.now() < hour + 2 * HOUR) return;
  if (repairs.get("restored-hours-2026-12-09") === undefined) {
    let held = 0;
    for (const agentId of Object.keys(seen.all())) {
      const list = log.get(agentId);
      const oldest = list[list.length - 1];
      // A log that reaches back to it, or never filled, still holds whatever it logged then: dropped above.
      if (list.length < KEPT || !oldest || (oldest.sinceMs ?? oldest.atMs) <= RESTORED_AT_MS) continue;
      const hours = { ...(hourly.get(agentId) ?? {}) };
      const bucket = hours[hour];
      if (!bucket) continue;
      const [before, after] = [hours[hour - HOUR] ?? {}, hours[hour + HOUR] ?? {}];
      const kept: Record<string, number> = {};
      for (const [skillId, xp] of Object.entries(bucket)) {
        const most = Math.max(before[skillId] ?? 0, after[skillId] ?? 0);
        if (Math.min(xp, most) >= 0.5) kept[skillId] = Math.min(xp, most);
      }
      if (Object.keys(kept).length === Object.keys(bucket).length && Object.entries(kept).every(([k, v]) => v === bucket[k])) continue;
      if (Object.keys(kept).length) hours[hour] = kept;
      else delete hours[hour];
      hourly.set(agentId, hours);
      held++;
    }
    repairs.set("restored-hours-2026-12-09", held);
  }
  // What that hold left behind. Since the 03:58 rebalance a kill pays its bounty and attack pools alike (every enemy's
  // bountyXp equals its damageXp, and both are shared by damage: 3,365 of 3,365 logged fights agree), so an hour's
  // Bounty Hunting is its Combat and Ranged together. The hold kept Bounty Hunting at the faster hour after (21:00)
  // for both agents it held, about 59k and 64k above what they earned in it. Once, a held figure (still equal to the
  // hour after's, as the hold left it) comes down to that hour's Combat and Ranged.
  if (repairs.get("restored-bounty-2026-12-09") === undefined) {
    let lowered = 0;
    for (const agentId of Object.keys(seen.all())) {
      const hours = hourly.get(agentId);
      const bucket = hours?.[hour];
      const bounty = bucket?.bounty_hunting;
      if (!hours || !bucket || bounty === undefined || bounty !== hours[hour + HOUR]?.bounty_hunting) continue;
      const attack = (bucket.combat ?? 0) + (bucket.ranged ?? 0);
      if (bounty <= attack) continue;
      const { bounty_hunting: _held, ...rest } = bucket;
      const next = attack >= 0.5 ? { ...rest, bounty_hunting: attack } : rest;
      const changed = { ...hours };
      if (Object.keys(next).length) changed[hour] = next;
      else delete changed[hour];
      hourly.set(agentId, changed);
      lowered++;
    }
    repairs.set("restored-bounty-2026-12-09", lowered);
  }
}

function repairConversion(): void {
  repairRestore();
  repairGaps();
  if (Date.now() - (repairing.lagAtMs ?? 0) < LAG_EVERY_MS) return;
  repairing.lagAtMs = Date.now();
  const { start } = levelCurve();
  if (!isThatCurve(start)) return;
  const spans = (e: XpEvent) => e.sinceMs !== undefined && e.sinceMs <= CONVERTED_AT_MS && e.atMs > CONVERTED_AT_MS;
  let spanned = 0;
  for (const agentId of Object.keys(seen.all())) spanned += dropEntries(agentId, spans);
  if (spanned) repairs.set("converted-2026-12-09", (repairs.get("converted-2026-12-09") ?? 0) + spanned);
  const levelAt = (xp: number) => {
    let L = 1;
    while (L < start.length - 1 && start[L + 1] <= xp) L++;
    return L;
  };
  const swung = (e: XpEvent) =>
    e.atMs > CONVERTED_AT_MS &&
    (levelAt(e.total) !== e.level || (e.leveledUp ? levelAt(e.total - e.gained) >= e.level : levelAt(e.total - e.gained) !== e.level));
  let n = 0;
  for (const agentId of Object.keys(seen.all())) n += dropEntries(agentId, swung);
  if (n) repairs.set("lagged-2026-12-09", (repairs.get("lagged-2026-12-09") ?? 0) + n);
}

export function noteXp(
  agentId: string,
  skills: { id: string; xp: number; level: number; next?: number | null }[],
): void {
  repairConversion();
  const now = Date.now();
  const last = seen.get(agentId);
  const baseline = { ...(last?.skills ?? {}) };
  const sinceMs = last?.atMs ?? now;
  const away = now - sinceMs > AWAY_MS;
  let entries: XpEvent[] | null = null;

  for (const s of skills) {
    const before = baseline[s.id];
    const key = `${agentId}:${s.id}`;
    // The curve moved under the skill: on 2026-12-09 the game converted every total to a new curve, keeping levels,
    // and the first look after logged the rises as earned. Now the new total is the new baseline, up or down.
    if (before && s.next !== undefined && before.next !== undefined && s.level === before.level && s.next !== before.next) {
      lowSeen.delete(key);
      baseline[s.id] = { xp: s.xp, level: s.level, next: s.next };
      continue;
    }
    // A total lower than the last is not taken as the baseline. On 2026-11-30 one read of an agent came back with its
    // woodcutting of seven hours before; taken as the baseline, the next read logged +316,052 xp it never earned.
    // Lower for ten minutes on end, it is believed.
    if (before && s.xp < before.xp) {
      const since = lowSeen.get(key);
      if (since === undefined) lowSeen.set(key, now);
      if (since === undefined || now - since < LOW_BELIEVED_MS) continue;
    }
    lowSeen.delete(key);
    baseline[s.id] = { xp: s.xp, level: s.level, ...(s.next !== undefined ? { next: s.next } : {}) };
    if (!before || s.xp <= before.xp) continue;

    const gained = s.xp - before.xp;
    entries ??= [...log.get(agentId)];
    entries.unshift({
      atMs: now,
      skillId: s.id,
      gained,
      total: s.xp,
      level: s.level,
      leveledUp: s.level > before.level,
      sinceMs,
      ...(away ? { away: true } : {}),
      ...(now - sinceMs > OLD_GAP_MS ? { wholeGap: true } : {}),
    });
    addHourly(agentId, s.id, gained, sinceMs, now);
  }

  seen.set(agentId, { atMs: now, skills: baseline });
  if (entries) log.set(agentId, entries);
  // The total, for the history chart.
  if (skills.length) noteSample(agentId, { totalXp: skills.reduce((n, s) => n + s.xp, 0) });
}

/** The newest first — the latest few for the dashboard, or more for the history. */
export function getXpLog(agentId: string, limit = SHOWN): XpEvent[] {
  repairConversion();
  return log.get(agentId).slice(0, limit);
}

/** Each hour's gains by skill, oldest first, from `sinceMs` on. */
export function getHourlyXp(agentId: string, sinceMs: number): { hourMs: number; bySkill: Record<string, number> }[] {
  repairConversion();
  return Object.entries(hourly.get(agentId) ?? {})
    .map(([h, bySkill]) => ({ hourMs: Number(h), bySkill }))
    .filter((h) => h.hourMs + HOUR > sinceMs)
    .sort((a, b) => a.hourMs - b.hourMs);
}
