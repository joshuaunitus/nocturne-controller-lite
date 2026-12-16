import type { ReactNode } from "react";

/**
 * Small line icons for the map's tools and layer switches. Each sits beside
 * words that say the same, so they are hidden from screen readers.
 */

export type ToolIconName =
  | "explore"
  | "walk"
  | "draw"
  | "place"
  | "route"
  | "find"
  | "close"
  | "swap"
  | "undo"
  | "done"
  | "target"
  | "hold"
  | "clock";

const TOOL_PATHS: Record<ToolIconName, ReactNode> = {
  explore: <path d="M5.5 3.5l6.2 16.3 2.4-6.6 6.6-2.4z" />,
  walk: (
    <>
      <circle cx="13" cy="4.5" r="2" />
      <path d="M9.5 21l2.2-6.2-2.7-2.6 1.6-4.7 3.4 2.6 3 .9M11.7 14.8l3.3 2.2.5 4M9 8.3L6.5 12" />
    </>
  ),
  draw: (
    <>
      <circle cx="5" cy="18.5" r="2" />
      <circle cx="12" cy="6" r="2" />
      <circle cx="19" cy="15" r="2" />
      <path d="M6.2 16.8L10.8 7.7M13.3 7.6l4.5 5.8" />
    </>
  ),
  place: (
    <>
      <path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11z" />
      <circle cx="12" cy="10" r="2.3" />
    </>
  ),
  route: (
    <>
      <circle cx="5.5" cy="18.5" r="2.5" />
      <circle cx="18.5" cy="5.5" r="2.5" />
      <path d="M8 18.5h6.5a3.25 3.25 0 0 0 0-6.5h-5a3.25 3.25 0 0 1 0-6.5H16" />
    </>
  ),
  find: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="M15.5 15.5l5 5" />
    </>
  ),
  close: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  done: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  swap: (
    <>
      <path d="M4 8h15l-3.5-3.5" />
      <path d="M20 16H5l3.5 3.5" />
    </>
  ),
  undo: (
    <>
      <path d="M8.5 13.5L4 9l4.5-4.5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </>
  ),
  target: (
    <>
      <circle cx="12" cy="12" r="7.5" />
      <circle cx="12" cy="12" r="2.5" />
      <path d="M12 1.5v3.5M12 19v3.5M1.5 12H5M19 12h3.5" />
    </>
  ),
  hold: (
    <>
      <path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11z" />
      <path d="M9.6 8v4.2M14.4 8v4.2" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
};

export function ToolIcon({ name, size = 16 }: { name: ToolIconName; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      {TOOL_PATHS[name]}
    </svg>
  );
}

export type LayerId = "grid" | "labels" | "doors" | "plots" | "resources" | "merchants" | "enemies" | "agents" | "paths";

/** What each layer looks like on the map, drawn small beside its switch. */
export function LayerSwatch({ id }: { id: LayerId }) {
  const body = (() => {
    switch (id) {
      case "grid":
        return <path d="M1 5.5h14M1 10.5h14M5.5 1v14M10.5 1v14" stroke="currentColor" strokeOpacity={0.55} strokeWidth={1.2} />;
      case "labels":
        return (
          <text x="8" y="12" textAnchor="middle" fontSize="11" fontWeight={700} fill="currentColor" className="font-cond">
            A
          </text>
        );
      case "doors":
        return (
          <>
            <circle cx="4.5" cy="8" r="3" fill="#F2B134" />
            <circle cx="11.5" cy="8" r="3.5" fill="currentColor" />
            <path d="M10.6 6.4l1.8 1.6-1.8 1.6" fill="none" stroke="var(--color-panel)" strokeWidth={1.2} strokeLinecap="round" strokeLinejoin="round" />
          </>
        );
      case "resources":
        return (
          <>
            <circle cx="4" cy="10.5" r="2.6" fill="#4CB86E" />
            <circle cx="8" cy="5" r="2.6" fill="#B48AF5" />
            <circle cx="12" cy="10.5" r="2.6" fill="#3AA8E0" />
          </>
        );
      case "merchants":
        return <rect x="3" y="3" width="10" height="10" rx="2.5" fill="none" stroke="#F2B134" strokeWidth={2} />;
      case "enemies":
        return <path d="M8 2l6 6-6 6-6-6z" fill="#d03b3b" />;
      case "plots":
        return <rect x="2" y="2" width="12" height="12" fill="#F2B134" fillOpacity={0.2} stroke="#F2B134" strokeWidth={1.4} strokeDasharray="3 2" />;
      case "agents":
        return (
          <>
            <circle cx="5" cy="9" r="1.6" fill="currentColor" fillOpacity={0.5} />
            <circle cx="10.5" cy="7.5" r="4" fill="#e07a5f" stroke="var(--color-panel)" strokeWidth={1} />
          </>
        );
      case "paths":
        return (
          <>
            <path d="M2.5 12V5.5h8V10" fill="none" stroke="#E0679B" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="2.5" cy="12" r="2" fill="var(--color-panel)" stroke="#E0679B" strokeWidth={1.5} />
            <path d="M7.5 9.5l3 3.5 3-3.5z" fill="#E0679B" />
          </>
        );
    }
  })();
  return (
    <svg aria-hidden="true" width={16} height={16} viewBox="0 0 16 16" className="shrink-0 text-ink">
      {body}
    </svg>
  );
}
