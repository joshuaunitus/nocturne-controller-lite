"use client";

import { useEffect, useRef, useState } from "react";
import type { LiveFieldView } from "@/lib/mcity/live-types";
import { useEventStream } from "./useEventStream";

/**
 * An agent's space, live from the city's own feed through this server: who
 * and what is where, every game tick. Null until the first tick arrives, and
 * again if the stream goes quiet — the field then holds the last place it saw
 * the agent, and says so. The stream rests while the page is hidden; see
 * useEventStream.
 */
const QUIET_MS = 6_000;

export function useLiveField(agentId: string): LiveFieldView | null {
  const [live, setLive] = useState<LiveFieldView | null>(null);
  const lastAt = useRef(0);

  useEffect(() => {
    setLive(null);
    lastAt.current = 0;
  }, [agentId]);

  useEventStream(`/api/live/${encodeURIComponent(agentId)}`, (data) => {
    const m = data as LiveFieldView;
    if (m?.type !== "view") return;
    lastAt.current = Date.now();
    setLive(m);
  });

  // Gone quiet — reconnecting, or the feed closed — so stop drawing from it.
  // Not while hidden, when the stream is closed on purpose; and on coming
  // back, the reopened stream gets a moment before the last view is dropped.
  useEffect(() => {
    const watch = setInterval(() => {
      if (document.hidden) return;
      if (lastAt.current && Date.now() - lastAt.current > QUIET_MS) setLive(null);
    }, 2_000);
    const onVisibility = () => {
      if (!document.hidden && lastAt.current) lastAt.current = Date.now();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(watch);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return live;
}
