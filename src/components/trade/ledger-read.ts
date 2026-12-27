import type { TradeItem } from "@/lib/mcity/agent-trades";
import type { TransactionEvent } from "@/lib/mcity/ledger";
import { titleCase } from "@/lib/text";

/**
 * The ledger's lines read back into parts: who the other side was, what came into the bag and what went out of it,
 * an offer's terms, and the reason a press was refused or left unconfirmed.
 *
 * Every line is kept as words (ledger.ts); lines written since 2026-12-26 also carry the other agent's id (`withId`)
 * and what moved by item id (`moves`). Older lines are read from their words, which control.ts and offer-watch.ts
 * have always written in the same few shapes. A line that fits none of them is shown as written.
 */

/** An item and how many: plus for what came in, minus for what went out. No count where the line gave none. */
export interface Moved {
  name: string;
  item: TradeItem | null;
  qty: number | null;
}

export interface Who {
  name: string;
  /** Its id: from the line itself, or one of ours found by name. Null for someone else known only by name. */
  id: string | null;
  ours: boolean;
}

export type LineKind =
  | "accept"
  | "offer"
  | "withdraw"
  | "taken"
  | "ran_out"
  | "lost"
  | "gone"
  | "closed"
  | "merchant"
  | "send"
  | "receive"
  | "quest"
  | "other";

export interface LedgerRow {
  e: TransactionEvent;
  key: string;
  kind: LineKind;
  /** The other agent, for agent trades and crystal sends. */
  who: Who | null;
  /** The merchant, or the quest. */
  place: string | null;
  /** What moved in this agent's bag. Empty for an offer, which moves nothing until it is taken. */
  moves: Moved[];
  /** An offer's terms, for lines that moved nothing: `give` leaves the bag if it is taken, `want` comes in. */
  terms: { give: Moved; want: Moved } | null;
  /** Offered to everyone rather than to one agent. */
  toAnyone: boolean;
  /** The game's reason, or what is not known yet. */
  note: string | null;
  /** A withdrawn offer this controller did not withdraw. */
  elsewhere: boolean;
  /** When the offer an end line closes was made, where that line is in the list. */
  openedAtMs: number | null;
  /** For an offer still open: when it runs out, as its line said it. */
  until: string | null;
}

export interface Lookup {
  /** Every item by its id. */
  byId: Map<string, TradeItem>;
  /** Every item by its name, in lower case. */
  byName: Map<string, TradeItem>;
  /** Our agents by id, and by name in lower case. */
  ours: Map<string, string>;
  oursByName: Map<string, string>;
}

export function lookupOf(items: TradeItem[], ours: { id: string; name: string }[]): Lookup {
  return {
    byId: new Map(items.map((i) => [i.id, i])),
    byName: new Map(items.map((i) => [i.name.toLowerCase(), i])),
    ours: new Map(ours.map((a) => [a.id, a.name])),
    oursByName: new Map(ours.map((a) => [a.name.toLowerCase(), a.id])),
  };
}

const NUM = String.raw`[\d,]+(?:\.\d+)?`;
const count = (s: string) => Number(s.replace(/,/g, ""));

function byName(name: string, look: Lookup): Moved["item"] {
  return look.byName.get(name.trim().toLowerCase()) ?? null;
}

function moved(name: string, qty: number | null, look: Lookup): Moved {
  const item = byName(name, look);
  return { name: item?.name ?? name.trim(), item, qty };
}

function movedById(id: string, qty: number, look: Lookup): Moved {
  const item = look.byId.get(id) ?? null;
  return { name: item?.name ?? titleCase(id), item, qty };
}

/** "Quantum Module +3000, Telemetry Cache −400", and "Crystal +4,850 after the fee": null for any other words. */
export function movesFrom(text: string, look: Lookup): Moved[] | null {
  const parts = text.trim().split(/,\s+(?=\D)/);
  const out: Moved[] = [];
  for (const p of parts) {
    const m = new RegExp(String.raw`^(.+?)\s([+−-])(${NUM})(?:\s+after the fee)?$`).exec(p.trim());
    if (!m) return null;
    out.push(moved(m[1], (m[2] === "+" ? 1 : -1) * count(m[3]), look));
  }
  return out.length ? out : null;
}

/** "10 × Cooked Fish for 500 × Crystal", with ", to Ben" or ", to anyone" after it or not. */
function termsFrom(text: string, look: Lookup): { give: Moved; want: Moved; to: string | null } | null {
  const m = new RegExp(String.raw`^(${NUM}) × (.+?) for (${NUM}) × (.+?)(?:, to (.+))?$`).exec(text.trim());
  if (!m) return null;
  return { give: moved(m[2], -count(m[1]), look), want: moved(m[4], count(m[3]), look), to: m[5]?.trim() ?? null };
}

