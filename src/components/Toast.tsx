"use client";

import { useEffect, useRef } from "react";

/**
 * A refusal, said out loud without moving anything.
 *
 * The banner this replaces sat in the document above the board, so every
 * message shoved the page down under the cursor that had just pressed
 * something. This is fixed to the corner instead: it costs the layout nothing,
 * it says only the things worth interrupting for — the city refusing an
 * action, or a request that never landed — and it takes itself away.
 */
export function Toast({
  note,
  onDismiss,
}: {
  note: { tone: "good" | "warn" | "danger"; text: string } | null;
  onDismiss: () => void;
}) {
  // The caller passes a fresh arrow every render; holding it in a ref keeps
  // the timer from restarting on each one.
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;

  const text = note?.tone === "danger" ? note.text : null;
  useEffect(() => {
    if (!text) return;
    const t = setTimeout(() => dismiss.current(), 8000);
    return () => clearTimeout(t);
  }, [text]);

  if (!text) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 right-4 z-50 max-w-sm rounded-r-md border border-l-4 border-rule border-l-danger bg-panel-2 px-4 py-3 shadow-[0_12px_40px_rgba(0,0,0,0.4)]"
    >
      <div className="flex items-start gap-3">
        <p className="text-[14px] text-danger">{text}</p>
        <button
          onClick={() => dismiss.current()}
          aria-label="Dismiss"
          className="shrink-0 font-mono text-[14px] text-ink-soft hover:text-ink"
        >
          ✕
        </button>
      </div>
    </div>
  );
}
