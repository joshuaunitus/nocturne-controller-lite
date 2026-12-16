"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { WorldAlert } from "@/lib/mcity/worldwatch";
import { formatAgo } from "@/lib/mcity/time";
import { readJson } from "@/lib/http";

interface Watch {
  alerts: WorldAlert[];
  unread: number;
  version: string | null;
  sinceMs: number | null;
  spaces: number;
}

const POLL_MS = 60_000;
const ICON: Record<WorldAlert["kind"], string> = {
  space: "◆",
  area: "▢",
  route: "→",
  enemy: "✶",
  sighting: "!",
  gone: "×",
};

/**
 * The city watch, as a pill: amber when something new has turned up — a
 * district, an area, a way in, an enemy, or enemies alive somewhere new —
 * and quiet otherwise. Opens to the list; opening marks it all seen.
 */
export function CityWatch() {
  const [watch, setWatch] = useState<Watch | null>(null);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement | null>(null);

  const load = useCallback(async () => {
    if (document.hidden) return;
    try {
      const res = await fetch("/api/world-watch", { cache: "no-store" });
      if (res.ok) setWatch((await readJson(res)) as Watch);
    } catch {
      // The next look will do.
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), POLL_MS);
    // Back on the page: look now rather than at the next minute.
    const shown = () => void load();
    document.addEventListener("visibilitychange", shown);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const unread = watch?.unread ?? 0;
  const toggle = async () => {
    const opening = !open;
    setOpen(opening);
    // Seen once looked at; the dots stay up while it is open.
    if (opening && unread) {
      await fetch("/api/world-watch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "read" }),
      }).catch(() => null);
    }
  };
  const close = () => {
    setOpen(false);
    void load();
  };

  return (
    <span ref={box} className="relative flex shrink-0 items-center">
      {/* Named as the wide bar shows it, at every width: on a narrow one the
          words are hidden and only the count is left, which alone named it "3". */}
      <button
        onClick={() => (open ? close() : void toggle())}
        aria-expanded={open}
        aria-label={unread ? `New in the city · ${unread}` : "City watch"}
        title="New districts, areas, ways in and enemies, as the game adds them"
        className={`sign flex h-10 items-center gap-1.5 rounded border px-2.5 text-[13px] transition-colors ${
          unread
            ? "border-forest bg-forest text-paper"
            : "border-rule text-ink-soft hover:border-forest hover:text-ink"
        }`}
      >
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
        <span className="hidden md:inline">{unread ? `New in the city · ${unread}` : "City watch"}</span>
        {unread ? <span className="md:hidden">{unread}</span> : null}
      </button>
      {open ? (
        <div className="absolute right-0 top-full z-40 mt-2 w-80 rounded-md border border-rule bg-panel px-4 py-3 text-left shadow-[0_12px_40px_rgba(0,0,0,0.35)]">
          <div className="flex items-baseline justify-between gap-2">
            <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-ink-soft">City watch</p>
            <button onClick={close} className="font-mono text-[10px] uppercase tracking-wider text-ink-soft hover:text-ink">
              Close
            </button>
          </div>
          <p className="mt-1 text-[11px] text-ink-soft">
            {watch?.version
              ? `Watching ${watch.spaces} spaces${
                  watch.sinceMs ? ` since ${new Date(watch.sinceMs).toLocaleDateString([], { day: "numeric", month: "short" })}` : ""
                }, and every enemy on the live feed.`
              : "Taking stock of the city…"}
          </p>
          {watch?.alerts.length ? (
            <ul className="mt-2 max-h-80 space-y-2 overflow-y-auto">
              {watch.alerts.map((a, i) => (
                <li key={a.id} className="flex gap-2">
                  <span
                    aria-hidden="true"
                    className={`mt-0.5 w-3 shrink-0 text-center text-[11px] ${i < unread ? "text-amber" : "text-ink-soft"}`}
                  >
                    {ICON[a.kind]}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className={`text-[12px] ${i < unread ? "font-medium" : ""}`}>{a.title}</span>
                      <span className="shrink-0 font-mono text-[9px] text-ink-soft">{formatAgo(Date.now() - a.atMs)}</span>
                    </span>
                    <span className="block text-[11px] leading-snug text-ink-soft">{a.detail}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-[12px] italic text-ink-soft">Nothing new yet.</p>
          )}
        </div>
      ) : null}
    </span>
  );
}
