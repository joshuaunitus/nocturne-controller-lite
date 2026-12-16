"use client";

import { useSyncExternalStore } from "react";
import { THEME_KEY } from "@/lib/theme";

export type Theme = "light" | "dark";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function subscribe(onChange: () => void) {
  const media = window.matchMedia(DARK_QUERY);
  media.addEventListener("change", onChange);
  // The toggle writes an attribute rather than React state, so anything else
  // that cares — the map's canvas — hears about it the same way.
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => {
    media.removeEventListener("change", onChange);
    observer.disconnect();
  };
}

function current(): Theme {
  const explicit = document.documentElement.getAttribute("data-theme");
  if (explicit === "dark" || explicit === "light") return explicit;
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

/**
 * The theme actually on screen: the saved choice, or the system's when there
 * is none. Null during server render, where neither is knowable.
 */
export function useEffectiveTheme(): Theme | null {
  return useSyncExternalStore(subscribe, current, () => null);
}

/** `compact` sizes it for the top bar; on its own it keeps a full touch target. */
export function ThemeToggle({ compact = false }: { compact?: boolean } = {}) {
  const theme = useEffectiveTheme();
  const next: Theme = theme === "dark" ? "light" : "dark";
  const label = theme ? `Switch to ${next} mode` : "Switch theme";

  return (
    <button
      type="button"
      onClick={() => {
        document.documentElement.setAttribute("data-theme", next);
        try {
          localStorage.setItem(THEME_KEY, next);
        } catch {
          // Private windows can refuse storage; the switch still applies now.
        }
      }}
      aria-label={label}
      title={label}
      className={`flex shrink-0 items-center justify-center rounded border border-rule text-ink-soft hover:border-forest hover:text-ink ${
        compact ? "h-10 w-10" : "min-h-11 w-11"
      }`}
    >
      {/* The icon is the destination, not the current state: a sun in the dark
          means "switch to light", which is what the words used to say. Before
          the theme is known the box is held open so nothing jumps. */}
      {theme === null ? (
        <span className="block h-[18px] w-[18px]" />
      ) : theme === "dark" ? (
        <SunIcon />
      ) : (
        <MoonIcon />
      )}
    </button>
  );
}

function SunIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="4.2" />
      <path d="M12 2.4v2.4M12 19.2v2.4M2.4 12h2.4M19.2 12h2.4M5.2 5.2l1.7 1.7M17.1 17.1l1.7 1.7M18.8 5.2l-1.7 1.7M6.9 17.1l-1.7 1.7" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20.5 14.3A8.6 8.6 0 0 1 9.7 3.5a8.6 8.6 0 1 0 10.8 10.8Z" />
    </svg>
  );
}