function whoOf(name: string | null | undefined, id: string | undefined, look: Lookup): Who | null {
  if (id) return { name: name || look.ours.get(id) || id, id, ours: look.ours.has(id) };
  if (!name) return null;
  const ourId = look.oursByName.get(name.trim().toLowerCase());
  return { name: name.trim(), id: ourId ?? null, ours: !!ourId };
}

function blank(e: TransactionEvent): LedgerRow {
  return {
    e,
    key: `${e.atMs}-${e.kind}-${e.detail}`,
    kind: "other",
    who: null,
    place: null,
    moves: [],
    terms: null,
    toAnyone: false,
    note: null,
    elsewhere: false,
    openedAtMs: null,
    until: null,
  };
}

/** The moves the line carries by id, where it has them, before the ones read from its words. */
function carried(e: TransactionEvent, look: Lookup): Moved[] | null {
  return e.moves?.length ? e.moves.filter(([, d]) => d !== 0).map(([id, d]) => movedById(id, d, look)) : null;
}

/** One line, read. */
export function readLine(e: TransactionEvent, look: Lookup): LedgerRow {
  const row = blank(e);
  const d = e.detail;
  let m: RegExpExecArray | null;

  if (e.kind === "agent_trade") {
    if ((m = /^(Accepted|Accepting|Could not accept) (?:(.+?)'s offer|an offer) — ([\s\S]*)$/.exec(d))) {
      row.kind = "accept";
      row.who = whoOf(m[2], e.withId, look);
      const moves = e.status === "confirmed" ? (carried(e, look) ?? movesFrom(m[3], look)) : null;
      if (moves) row.moves = moves;
      else row.note = m[3];
      return row;
    }
    if ((m = /^(Offered|Offering|Could not offer) ([\s\S]+?) — ([\s\S]*)$/.exec(d))) {
      row.kind = "offer";
      const t = termsFrom(m[2], look);
      if (t) {
        row.terms = { give: t.give, want: t.want };
        row.toAnyone = t.to === "anyone";
        row.who = t.to && t.to !== "anyone" ? whoOf(t.to, e.withId, look) : null;
      }
      const until = /^Offer open until (.+)$/.exec(m[3]);
      if (until) row.until = until[1];
      else row.note = m[3];
      return row;
    }
    if ((m = /^(Offer withdrawn|Withdrawing an offer|Could not withdraw an offer)( \(not from this controller\))? — ([\s\S]*)$/.exec(d))) {
      row.kind = "withdraw";
      row.elsewhere = !!m[2];
      const t = termsFrom(m[3], look);
      if (t) row.terms = { give: t.give, want: t.want };
      else if (m[3] !== "Offer withdrawn") row.note = m[3];
      row.who = whoOf(null, e.withId, look);
      return row;
    }
    if ((m = /^Offer taken(?: by (.+?))? — ([\s\S]+)$/.exec(d))) {
      row.kind = "taken";
      const rest = m[2];
      const cut = rest.lastIndexOf(": ");
      const t = cut > 0 ? termsFrom(rest.slice(0, cut), look) : null;
      row.toAnyone = t?.to === "anyone";
      row.who = whoOf(m[1], e.withId, look);
      const moves = carried(e, look) ?? (cut > 0 ? movesFrom(rest.slice(cut + 2), look) : null);
      if (moves) row.moves = moves;
      else row.note = rest;
      return row;
    }
    if ((m = /^Offer ran out — ([\s\S]+?): nobody took it/.exec(d))) {
      row.kind = "ran_out";
      const t = termsFrom(m[1], look);
      if (t) row.terms = { give: t.give, want: t.want };
      row.who = whoOf(null, e.withId, look);
      return row;
    }
    if ((m = /^Offer lost — ([\s\S]*?) \(([^()]+)\)$/.exec(d))) {
      row.kind = "lost";
      const t = termsFrom(m[2], look);
      if (t) row.terms = { give: t.give, want: t.want };
      row.note = m[1];
      row.who = whoOf(null, e.withId, look);
      return row;
    }
    if ((m = /^Offer gone from the market [^:]*: ([\s\S]+)$/.exec(d))) {
      row.kind = "gone";
      const t = termsFrom(m[1], look);
      if (t) row.terms = { give: t.give, want: t.want };
      row.note = "Gone while this controller was not watching: taken, withdrawn or run out.";
      row.who = whoOf(null, e.withId, look);
      return row;
    }
    if ((m = /^Offer closed by the game(?: \((.+?)\))? — ([\s\S]+)$/.exec(d))) {
      row.kind = "closed";
      const t = termsFrom(m[2], look);
      if (t) row.terms = { give: t.give, want: t.want };
      row.note = m[1] ?? null;
      row.who = whoOf(null, e.withId, look);
      return row;
    }
    row.note = d;
    return row;
  }

  if (e.kind === "crystal_transfer") {
    if ((m = /^(To|From) (.+?) — ([\s\S]*)$/.exec(d))) {
      const to = m[1] === "To";
      row.kind = to ? "send" : "receive";
      row.who = whoOf(m[2], e.withId, look);
      const rest = m[3];
      let moves = carried(e, look);
      if (!moves) {
        const fell = /^Crystal (\d+) → (\d+)$/.exec(rest);
        const got = /^\+([\d,]+) crystal$/.exec(rest);
        const going = /^([\d,]+) crystal going/.exec(rest);
        if (fell) moves = [movedById("crystal", Number(fell[2]) - Number(fell[1]), look)];
        else if (got) moves = [movedById("crystal", count(got[1]), look)];
        else if (going) moves = [movedById("crystal", -count(going[1]), look)];
      }
      if (moves && e.status !== "failed") row.moves = moves;
      if (e.status !== "confirmed" || !moves) row.note = /^\+[\d,]+ crystal$|^Crystal \d+ → \d+$/.test(rest) ? null : rest;
      return row;
    }
    row.note = d;
    return row;
  }

  if (e.kind === "trade" || e.kind === "deliver_quest" || e.kind === "deliver_contract") {
    const cut = d.indexOf(" — ");
    if (cut < 0) {
      row.note = d;
      return row;
    }
    row.kind = e.kind === "trade" ? "merchant" : "quest";
    row.place = d.slice(0, cut);
    const rest = d.slice(cut + 3);
    const moves = carried(e, look) ?? movesFrom(rest, look);
    const delivered = /^Delivered (.+?): (.+)$/.exec(rest);
    if (moves && e.status === "confirmed") row.moves = moves;
    else if (delivered && e.status === "confirmed") {
      // The quest's own name, where the line has it: the first part is its id in words, item and all.
      row.place = delivered[1];
      row.moves = [{ ...moved(delivered[2], null, look), qty: null }];
    } else row.note = rest;
    return row;
  }

  row.note = d;
  return row;
}

/** An agent-trade line that opened an offer, and one that said how an offer ended. */
const opens = (r: LedgerRow) => r.kind === "offer" && r.e.status === "confirmed" && !!r.e.offerId;
const ends = (r: LedgerRow) => !!r.e.offerEnd && !!r.e.offerId;

/**
 * Every line read, newest first, with each offer told once: the line that opened it is folded into the line that
 * says how it ended, which takes its terms, its other agent, and when it was made. An offer still open keeps its
 * opening line. One end an offer; a second word of the same end is left out.
 */
export function readLedger(entries: TransactionEvent[], look: Lookup): LedgerRow[] {
  const rows = entries.map((e) => readLine(e, look));
  const ended = new Map<string, LedgerRow>();
  for (const r of rows) if (ends(r) && !ended.has(r.e.offerId!)) ended.set(r.e.offerId!, r);
  const opened = new Map<string, LedgerRow>();
  for (const r of rows) if (opens(r) && !opened.has(r.e.offerId!)) opened.set(r.e.offerId!, r);
  for (const [id, end] of ended) {
    const open = opened.get(id);
    if (!open) continue;
    end.openedAtMs = open.e.atMs;
    end.who ??= open.who;
    end.toAnyone ||= open.toAnyone;
    end.terms ??= end.moves.length ? null : open.terms;
  }
  return rows.filter((r) => {
    const id = r.e.offerId;
    if (!id) return true;
    if (opens(r)) return !ended.has(id);
    if (ends(r)) return ended.get(id) === r;
    return true;
  });
}

/** Crystal came in and nothing but crystal went out, or the other way round: a sale, or a purchase. */
export function merchantWay(r: LedgerRow): "sold" | "bought" | null {
  const crystal = r.moves.find((m) => m.item?.id === "crystal" || m.name === "Crystal");
  if (!crystal?.qty) return null;
  return crystal.qty > 0 ? "sold" : "bought";
}
