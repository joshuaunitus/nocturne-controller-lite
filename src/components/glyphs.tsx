/**
 * Small line pictures for the crafting pages — skill, time, experience, wear,
 * a bench — drawn in the text's own colour so they follow the theme.
 */

const glyph = (size: number) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
});

export function StarIcon({ size = 15 }: { size?: number }) {
  return (
    <svg {...glyph(size)}>
      <path d="M12 3l2.6 5.5 6 .8-4.4 4.1 1.1 6L12 16.6 6.7 19.4l1.1-6L3.4 9.3l6-.8z" />
    </svg>
  );
}

export function ClockIcon({ size = 15 }: { size?: number }) {
  return (
    <svg {...glyph(size)}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </svg>
  );
}

export function ArrowUpIcon({ size = 15 }: { size?: number }) {
  return (
    <svg {...glyph(size)}>
      <path d="M12 19V5M6 11l6-6 6 6" />
    </svg>
  );
}

export function ShieldIcon({ size = 15 }: { size?: number }) {
  return (
    <svg {...glyph(size)}>
      <path d="M12 3l7 3v5.5c0 4.2-2.9 7.8-7 9.5-4.1-1.7-7-5.3-7-9.5V6z" />
    </svg>
  );
}

export function BenchIcon({ size = 26 }: { size?: number }) {
  return (
    <svg {...glyph(size)}>
      <path d="M3 10h18M5 10v9M19 10v9M7 10V6h10v4" />
    </svg>
  );
}
