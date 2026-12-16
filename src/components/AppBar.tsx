"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CityWatch } from "./CityWatch";
import { ThemeToggle } from "./ThemeToggle";

/**
 * The bar across the very top of every page: where you are, and the way to
 * everywhere else. Agents is home — our own, a card each — and an agent's own
 * page belongs to it too (each with its Map tab, where agents are moved, alone
 * or together). After it the Directory: everyone in the city, and the rankings.
 * What the whole app shares lives at its right: the city watch, the keys and
 * the theme. It stands down on the sign-in page, which has nowhere to go yet.
 *
 * It fits rather than scrolls: on a phone the tabs run tighter and smaller,
 * and the wordmark waits for a wide window, with the NC disc alone standing for
 * it in between — so both tabs show whole from 360 px up.
 * The tab strip can still scroll sideways, for anything narrower than that.
 */
const TABS = [
  { href: "/agents", label: "Agents", on: (p: string) => p === "/" || p.startsWith("/agents") || p.startsWith("/agent/") },
  { href: "/directory", label: "Directory", on: (p: string) => p.startsWith("/directory") },
] as const;

/**
 * A tab's lettering and its underline. Its focus ring is drawn inside it: the strip clips
 * whatever falls outside its edges, and the browser's own ring falls there.
 */
const TAB =
  "sign flex shrink-0 items-center gap-1.5 border-b-[3px] px-1 pt-[3px] text-[14px] tracking-[0.06em] transition-colors sm:px-3 sm:text-[15px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-forest";

export function AppBar() {
  const path = usePathname() ?? "/";
  if (path.startsWith("/login")) return null;
  const onKeys = path.startsWith("/keys");

  return (
    <header className="sticky top-0 z-30 h-[var(--appbar-h)] border-b border-rule/70 bg-paper/95 backdrop-blur">
      <div className="flex h-full items-center gap-2 px-3 sm:gap-6 sm:px-6">
        <Link href="/agents" className="hidden shrink-0 items-center gap-2.5 sm:flex" aria-label="Nocturne Controller Lite — our agents">
          <span aria-hidden="true" className="flex h-[30px] w-[30px] items-center justify-center rounded-full bg-[#f2b134] font-cond text-[14px] font-bold text-[#0f1216]">
            NC
          </span>
          <span className="sign hidden text-[19px] leading-none tracking-[0.04em] text-ink lg:inline">Nocturne</span>
          <span className="hidden font-mono text-[10px] uppercase tracking-[0.16em] text-ink-soft lg:inline">Controller Lite</span>
        </Link>
        <nav aria-label="Sections" className="no-scrollbar flex h-full min-w-0 flex-1 items-stretch gap-0.5 overflow-x-auto overflow-y-hidden">
          {TABS.map((t) => {
            const on = t.on(path);
            return (
              <Link
                key={t.href}
                href={t.href}
                aria-current={on ? "page" : undefined}
                className={`${TAB} ${on ? "border-forest text-ink" : "border-transparent text-ink-soft hover:text-ink"}`}
              >
                {t.label}
              </Link>
            );
          })}
        </nav>
        <CityWatch />
        <Link
          href="/keys"
          aria-current={onKeys ? "page" : undefined}
          title="The API keys this server holds"
          className={`sign flex h-10 shrink-0 items-center gap-1.5 rounded border px-2.5 text-[13px] transition-colors ${
            onKeys ? "border-forest text-ink" : "border-rule text-ink-soft hover:border-forest hover:text-ink"
          }`}
        >
          <KeyIcon />
          <span className="hidden sm:inline">Keys</span>
        </Link>
        <ThemeToggle compact />
      </div>
    </header>
  );
}

function KeyIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <circle cx="8" cy="15" r="4" />
      <path d="M11 12l9-9M17 6l3 3M14.5 8.5l2 2" />
    </svg>
  );
}
