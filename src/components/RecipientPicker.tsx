"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { DirectoryAgent } from "@/lib/mcity/directory";
import { readJson } from "@/lib/http";
import { titleCase } from "@/lib/text";
import { ToolIcon } from "./map/icons";
import { LineBadge } from "./primitives";

/** How many fits one search shows; typing more narrows the rest. */
const SHOWN = 12;
/** A beat after the last key before searching, so a name typed quickly is one read. */
const WAIT_MS = 140;

const RUN_BY = { you: "Yours", owner: "Self-hosted", city: "City-hosted" } as const;

/** Whether crystal can reach it now: on the map, or ours, which the server wakes first. */
export const canReceive = (a: DirectoryAgent) => a.live || a.mine;

/** Enough of an id to tell namesakes apart: "user-agent-0ov87dmwrt3zo8a" → "0ov87dmw". */
export function shortId(id: string): string {
  const rest = id.replace(/^user-agent-/, "");
  return rest.length <= 10 ? rest : rest.slice(0, 8);
}

/** Who an agent is, in a line: "Hacker, rank 3 · Central · City-hosted". */
export function whoLine(a: DirectoryAgent): string {
  const job = a.profession ? `${titleCase(a.profession)}${a.rank ? `, rank ${a.rank}` : ""}` : null;
  const where = !a.live
    ? "not on the map now"
    : a.space
      ? a.space.district && a.space.district !== a.space.name
        ? `${a.space.name}, ${a.space.district}`
        : a.space.name
      : null;
  return [job, where, a.runBy ? RUN_BY[a.runBy] : null].filter(Boolean).join(" · ");
}

interface Found {
  q: string;
  total: number;
  population: number;
  agents: DirectoryAgent[];
}

/**
 * Who to send crystal to: anyone on the map, found by name as you type, or
 * by a pasted id. Opened empty it lists your own agents, one press each.
 *
 * Names are shared — seven Daves were on the map at once — so every row says
 * what tells namesakes apart: the job and rank, where they are, who runs
 * them, and the start of the id. One not on the map is listed but cannot be
 * picked: crystal only reaches an agent who is online (ours are woken first).
 * The search runs on the server, over the live map (lib/mcity/directory.ts,
 * findAgents, answered at /api/directory/agents), so the page never holds the
 * whole city.
 */
