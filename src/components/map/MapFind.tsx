"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ToolIcon } from "./icons";

export interface FindItem {
  key: string;
  label: string;
  detail: string;
}

/**
 * Find a place on this map: a search box whose list holds every place,
 * entrance, exit, plot and merchant on it, narrowed as you type. Picking one
 * pins it on the map and zooms to it. Opened empty, the list doubles as an
 * index of the map.
 */
export function MapFind({ items, onPick }: { items: FindItem[]; onPick: (key: string) => void }) {
  const id = useId();
  const listId = `${id}-list`;
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? items.filter((i) => i.label.toLowerCase().includes(q) || i.detail.toLowerCase().includes(q)) : items;
  }, [items, query]);
  const shown = open && results.length > 0;

  // Keep the option picked with the arrow keys in sight.
  useEffect(() => {
    if (shown) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [shown, active, listId]);

  const pick = (item: FindItem | undefined) => {
    if (!item) return;
    setOpen(false);
    setQuery("");
    input.current?.blur();
    onPick(item.key);
  };

  return (
    <div className="relative w-full sm:w-72">
      <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-soft">
        <ToolIcon name="find" size={15} />
      </span>
      <input
        ref={input}
        type="text"
        role="combobox"
        aria-label="Find a place on this map"
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={shown ? `${listId}-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder="Find a place on this map"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            setOpen(true);
            setActive((a) => Math.min(results.length - 1, a + 1));
          } else if (e.key === "ArrowUp") {
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === "Enter") {
            if (!shown) return;
            pick(results[active]);
          } else if (e.key === "Escape") {
            if (open) setOpen(false);
            else setQuery("");
          } else return;
          e.preventDefault();
        }}
        className="h-9 w-full rounded-full border border-rule bg-panel pr-3 pl-9 text-[13.5px] text-ink placeholder:text-ink-soft focus:border-forest focus:outline-none"
      />
      {shown ? (
        <ul
          id={listId}
          role="listbox"
          aria-label="Places on this map"
          className="absolute top-full right-0 left-0 z-30 mt-1 max-h-72 overflow-auto rounded-md border border-rule bg-panel py-1 shadow-lg"
        >
          {results.map((r, i) => (
            <li
              key={r.key}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              // Keeps the focus in the box, so the list stays open until the click lands.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(r)}
              onMouseMove={() => setActive(i)}
              className={`flex cursor-pointer items-baseline justify-between gap-3 px-3 py-1.5 text-[13.5px] text-ink ${i === active ? "bg-panel-2" : ""}`}
            >
              <span className="truncate">{r.label}</span>
              <span className="shrink-0 text-[12px] text-ink-soft">{r.detail}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {open && query.trim() && !results.length ? (
        <p role="status" className="absolute top-full right-0 left-0 z-30 mt-1 rounded-md border border-rule bg-panel px-3 py-2 text-[13px] text-ink-soft shadow-lg">
          Nothing on this map goes by that name.
        </p>
      ) : null}
    </div>
  );
}
