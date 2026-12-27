"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { DirectoryAgent } from "@/lib/mcity/directory";
import type { BoardGroup, BoardEntry, BoardsView, WholeBoard } from "@/lib/mcity/rankings";
import { readJson } from "@/lib/http";
import { formatAgo } from "@/lib/mcity/time";
import { Empty, LineBadge, Pill, RUN_BY_LABEL, RunByTag } from "./primitives";
import { titleCase as cap } from "@/lib/text";

/**
 * Everyone in the city, two ways. Agents is who is on the map now, with what
 * each is and does; Rankings is any of the city's boards read from first
 * place to last — far past the top 100 — with the same columns beside each
 * place wherever the agent is on the map.
 *
 * One table serves both, and every column heads its own sort: press it once
 * to sort by it, again to turn it round. The filters narrow both views, and
 * each says how many it would leave. Everything lives in the address, so a
 * view — /directory?board=hacking&profession=hacker — can be bookmarked or
 * linked, and ?focus=<agent> opens a board at that agent's row.
 */

const POLL_MS = 30_000;
const BOARD_POLL_MS = 60_000;
const PAGE = 100;

type Who = "all" | "mine" | "owner" | "city" | "seed" | "figure";
type SortKey = "place" | "name" | "score" | "profession" | "rank" | "level" | "best" | "crystal" | "where" | "doing" | "run";
type Dir = "asc" | "desc";

const WHOS: { id: Who; label: string; title: string }[] = [
  { id: "all", label: "All", title: "Everyone" },
  { id: "mine", label: "Yours", title: "Agents this server holds a key for" },
  { id: "owner", label: "Self-hosted", title: "Run by their owner's own controller" },
  { id: "city", label: "City-hosted", title: "Run by the city's own AI" },
  { id: "seed", label: "Seed", title: "The city's seed agents" },
  { id: "figure", label: "City figures", title: "The city's named figures" },
];
/** What an agent is doing, in the order the chips show it; anything else the city says comes after. */
const STATUS_ORDER = ["busy", "traveling", "idle", "offline"];
const BOARD_GROUPS: { id: BoardGroup; label: string }[] = [
  { id: "overall", label: "Overall" },
  { id: "economy", label: "Economy" },
  { id: "social", label: "Social" },
  { id: "skill", label: "Skills" },
];

const byText = new Intl.Collator(undefined, { sensitivity: "base", numeric: true }).compare;

/** An agent as a row: its place and score on the board being read, when one is. */
interface Row extends DirectoryAgent {
  place: number | null;
  score: number | null;
  note: string | null;
}

/** Someone on a board who is not on the map now: their name and their place are all there is. */
const offMap = (e: BoardEntry): DirectoryAgent => ({
  id: e.agentId,
  name: e.name,
  profession: null,
  rank: null,
  live: false,
  status: null,
  activity: null,
  space: null,
  runBy: null,
  seed: false,
  figure: e.agentId.startsWith("kol-"),
  mine: false,
  totalLevel: null,
  topSkill: null,
  crystal: null,
  openToTalk: null,
});

const statusOf = (r: Row) => (r.live ? (r.status ?? "idle") : "offline");
const isWho = (r: Row, w: Who) =>
  w === "all" ||
  (w === "mine" && r.mine) ||
  (w === "seed" && r.seed) ||
  (w === "figure" && r.figure) ||
  (w === "owner" && r.runBy === "owner") ||
  (w === "city" && r.runBy === "city");
/** An agent's page can be opened while it is on the map; ours, asleep, open to be woken. */
const opens = (r: Row) => r.live || r.mine;

/* ---------- The columns ---------- */

interface Column {
  id: SortKey;
  label: string;
  /** What pressing the heading sorts by. */
  hint: string;
  /** The way a first press sorts: names from A, numbers from the most. */
  first: Dir;
  right?: boolean;
  /** Its share of the row's width. */
  track: string;
  /** Only on a wide screen. */
  wide?: boolean;
  /** Still shown on a phone, where each row stacks. */
  phone?: boolean;
  /** What it sorts by; null for unknown, which always goes last. */
  at: (r: Row) => string | number | null;
}

