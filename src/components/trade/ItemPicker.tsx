"use client";

import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import type { TradeItem } from "@/lib/mcity/agent-trades";
import { SpriteIcon } from "../primitives";
import { categoryLabel, num } from "./bits";

/** Rows one search shows; typing more narrows the rest. */
const SHOWN = 60;

/**
 * An item, picked from a list that shows each one's picture: found by name,
 * id or category as you type, crystal first. Opened empty it lists them all
 * (the bag) or the first few (the whole catalogue). Says how many the agent
 * holds beside each one it has.
 */
export function ItemPicker({
  items,
  value,
  onChange,
  held,
  placeholder,
  label,
  disabled = false,
  inputRef,
  menuClassName = "left-0",
}: {
  items: TradeItem[];
  value: string | null;
  onChange: (id: string | null) => void;
  /** How many of each the agent holds, to say beside it. */
  held?: Map<string, number>;
  placeholder: string;
  /** For a screen reader: what is being picked. */
  label: string;
  disabled?: boolean;
  /** The box itself, for a press elsewhere to put the cursor in it. */
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Where the list opens against the box: its left edge, or (near the right of a row) its right. */
  menuClassName?: string;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const picked = useMemo(() => items.find((i) => i.id === value) ?? null, [items, value]);
  /** What is being typed; null when the box just says the one picked (from here or from outside — a prefill). */
  const [typing, setTyping] = useState<string | null>(null);
  const text = typing ?? picked?.name ?? "";
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const q = text.trim().toLowerCase();
  const searching = open && q !== "" && q !== picked?.name.toLowerCase();
  const rows = useMemo(() => {
    const all = searching
      ? items.filter(
          (i) => i.name.toLowerCase().includes(q) || i.id.includes(q.replace(/\s+/g, "_")) || categoryLabel(i.category).toLowerCase().startsWith(q),
        )
      : items;
    // A name that starts with what is typed before one that only holds it.
    const starts = searching ? all.filter((i) => i.name.toLowerCase().startsWith(q)) : [];
    const rest = searching ? all.filter((i) => !i.name.toLowerCase().startsWith(q)) : all;
    return [...starts, ...rest];
  }, [items, q, searching]);
  const shown = rows.slice(0, SHOWN);
  const cur = Math.min(at, Math.max(0, shown.length - 1));

  useEffect(() => {
    if (open) document.getElementById(`${listId}-${cur}`)?.scrollIntoView({ block: "nearest" });
  }, [open, cur, listId]);

  const pick = (i: TradeItem | undefined) => {
    if (!i) return;
    onChange(i.id);
    setTyping(null);
    setOpen(false);
  };

  return (
    <div className="relative min-w-0 flex-1">
      <span className="pointer-events-none absolute top-1/2 left-2 flex -translate-y-1/2 items-center">
        {picked?.icon ? <SpriteIcon icon={picked.icon} size={20} /> : <span className="h-5 w-5 rounded-sm border border-dashed border-rule" />}
      </span>
      <input
        ref={(el) => {
          input.current = el;
          if (inputRef) inputRef.current = el;
        }}
        type="text"
        role="combobox"
        aria-label={label}
        aria-expanded={open && !disabled}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && shown.length ? `${listId}-${cur}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={text}
        disabled={disabled}
        onChange={(e) => {
          setTyping(e.target.value);
          setOpen(true);
          setAt(0);
          if (value) onChange(null);
        }}
        onFocus={(e) => {
          setOpen(true);
          setAt(Math.max(0, rows.findIndex((r) => r.id === value)));
          e.currentTarget.select();
        }}
        onClick={() => setOpen(true)}
        onBlur={() => {
          setOpen(false);
          // Left typed out in full, or narrowed to one: that one is picked. Otherwise back to the one picked, if any.
          if (typing !== null && !value) {
            const exact = items.find((i) => i.name.toLowerCase() === q);
            const only = rows.length === 1 ? rows[0] : undefined;
            if (exact ?? only) onChange((exact ?? only)!.id);
          }
          setTyping(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            setOpen(true);
            setAt(Math.min(shown.length - 1, cur + 1));
          } else if (e.key === "ArrowUp") {
            setAt(Math.max(0, cur - 1));
          } else if (e.key === "Enter") {
            if (!open) setOpen(true);
            else pick(shown[cur]);
          } else if (e.key === "Escape") {
            if (open) setOpen(false);
            else return;
          } else return;
          e.preventDefault();
        }}
        className="h-9 w-full rounded border border-rule bg-panel pr-2 pl-9 text-[14px] text-ink placeholder:text-[13.5px] placeholder:text-ink-soft/70 focus:border-forest focus:outline-none disabled:opacity-40"
      />
      {open && !disabled ? (
        <div className={`absolute top-full ${menuClassName} z-40 mt-1 w-[min(22rem,calc(100vw-2.5rem))] overflow-hidden rounded-md border border-rule bg-panel shadow-lg`}>
          {shown.length ? (
            <ul id={listId} role="listbox" aria-label={label} className="max-h-[min(20rem,50dvh)] overflow-auto py-1">
              {shown.map((i, n) => {
                const have = held?.get(i.id) ?? 0;
                return (
                  <li
                    key={i.id}
                    id={`${listId}-${n}`}
                    role="option"
                    aria-selected={n === cur}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(i)}
                    onMouseMove={() => setAt(n)}
                    className={`flex cursor-pointer items-center gap-2 px-2.5 py-1 ${n === cur ? "bg-panel-2" : ""}`}
                  >
                    {i.icon ? <SpriteIcon icon={i.icon} size={22} /> : <span className="h-[22px] w-[22px] shrink-0 rounded-sm border border-rule/60" />}
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-1.5">
                        <span className="truncate text-[14px] text-ink">{i.name}</span>
                        {i.id === value ? <span className="text-[12px] text-forest-deep">✓</span> : null}
                      </span>
                      <span className="block truncate text-[11.5px] text-ink-soft">{categoryLabel(i.category)}</span>
                    </span>
                    {have ? <span className="shrink-0 font-mono text-[12px] text-ink-soft tabular-nums">{num(have)}</span> : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
          <p role="status" className={`px-3 py-1.5 text-[12px] text-ink-soft ${shown.length ? "border-t border-rule/60" : ""}`}>
            {!rows.length
              ? `Nothing called “${text.trim()}”.`
              : rows.length > shown.length
                ? `${shown.length} of ${num(rows.length)} — type to narrow it.`
                : `${num(rows.length)} ${rows.length === 1 ? "item" : "items"}`}
          </p>
        </div>
      ) : null}
    </div>
  );
}
