"use client";

import { useEffect, useRef } from "react";

/**
 * A server-sent event stream, open only while the page can be seen, and one
 * to a page however many parts of it listen.
 *
 * A browser allows six connections at a time to one site, and an open stream
 * holds one for as long as it lasts. With an agent's page open in each of
 * several tabs, the streams took every connection, and each tab's polls and
 * button presses queued behind them. Closed while the tab is hidden, and
 * opened again when it is shown, a background tab costs none.
 *
 * Shared: when the Controller tab drew a map beside its field, both listened
 * to the agent's live stream, each on its own connection, so every tick —
 * since the city filled with agents, every one of a few hundred of them twice
 * a second — came twice over the wire and was read twice. Parts listening to
 * the same stream share one connection now, and a part that joins late gets
 * the last message at once rather than waiting a tick.
 */
interface Hub {
  source: EventSource | null;
  handlers: Set<(data: unknown) => void>;
  last: unknown;
  onVisibility: () => void;
}

const hubs = new Map<string, Hub>();

function open(url: string, hub: Hub): void {
  if (hub.source) return;
  const source = new EventSource(url);
  source.onmessage = (e) => {
    let data: unknown;
    try {
      data = JSON.parse(e.data);
    } catch {
      return; // A malformed message is skipped; the next is moments away.
    }
    hub.last = data;
    for (const handler of hub.handlers) {
      try {
        handler(data);
      } catch {
        // One listener's trouble is not the others'.
      }
    }
  };
  hub.source = source;
}

function close(hub: Hub): void {
  hub.source?.close();
  hub.source = null;
  // Closed, the last message goes stale: nothing to hand a late joiner.
  hub.last = undefined;
}

function join(url: string, handler: (data: unknown) => void): () => void {
  let hub = hubs.get(url);
  if (!hub) {
    const fresh: Hub = {
      source: null,
      handlers: new Set(),
      last: undefined,
      onVisibility: () => (document.hidden ? close(fresh) : open(url, fresh)),
    };
    hubs.set(url, fresh);
    document.addEventListener("visibilitychange", fresh.onVisibility);
    if (!document.hidden) open(url, fresh);
    hub = fresh;
  } else if (hub.last !== undefined) {
    const last = hub.last;
    queueMicrotask(() => handler(last));
  }
  const joined = hub;
  joined.handlers.add(handler);
  return () => {
    joined.handlers.delete(handler);
    if (joined.handlers.size) return;
    document.removeEventListener("visibilitychange", joined.onVisibility);
    close(joined);
    hubs.delete(url);
  };
}

export function useEventStream(url: string | null, onData: (data: unknown) => void): void {
  // The latest handler, without reopening the stream each render.
  const handler = useRef(onData);
  handler.current = onData;

  useEffect(() => {
    if (!url) return;
    return join(url, (data) => handler.current(data));
  }, [url]);
}