const COLUMNS: Record<SortKey, Column> = {
  place: { id: "place", label: "#", hint: "Place on this board", first: "asc", track: "3.75rem", phone: false, at: (r) => r.place },
  name: { id: "name", label: "Agent", hint: "Name", first: "asc", track: "minmax(0,2fr)", phone: true, at: (r) => r.name },
  score: { id: "score", label: "Score", hint: "What this board counts", first: "desc", right: true, track: "minmax(7rem,1.1fr)", phone: true, at: (r) => r.score },
  profession: { id: "profession", label: "Profession", hint: "Profession, then its rank in it", first: "asc", track: "minmax(0,1fr)", phone: true, at: (r) => (r.profession ? `${r.profession}|${String(999 - (r.rank ?? 0)).padStart(3, "0")}` : null) },
  rank: { id: "rank", label: "Rank", hint: "Rank in its profession", first: "desc", right: true, track: "3.5rem", wide: true, at: (r) => r.rank },
  level: { id: "level", label: "Level", hint: "Total level: trained skills added up", first: "desc", right: true, track: "4rem", phone: true, at: (r) => r.totalLevel },
  best: { id: "best", label: "Best skill", hint: "Its highest skill's level", first: "desc", track: "minmax(0,1.1fr)", wide: true, at: (r) => r.topSkill?.level ?? null },
  crystal: { id: "crystal", label: "Crystal", hint: "Crystal carried", first: "desc", right: true, track: "6.5rem", at: (r) => r.crystal },
  where: { id: "where", label: "Where", hint: "Where it is", first: "asc", track: "minmax(0,1.3fr)", phone: true, at: (r) => r.space?.name ?? null },
  doing: { id: "doing", label: "Doing", hint: "What it is doing", first: "asc", track: "minmax(0,1.2fr)", wide: true, phone: true, at: (r) => (r.live ? (r.activity ?? cap(r.status ?? "idle")) : null) },
  run: { id: "run", label: "Run by", hint: "Who runs it", first: "asc", track: "7rem", wide: true, at: (r) => (r.runBy ? RUN_BY_LABEL[r.runBy] : null) },
};

/** The columns each view shows: the agents themselves, or a board's places with what each is beside it. */
function columnsFor(board: WholeBoard | null): Column[] {
  if (!board) return (["name", "profession", "rank", "level", "best", "crystal", "where", "doing", "run"] as const).map((id) => COLUMNS[id]);
  // No profession here: who runs each, last, says more beside a place on a board.
  const ids: SortKey[] = ["place", "name", "score", "level", "crystal", "where", "run"];
  return (
    ids
      // The richest board's score is the crystal; once is enough.
      .filter((id) => !(id === "crystal" && board.id === "richest"))
      .map((id) =>
        id === "score"
          ? { ...COLUMNS.score, label: board.unit, hint: `${board.unit}, as ${board.label} counts it` }
          : id === "crystal"
            ? { ...COLUMNS.crystal, wide: true }
            : // A phone's row has room for the place, the score, where and who runs it; not the level too.
              id === "level"
              ? { ...COLUMNS.level, phone: false }
              : // On every screen, where the profession was.
                id === "run"
                ? { ...COLUMNS.run, wide: false, phone: true }
                : COLUMNS[id],
      )
  );
}

function compare(col: Column, dir: Dir) {
  const sign = dir === "asc" ? 1 : -1;
  return (x: Row, y: Row) => {
    const a = col.at(x);
    const b = col.at(y);
    if (a === null || b === null) {
      if (a !== b) return a === null ? 1 : -1;
    } else if (a !== b) {
      const c = typeof a === "number" && typeof b === "number" ? a - b : byText(String(a), String(b));
      if (c) return c * sign;
    }
    return (x.place ?? 0) - (y.place ?? 0) || byText(x.name, y.name);
  };
}

/* ---------- The address ---------- */

interface Filters {
  /** The board being read, or null for the agents themselves. */
  board: string | null;
  who: Who;
  q: string;
  profession: string;
  status: string;
  /** A space's id, or `line:<district>` for all of a district. */
  space: string;
  /** Null for the view's own order: by name, or by place on a board. */
  sort: SortKey | null;
  dir: Dir;
  page: number;
  /** An agent to mark on the board, from a link to its row. */
  focus: string | null;
}
const DEFAULTS: Filters = { board: null, who: "all", q: "", profession: "", status: "", space: "", sort: null, dir: "asc", page: 1, focus: null };

function fromUrl(): Filters {
  if (typeof window === "undefined") return DEFAULTS;
  const p = new URLSearchParams(window.location.search);
  const pick = <T extends string>(key: string, allowed: readonly T[]): T | null => {
    const v = p.get(key) as T | null;
    return v && allowed.includes(v) ? v : null;
  };
  return {
    board: p.get("board"),
    who: pick("show", WHOS.map((w) => w.id)) ?? "all",
    q: p.get("q") ?? "",
    profession: p.get("profession") ?? "",
    status: p.get("status") ?? "",
    space: p.get("where") ?? "",
    sort: pick("sort", Object.keys(COLUMNS) as SortKey[]),
    dir: pick("dir", ["asc", "desc"]) ?? "asc",
    page: Math.max(1, Math.floor(Number(p.get("page"))) || 1),
    focus: p.get("focus"),
  };
}