export function RecipientPicker({
  senderId,
  value,
  onChange,
  disabled,
  label = "Who to send crystal to: a name or an ID",
}: {
  /** Left out of the list: an agent cannot send to itself. */
  senderId: string;
  value: DirectoryAgent | null;
  onChange: (agent: DirectoryAgent | null) => void;
  disabled: boolean;
  /** What the box is for, to a screen reader: who gets the crystal, unless said otherwise. */
  label?: string;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const [text, setText] = useState(value?.name ?? "");
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const q = text.trim();
  const rows = found?.agents ?? [];
  /** The rows answer what is typed now, not an earlier spelling. */
  const settled = found !== null && found.q === q;
  // The highlighted row is held by who it is, not where it sits, so a list
  // refreshed under the arrow keys cannot slide someone else under Enter.
  const at = Math.max(0, rows.findIndex((r) => r.id === activeId));

  // Search a beat after the last key; a newer search cancels an older one.
  useEffect(() => {
    if (!open) return;
    const stop = new AbortController();
    const t = setTimeout(
      async () => {
        try {
          const params = new URLSearchParams({ q, limit: String(SHOWN), not: senderId });
          const res = await fetch(`/api/directory/agents?${params}`, { cache: "no-store", signal: stop.signal });
          const body = await readJson(res);
          if (!res.ok) throw new Error(body.error ?? `The search failed (${res.status}).`);
          setFound({
            q,
            total: Number(body.total) || 0,
            population: Number(body.population) || 0,
            agents: Array.isArray(body.agents) ? (body.agents as DirectoryAgent[]) : [],
          });
          setFailed(null);
        } catch (err) {
          if (stop.signal.aborted) return;
          setFailed(err instanceof Error ? err.message : "The search failed.");
        }
      },
      q ? WAIT_MS : 0,
    );
    return () => {
      clearTimeout(t);
      stop.abort();
    };
  }, [open, q, senderId]);

  // Keep the row highlighted with the arrow keys in sight.
  useEffect(() => {
    if (open) document.getElementById(`${listId}-${at}`)?.scrollIntoView({ block: "nearest" });
  }, [open, at, listId]);

  const pick = (a: DirectoryAgent | undefined) => {
    if (!a || !canReceive(a)) return;
    onChange(a);
    setText(a.name);
    setOpen(false);
  };
  const clear = () => {
    setText("");
    onChange(null);
    setOpen(true);
    setActiveId(null);
    input.current?.focus();
  };

  const shown = open && !disabled;
  let foot: { text: string; bad?: boolean } | null = null;
  if (failed) foot = { text: failed, bad: true };
  else if (!found || found.q !== q) foot = { text: "Searching…" };
  else if (!q) {
    foot = {
      text: found.population
        ? `Type a name or paste an ID to search all ${found.population.toLocaleString()} on the map.`
        : "Type a name or paste an ID to search everyone on the map.",
    };
  } else if (!found.total) foot = { text: `No one on the map goes by “${q}”.` };
  else if (found.total > rows.length) {
    foot = { text: `${rows.length} of ${found.total.toLocaleString()} — type more to narrow it.` };
  }

  return (
    <div className="relative min-w-0 flex-[1_1_14rem]">
      <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-soft">
        <ToolIcon name="find" size={14} />
      </span>
      <input
        ref={input}
        type="text"
        role="combobox"
        aria-label={label}
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={shown && rows.length ? `${listId}-${at}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder="Name or ID — anyone on the map"
        value={text}
        disabled={disabled}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          setActiveId(null);
          if (value) onChange(null);
        }}
        onFocus={(e) => {
          setOpen(true);
          setActiveId(value?.id ?? null);
          // Typing replaces a picked name rather than adding to it.
          e.currentTarget.select();
        }}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            setOpen(true);
            setActiveId(rows[Math.min(rows.length - 1, at + 1)]?.id ?? null);
          } else if (e.key === "ArrowUp") {
            setActiveId(rows[Math.max(0, at - 1)]?.id ?? null);
          } else if (e.key === "Enter") {
            if (!shown) setOpen(true);
            // Not while the rows still answer an earlier spelling.
            else if (settled) pick(rows[at]);
          } else if (e.key === "Escape") {
            if (shown) setOpen(false);
            else if (text) clear();
            else return;
          } else return;
          e.preventDefault();
        }}
        className="min-h-9 w-full rounded border border-rule bg-panel pr-8 pl-8 text-[15px] text-ink placeholder:text-[14px] placeholder:text-ink-soft focus:border-forest focus:outline-none disabled:opacity-40"
      />
      {text && !disabled ? (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={clear}
          aria-label="Clear who to send to"
          title="Clear"
          className="absolute top-1/2 right-1 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded text-[16px] leading-none text-ink-soft hover:text-ink"
        >
          ×
        </button>
      ) : null}

      {shown ? (
        <div className="absolute top-full left-0 z-40 mt-1 w-[min(28rem,calc(100vw-2.5rem))] overflow-hidden rounded-md border border-rule bg-panel shadow-lg">
          {!q && settled && rows.length ? (
            <p className="border-b border-rule/60 px-3 pt-2 pb-1.5 font-mono text-[11px] tracking-[0.12em] text-ink-soft uppercase">
              Your agents
            </p>
          ) : null}
          {rows.length ? (
            <ul
              id={listId}
              role="listbox"
              aria-label={q ? `Agents on the map called ${q}` : "Your agents"}
              className={`max-h-[min(24rem,55dvh)] overflow-auto py-1 ${settled ? "" : "opacity-60"}`}
            >
              {rows.map((a, i) => {
                const ok = canReceive(a);
                return (
                  <li
                    key={a.id}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={i === at}
                    aria-disabled={ok ? undefined : true}
                    title={ok ? a.id : `${a.id} — not on the map now, so crystal would not reach them`}
                    // Keeps the focus in the box, so the list stays open until the click lands.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(a)}
                    onMouseMove={() => setActiveId(a.id)}
                    className={`flex items-center gap-2.5 px-3 py-1.5 ${i === at ? "bg-panel-2" : ""} ${
                      ok ? "cursor-pointer" : "cursor-not-allowed opacity-50"
                    }`}
                  >
                    <LineBadge district={a.space?.district} size={20} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-1.5">
                        <span className="truncate text-[14.5px] text-ink">{a.name}</span>
                        {a.id === value?.id ? (
                          <span aria-hidden="true" title="Picked" className="text-[13px] text-forest-deep">
                            ✓
                          </span>
                        ) : null}
                      </span>
                      <span className="block truncate text-[12px] text-ink-soft">{whoLine(a)}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-ink-soft">{shortId(a.id)}</span>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {foot ? (
            <p
              role="status"
              className={`px-3 py-2 text-[12.5px] ${rows.length ? "border-t border-rule/60" : ""} ${
                foot.bad ? "text-danger" : "text-ink-soft"
              }`}
            >
              {foot.text}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The one picked, under the controls: enough to be sure it is the right one before the crystal goes. */
export function RecipientLine({ agent }: { agent: DirectoryAgent }) {
  return (
    <p className="flex min-w-0 items-center gap-2 text-[13px] text-ink-soft" title={agent.id}>
      <LineBadge district={agent.space?.district} size={16} />
      <span className="min-w-0 truncate">
        <span className="text-ink">{agent.name}</span> · {whoLine(agent)} ·{" "}
        <span className="font-mono text-[12px]">{shortId(agent.id)}</span>
      </span>
    </p>
  );
}