function toUrl(f: Filters): void {
  const p = new URLSearchParams();
  if (f.board) p.set("board", f.board);
  if (f.who !== "all") p.set("show", f.who);
  if (f.q) p.set("q", f.q);
  if (f.profession) p.set("profession", f.profession);
  if (f.status) p.set("status", f.status);
  if (f.space) p.set("where", f.space);
  if (f.sort) {
    p.set("sort", f.sort);
    p.set("dir", f.dir);
  }
  if (f.page > 1) p.set("page", String(f.page));
  if (f.focus) p.set("focus", f.focus);
  const qs = p.toString();
  window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
}

/* ---------- The directory ---------- */

export function AgentDirectory() {
  const [agents, setAgents] = useState<DirectoryAgent[] | null>(null);
  const [at, setAt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [boards, setBoards] = useState<BoardsView | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);
  // Switching boards keeps the old rows on screen, dimmed, until the new come.
  const [pending, setPending] = useState(false);
  const [f, setF] = useState<Filters>(DEFAULTS);
  const tableRef = useRef<HTMLDivElement>(null);
  /** The agent a link asked to be shown, until its row has been scrolled to. */
  const jump = useRef<string | null>(null);
  /** The board last read, to go back to from the agents. */
  const lastBoard = useRef<string>("experience");

  // The address is read once mounted, where it exists, and written back after
  // every change — from an effect, never from inside a state update: Next's
  // router listens to the history, and writing it there set the router's
  // state in the middle of this component's render. Not before it has been
  // read, or the first write would wipe the filters it holds.
  const [urlRead, setUrlRead] = useState(false);
  useEffect(() => {
    const asked = fromUrl();
    jump.current = asked.focus;
    setF(asked);
    setUrlRead(true);
  }, []);
  useEffect(() => {
    if (urlRead) toUrl(f);
  }, [f, urlRead]);
  const update = (patch: Partial<Filters>) => setF((prev) => ({ ...prev, page: 1, ...patch }));

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/directory/agents", { cache: "no-store" });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      setAgents(body.agents as DirectoryAgent[]);
      setAt(body.at as number);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read the city");
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  // The boards: every one's name and leader, and the one being read, whole.
  const boardId = f.board;
  useEffect(() => {
    if (!urlRead) return;
    let alive = true;
    const read = async (first: boolean) => {
      if (first && boardId) setPending(true);
      try {
        const res = await fetch(`/api/directory/boards${boardId ? `?board=${encodeURIComponent(boardId)}` : ""}`, { cache: "no-store" });
        const body = await readJson(res);
        if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
        if (!alive) return;
        setBoards(body as BoardsView);
        setBoardError(null);
      } catch (err) {
        if (alive) setBoardError(err instanceof Error ? err.message : "Could not read the boards");
      } finally {
        if (alive && first) setPending(false);
      }
    };
    void read(true);
    const t = setInterval(() => {
      if (!document.hidden) void read(false);
    }, BOARD_POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [boardId, urlRead]);

  const board = f.board ? (boards?.board ?? null) : null;
  useEffect(() => {
    if (board) lastBoard.current = board.id;
  }, [board]);

  const rows = useMemo<Row[]>(() => {
    const list = agents ?? [];
    if (!f.board) return list.map((a) => ({ ...a, place: null, score: null, note: null }));
    if (!board) return [];
    const byId = new Map(list.map((a) => [a.id, a]));
    return board.rows.map((e) => ({ ...(byId.get(e.agentId) ?? offMap(e)), place: e.rank, score: e.value, note: e.note }));
  }, [agents, board, f.board]);

  // Each filter's choices, each counted as if it alone were not set: how many
  // that choice would leave with everything else as it is.
  const q = f.q.trim().toLowerCase();
  const facets = useMemo(() => {
    type Facet = "who" | "profession" | "status" | "space";
    const passes = (r: Row, skip: Facet) =>
      (skip === "who" || isWho(r, f.who)) &&
      (!q || r.name.toLowerCase().includes(q) || r.id.toLowerCase().includes(q)) &&
      (skip === "profession" || !f.profession || r.profession === f.profession) &&
      (skip === "status" || !f.status || statusOf(r) === f.status) &&
      (skip === "space" || !f.space || (f.space.startsWith("line:") ? r.space?.district === f.space.slice(5) : r.space?.id === f.space));
    const who = Object.fromEntries(WHOS.map((w) => [w.id, 0])) as Record<Who, number>;
    const professions = new Map<string, number>();
    const statuses = new Map<string, number>();
    const spaces = new Map<string, { name: string; n: number; district: string | null }>();
    const shown: Row[] = [];
    for (const r of rows) {
      if (passes(r, "who")) for (const w of WHOS) if (isWho(r, w.id)) who[w.id] += 1;
      if (r.profession && passes(r, "profession")) professions.set(r.profession, (professions.get(r.profession) ?? 0) + 1);
      if (passes(r, "status")) statuses.set(statusOf(r), (statuses.get(statusOf(r)) ?? 0) + 1);
      if (r.space && passes(r, "space")) {
        const s = spaces.get(r.space.id) ?? { name: r.space.name, n: 0, district: r.space.district };
        s.n += 1;
        spaces.set(r.space.id, s);
      }
      if (passes(r, "who") && isWho(r, f.who)) shown.push(r);
    }
    // The spaces under the district each is in, so a line can be picked whole.
    const lines = new Map<string, { n: number; spaces: [string, { name: string; n: number }][] }>();
    for (const [id, sp] of spaces) {
      const key = sp.district ?? "Elsewhere";
      const line = lines.get(key) ?? { n: 0, spaces: [] };
      line.n += sp.n;
      line.spaces.push([id, sp]);
      lines.set(key, line);
    }
    const rank = (s: string) => (STATUS_ORDER.includes(s) ? STATUS_ORDER.indexOf(s) : STATUS_ORDER.length);
    // A filter that is set stays offered, at nought, so it can be taken off.
    if (f.profession && !professions.has(f.profession)) professions.set(f.profession, 0);
    if (f.status && !statuses.has(f.status)) statuses.set(f.status, 0);
    return {
      shown,
      who,
      professions: [...professions].sort((a, b) => b[1] - a[1] || byText(a[0], b[0])),
      statuses: [...statuses].sort((a, b) => rank(a[0]) - rank(b[0]) || byText(a[0], b[0])),
      lines: [...lines.entries()]
        .sort(([a], [b]) => Number(a === "Elsewhere") - Number(b === "Elsewhere") || byText(a, b))
        .map(([district, line]) => ({ district, n: line.n, spaces: line.spaces.sort((x, y) => byText(x[1].name, y[1].name)) })),
    };
  }, [rows, q, f.who, f.profession, f.status, f.space]);

  const cols = columnsFor(board);
  const sortKey = f.sort && cols.some((c) => c.id === f.sort) ? f.sort : board ? "place" : "name";
  const dir: Dir = f.sort === sortKey ? f.dir : "asc";
  const sorted = useMemo(() => [...facets.shown].sort(compare(COLUMNS[sortKey], dir)), [facets.shown, sortKey, dir]);
  const pages = Math.max(1, Math.ceil(sorted.length / PAGE));
  const page = Math.min(f.page, pages);
  const pageRows = sorted.slice((page - 1) * PAGE, page * PAGE);

  // A link to one agent's row: open the page it is on, then bring it into view, once.
  useEffect(() => {
    const id = jump.current;
    if (!id || !board || !sorted.length) return;
    const i = sorted.findIndex((r) => r.id === id);
    if (i < 0) {
      jump.current = null;
      return;
    }
    const wanted = Math.floor(i / PAGE) + 1;
    if (wanted !== page) {
      setF((prev) => ({ ...prev, page: wanted }));
      return;
    }
    jump.current = null;
    requestAnimationFrame(() => document.getElementById(`row-${id}`)?.scrollIntoView({ block: "center" }));
  }, [board, sorted, page]);

  const sortBy = (c: Column) =>
    update({ sort: c.id, dir: c.id === sortKey ? (dir === "asc" ? "desc" : "asc") : c.first });
  const toPage = (p: number) => {
    setF((prev) => ({ ...prev, page: p }));
    tableRef.current?.scrollIntoView({ block: "start" });
  };
  const openBoard = (id: string) => update({ board: id, sort: null, dir: "asc", focus: null });
  const filtered = !!(f.q || f.who !== "all" || f.profession || f.status || f.space);
  const clear = () => update({ q: "", who: "all", profession: "", status: "", space: "" });

  const live = agents?.filter((a) => a.live).length ?? 0;
  const select =
    "h-8 min-w-0 rounded border border-rule bg-panel px-1.5 font-mono text-[13px] text-ink-soft focus:border-forest focus:outline-none";

  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div role="tablist" aria-label="Directory" className="flex gap-1.5">
          <KindTab on={!f.board} onClick={() => update({ board: null, sort: null, dir: "asc", focus: null })}>
            Agents
          </KindTab>
          <KindTab on={!!f.board} onClick={() => !f.board && openBoard(lastBoard.current)}>
            Rankings
          </KindTab>
        </div>
        <p className="text-[13px] text-ink-soft">
          {agents ? `${live.toLocaleString()} on the map now` : ""}
          {boards ? ` · ${boards.population.toLocaleString()} in the city` : ""}
          {at ? ` · read ${new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}
        </p>
      </div>

      <div className={f.board ? "mt-5 lg:grid lg:grid-cols-[13.5rem_minmax(0,1fr)] lg:items-start lg:gap-6" : "mt-5"}>
        {f.board ? (
          <aside className="sticky top-[calc(var(--appbar-h)+1rem)] hidden max-h-[calc(100dvh-var(--appbar-h)-2rem)] overflow-y-auto pr-1 lg:block">
            <BoardList view={boards} current={board?.id ?? f.board} onPick={openBoard} />
          </aside>
        ) : null}

        <div className="min-w-0">
          {f.board ? (
            <BoardHead view={boards} board={board} chosen={board?.id ?? f.board} error={boardError} onPick={openBoard} />
          ) : null}

          {/* Who, then what and where; each choice says how many it leaves. */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="search"
                value={f.q}
                onChange={(e) => update({ q: e.target.value })}
                placeholder="Find by name or ID"
                aria-label="Find an agent"
                className="h-9 min-w-0 flex-1 rounded border border-rule bg-panel px-3 text-[15px] placeholder:text-ink-soft/60 focus:border-forest focus:outline-none sm:max-w-xs"
              />
              <span role="group" aria-label="Who" className="flex flex-wrap gap-1.5">
                {WHOS.map((w) => (
                  <Chip key={w.id} on={f.who === w.id} title={w.title} n={rows.length ? facets.who[w.id] : undefined} onClick={() => update({ who: w.id })}>
                    {w.label}
                  </Chip>
                ))}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              {facets.professions.length ? (
                <Facet label="Profession">
                  {facets.professions.map(([p, n]) => (
                    <Chip key={p} on={f.profession === p} n={n} onClick={() => update({ profession: f.profession === p ? "" : p })}>
                      {cap(p)}
                    </Chip>
                  ))}
                </Facet>
              ) : null}
              {facets.statuses.length ? (
                <Facet label="Status">
                  {facets.statuses.map(([s, n]) => (
                    <Chip key={s} on={f.status === s} n={n} onClick={() => update({ status: f.status === s ? "" : s })}>
                      {cap(s)}
                    </Chip>
                  ))}
                </Facet>
              ) : null}
              <Facet label="Where">
                <select value={f.space} onChange={(e) => update({ space: e.target.value })} aria-label="Where" className={`${select} max-w-[13rem]`}>
                  <option value="">Anywhere</option>
                  {facets.lines.map((line) => (
                    <optgroup key={line.district} label={line.district}>
                      {line.district !== "Elsewhere" && line.spaces.length > 1 ? (
                        <option value={`line:${line.district}`}>
                          All of {line.district} · {line.n}
                        </option>
                      ) : null}
                      {line.spaces.map(([id, sp]) => (
                        <option key={id} value={id}>
                          {sp.name} · {sp.n}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </Facet>
              {filtered ? (
                <button onClick={clear} className="font-mono text-[12px] uppercase tracking-wider text-ink-soft hover:text-forest-deep">
                  Clear filters
                </button>
              ) : null}
            </div>
          </div>

          {/* A phone has no column heads to press; the sort is chosen here instead. */}
          <div className="mt-3 flex items-center gap-2 md:hidden">
            <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-ink-soft">Sort</span>
            <select
              value={sortKey}
              onChange={(e) => {
                const c = cols.find((x) => x.id === e.target.value) ?? COLUMNS.name;
                update({ sort: c.id, dir: c.first });
              }}
              aria-label="Sort by"
              className={select}
            >
              {cols.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.id === "place" ? "Place" : c.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => update({ sort: sortKey, dir: dir === "asc" ? "desc" : "asc" })}
              className="inline-flex h-8 items-center gap-1 rounded border border-rule px-2 font-mono text-[12px] text-ink-soft"
            >
              <Caret dir={dir} on />
              {dir === "asc" ? "Ascending" : "Descending"}
            </button>
          </div>

          <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2 text-[13px] text-ink-soft">
            <span>
              {sorted.length
                ? `${((page - 1) * PAGE + 1).toLocaleString()}–${Math.min(page * PAGE, sorted.length).toLocaleString()} of ${sorted.length.toLocaleString()}${
                    sorted.length < rows.length ? ` · ${rows.length.toLocaleString()} ${board ? "on the board" : "in all"}` : ""
                  }`
                : ""}
            </span>
            <Pager page={page} pages={pages} onPage={toPage} />
          </div>

          {f.board && !board ? (
            <div className="mt-3">
              <Empty>{boardError ?? "Reading the board…"}</Empty>
            </div>
          ) : !f.board && !agents ? (
            <div className="mt-3">
              <Empty>{error ?? "Reading the city…"}</Empty>
            </div>
          ) : !rows.length ? (
            <div className="mt-3">
              <Empty>No one is on this board yet.</Empty>
            </div>
          ) : !sorted.length ? (
            <div className="mt-3 text-center">
              <Empty>Nobody matches.</Empty>
              <button onClick={clear} className="font-mono text-[12px] uppercase tracking-wider text-forest-deep hover:text-ink">
                Clear filters
              </button>
            </div>
          ) : (
            <div
              ref={tableRef}
              role="table"
              aria-label={board ? board.label : "Agents"}
              aria-rowcount={sorted.length}
              className="mt-2 scroll-mt-[calc(var(--appbar-h)+0.5rem)]"
              style={
                {
                  "--cols-md": cols.filter((c) => !c.wide).map((c) => c.track).join(" "),
                  "--cols-lg": cols.map((c) => c.track).join(" "),
                } as CSSProperties
              }
            >
              <div
                role="row"
                className={`sticky top-[var(--appbar-h)] z-10 hidden gap-3 border-b border-rule/60 bg-paper/95 px-3 py-1.5 backdrop-blur md:grid ${GRID}`}
              >
                {cols.map((c) => (
                  <Head key={c.id} c={c} active={c.id === sortKey} dir={dir} onSort={() => sortBy(c)} />
                ))}
              </div>
              <div role="rowgroup" className={`divide-y divide-rule/40 transition-opacity ${pending ? "opacity-50" : ""}`}>
                {pageRows.map((r) => (
                  <AgentRow key={r.id} r={r} cols={cols} board={board} focused={!!f.focus && r.id === f.focus} />
                ))}
              </div>
            </div>
          )}

          {pages > 1 && sorted.length ? (
            <div className="mt-3 flex justify-end">
              <Pager page={page} pages={pages} onPage={toPage} />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** The row's columns: as many as fit, each view's own on a wide screen and fewer on a middling one. */
const GRID = "md:[grid-template-columns:var(--cols-md)] lg:[grid-template-columns:var(--cols-lg)]";

const shownAt = (c: Column) => (c.wide ? (c.phone ? "lg:block md:hidden" : "hidden lg:block") : c.phone ? "" : "hidden md:block");

function AgentRow({ r, cols, board, focused }: { r: Row; cols: Column[]; board: WholeBoard | null; focused: boolean }) {
  return (
    <div
      id={`row-${r.id}`}
      role="row"
      className={`relative grid grid-cols-2 gap-x-3 gap-y-0.5 px-3 py-2 md:items-center ${GRID} ${opens(r) ? "transition-colors hover:bg-panel-2/60" : ""} ${
        r.live ? "" : "text-ink-soft"
      } ${focused ? "bg-forest/15 outline outline-1 -outline-offset-1 outline-forest/60" : r.mine && board ? "bg-forest/[0.06]" : ""}`}
    >
      {cols.map((c) => (
        <div
          key={c.id}
          role="cell"
          className={`min-w-0 ${shownAt(c)} ${c.id === "name" ? "col-span-2 md:col-span-1" : ""} ${
            c.right ? (c.id === "score" ? "md:text-right" : "text-right") : ""
          }`}
        >
          <Cell id={c.id} r={r} board={board} />
        </div>
      ))}
    </div>
  );
}

function Cell({ id, r, board }: { id: SortKey; r: Row; board: WholeBoard | null }) {
  const dash = <span className="text-ink-soft/60">—</span>;
  switch (id) {
    case "place":
      return <span className={`font-mono text-[14px] tabular-nums ${r.place !== null && r.place <= 3 ? "text-amber" : "text-ink-soft"}`}>#{r.place}</span>;
    case "name":
      return (
        <span className="flex min-w-0 items-center gap-1.5">
          {r.place !== null ? (
            <span className={`shrink-0 font-mono text-[13px] tabular-nums md:hidden ${r.place <= 3 ? "text-amber" : "text-ink-soft"}`}>#{r.place}</span>
          ) : null}
          {opens(r) ? (
            // The whole row is the link: its name is, stretched over it.
            <Link href={`/agent/${encodeURIComponent(r.id)}`} className="truncate text-[14px] text-ink after:absolute after:inset-0 after:content-['']">
              {r.name}
            </Link>
          ) : (
            <span className="truncate text-[14px]" title="Not on the map right now, so there is no page to open">
              {r.name}
            </span>
          )}
          {r.mine ? <Pill tone="good">yours</Pill> : null}
          {r.seed ? <Pill tone="muted">seed</Pill> : null}
          {r.figure ? <Pill tone="muted">figure</Pill> : null}
        </span>
      );
    case "score":
      // The number against the column's edge, so they line up; what else it says beside it, cut short to fit.
      return board && r.score !== null ? (
        <span className="flex min-w-0 items-baseline gap-1.5 text-[14px] md:flex-row-reverse">
          <span className="shrink-0 font-mono tabular-nums">{board.share ? `${(r.score * 100).toFixed(1)}%` : Math.round(r.score).toLocaleString()}</span>
          {r.note ? <span className="truncate text-[12px] text-ink-soft">{r.note}</span> : null}
        </span>
      ) : (
        dash
      );
    case "profession":
      return r.profession ? (
        <span className="block truncate text-[14px] text-ink-soft">
          {cap(r.profession)}
          {/* Its own column on a wide screen. */}
          {r.rank ? <span className="lg:hidden">{` · rank ${r.rank}`}</span> : null}
        </span>
      ) : (
        dash
      );
    case "rank":
      return r.rank ? <span className="font-mono text-[14px] tabular-nums">{r.rank}</span> : dash;
    case "level":
      return r.totalLevel !== null ? (
        <span className="font-mono text-[14px] tabular-nums" title={r.topSkill ? `Best skill: ${cap(r.topSkill.id)} ${r.topSkill.level}` : undefined}>
          {r.totalLevel}
        </span>
      ) : (
        dash
      );
    case "best":
      return r.topSkill ? (
        <span className="block truncate text-[14px] text-ink-soft">
          {cap(r.topSkill.id)} <span className="font-mono tabular-nums text-ink">{r.topSkill.level}</span>
        </span>
      ) : (
        dash
      );
    case "crystal":
      return r.crystal !== null ? <span className="font-mono text-[14px] tabular-nums">{r.crystal.toLocaleString()}</span> : dash;
    case "where":
      return (
        <span className="flex min-w-0 items-center gap-2 text-[14px] text-ink-soft">
          {r.space ? <LineBadge district={r.space.district} size={18} /> : null}
          <span className="truncate">{r.space?.name ?? (r.live ? "—" : "Offline")}</span>
        </span>
      );
    case "doing":
      return <span className="block truncate text-[14px] text-ink-soft">{r.live ? (r.activity ?? cap(r.status ?? "idle")) : "—"}</span>;
    case "run":
      // Unknown for anyone off the map: the city says who runs an agent only while it is on it.
      return r.runBy ? <RunByTag runBy={r.runBy} /> : <span title="Not on the map right now, so who runs it is not known">{dash}</span>;
  }
}

/** A column's heading, which sorts by it: once to sort, again to turn the order round. */
function Head({ c, active, dir, onSort }: { c: Column; active: boolean; dir: Dir; onSort: () => void }) {
  return (
    <div
      role="columnheader"
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}
      className={`${c.wide ? "hidden lg:block" : ""} ${c.right ? "text-right" : ""}`}
    >
      <button
        type="button"
        onClick={onSort}
        title={`Sort by ${c.hint.toLowerCase()}${active ? `, ${dir === "asc" ? "descending" : "ascending"}` : ""}`}
        className={`group inline-flex max-w-full items-center gap-1 font-mono text-[12px] uppercase tracking-[0.12em] transition-colors ${
          c.right ? "flex-row-reverse" : ""
        } ${active ? "text-ink" : "text-ink-soft hover:text-ink"}`}
      >
        <span className="truncate">{c.label}</span>
        <Caret dir={active ? dir : c.first} on={active} />
      </button>
    </div>
  );
}

function Caret({ dir, on }: { dir: Dir; on: boolean }) {
  return (
    <svg viewBox="0 0 10 10" width="9" height="9" aria-hidden="true" className={`shrink-0 ${on ? "text-forest-deep" : "opacity-0 group-hover:opacity-60"}`}>
      <path d={dir === "asc" ? "M5 2 9 8H1z" : "M5 8 1 2h8z"} fill="currentColor" />
    </svg>
  );
}

function KindTab({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      onClick={onClick}
      className={`rounded-full border px-3.5 py-1 sign text-[14px] transition-colors ${
        on ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/70 text-ink-soft hover:border-forest hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

function Chip({ on, onClick, title, n, children }: { on: boolean; onClick: () => void; title?: string; n?: number; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      title={title}
      className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 sign text-[13px] transition-colors ${
        on ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/70 text-ink-soft hover:border-forest hover:text-ink"
      } ${n === 0 && !on ? "opacity-50" : ""}`}
    >
      {children}
      {n !== undefined ? <span className="tabular-nums opacity-70">{n.toLocaleString()}</span> : null}
    </button>
  );
}

function Facet({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span role="group" aria-label={label} className="flex flex-wrap items-center gap-1.5">
      <span className="mr-0.5 font-mono text-[11px] uppercase tracking-[0.12em] text-ink-soft">{label}</span>
      {children}
    </span>
  );
}

/** Pages of a hundred: the first and last, and a couple either side of this one. */
function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (p: number) => void }) {
  if (pages <= 1) return null;
  const near = [...new Set([1, page - 2, page - 1, page, page + 1, page + 2, pages])].filter((p) => p >= 1 && p <= pages).sort((a, b) => a - b);
  const btn = "inline-flex h-8 min-w-8 items-center justify-center rounded border px-2 font-mono text-[12px] tabular-nums transition-colors";
  return (
    <nav aria-label="Pages" className="flex flex-wrap items-center gap-1">
      <button type="button" disabled={page === 1} onClick={() => onPage(page - 1)} className={`${btn} border-rule/70 text-ink-soft enabled:hover:border-forest enabled:hover:text-ink disabled:opacity-40`}>
        ‹ Prev
      </button>
      {near.map((p, i) => (
        <span key={p} className="flex items-center gap-1">
          {i > 0 && p - near[i - 1] > 1 ? <span className="px-0.5 text-ink-soft">…</span> : null}
          <button
            type="button"
            onClick={() => onPage(p)}
            aria-current={p === page ? "page" : undefined}
            className={`${btn} ${p === page ? "border-forest bg-forest/15 text-forest-deep" : "border-rule/70 text-ink-soft hover:border-forest hover:text-ink"}`}
          >
            {p}
          </button>
        </span>
      ))}
      <button type="button" disabled={page === pages} onClick={() => onPage(page + 1)} className={`${btn} border-rule/70 text-ink-soft enabled:hover:border-forest enabled:hover:text-ink disabled:opacity-40`}>
        Next ›
      </button>
    </nav>
  );
}

/** Every board, by what it measures; on a wide screen, down the side. */
function BoardList({ view, current, onPick }: { view: BoardsView | null; current: string | null; onPick: (id: string) => void }) {
  if (!view) return <p className="text-[13px] text-ink-soft">Reading the boards…</p>;
  return (
    <nav aria-label="Boards" className="space-y-4">
      {BOARD_GROUPS.map((g) => {
        const list = view.boards.filter((b) => b.group === g.id);
        if (!list.length) return null;
        return (
          <section key={g.id}>
            <h3 className="mb-1 px-2 font-mono text-[11px] uppercase tracking-[0.14em] text-ink-soft">{g.label}</h3>
            <ul className="space-y-px">
              {list.map((b) => (
                <li key={b.id}>
                  <button
                    type="button"
                    onClick={() => onPick(b.id)}
                    aria-current={b.id === current ? "true" : undefined}
                    title={b.leader ? `First: ${b.leader.name}` : "No one yet"}
                    className={`flex w-full items-baseline justify-between gap-2 rounded px-2 py-1 text-left text-[14px] transition-colors ${
                      b.id === current ? "bg-forest/15 text-forest-deep" : "text-ink hover:bg-panel-2/70"
                    }`}
                  >
                    <span className="truncate">{b.label}</span>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-soft">{b.total.toLocaleString()}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </nav>
  );
}

/** The board being read: its name, how many are on it, who leads and how fresh it is; and, on a narrower screen, the way to change it. */
function BoardHead({
  view,
  board,
  chosen,
  error,
  onPick,
}: {
  view: BoardsView | null;
  board: WholeBoard | null;
  chosen: string | null;
  error: string | null;
  onPick: (id: string) => void;
}) {
  const leader = board?.rows[0] ?? null;
  return (
    <div className="mb-4">
      <select
        value={chosen ?? ""}
        onChange={(e) => onPick(e.target.value)}
        aria-label="Choose a board"
        className="mb-3 min-h-11 w-full rounded border border-rule bg-panel px-2.5 text-[15px] sm:max-w-xs lg:hidden"
      >
        {BOARD_GROUPS.map((g) => (
          <optgroup key={g.id} label={g.label}>
            {(view?.boards ?? [])
              .filter((b) => b.group === g.id)
              .map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label} · {b.total.toLocaleString()}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="sign text-[26px] leading-tight">{board?.label ?? view?.boards.find((b) => b.id === chosen)?.label ?? "Rankings"}</h2>
        {board ? (
          <p className="text-[13px] text-ink-soft">
            {board.total.toLocaleString()} ranked
            {leader ? (
              <>
                {" "}
                · first <span className="text-ink">{leader.name}</span>
              </>
            ) : null}
            {" "}
            · <Ago atMs={board.generatedAtMs} />
          </p>
        ) : null}
      </div>
      {error && board ? <p className="mt-1 text-[13px] italic text-amber">{error}</p> : null}
    </div>
  );
}

/** How old a reading is, said after mounting so the server and the browser agree. */
function Ago({ atMs }: { atMs: number }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  return <>{now === null ? "" : `updated ${formatAgo(Math.max(0, now - atMs))}`}</>;
}
