"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentSnapshot } from "@/lib/mcity/snapshot";
import type { RosterAgent } from "@/lib/mcity/roster";
import { readJson } from "@/lib/http";
import { AgentTabs } from "./AgentTabs";
import { Dashboard, tabFromParam, type DashboardTab } from "./Dashboard";
import type { StatusAgent } from "./agentStatus";
import { WakeButton } from "./WakeButton";

/**
 * Every agent in one window: a tab each along the top, and the one picked
 * below — what a browser tab per agent used to give. Switching keeps the tab
 * you are on, so Controller stays Controller from agent to agent, and shows
 * the last look at an agent at once while a fresh one comes. `[` and `]` step
 * along the tabs, those past the row's end too (AgentTabs.tsx). Only the agent
 * shown is read, so ten agents cost what one does.
 */

const ROSTER_POLL_MS = 5_000;

type TabAgent = StatusAgent;

const agentFromPath = (path: string | null) => {
  const m = /^\/agent\/([^/]+)/.exec(path ?? "");
  return m ? decodeURIComponent(m[1]) : null;
};

export function AgentDesk({
  roster: firstRoster,
  agentId: firstId,
  initial,
  tab: firstTab,
}: {
  roster: RosterAgent[];
  agentId: string;
  /** Null when the first read failed — dormant, most likely. */
  initial: AgentSnapshot | null;
  /** The tab an address asked for — `?tab=setup` — to open on. */
  tab?: string | null;
}) {
  // The address says who is shown, so a reload — or a link — opens the same agent.
  const current = agentFromPath(usePathname()) ?? firstId;
  const [tab, setTab] = useState<DashboardTab>(() => tabFromParam(firstTab) ?? "Controller");
  const [roster, setRoster] = useState<TabAgent[]>(firstRoster);
  const snaps = useRef(new Map<string, AgentSnapshot>(initial ? [[firstId, initial]] : []));
  const [reads, setReads] = useState(0);
  const [failed, setFailed] = useState<{ id: string; error: string } | null>(null);

  // What each is doing, for the dots — from the live feed, so it costs the city nothing.
  useEffect(() => {
    const look = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch("/api/roster", { cache: "no-store" });
        const body = await readJson(res);
        if (res.ok && Array.isArray(body.agents) && body.agents.length) setRoster(body.agents as TabAgent[]);
      } catch {
        // The next look will do.
      }
    };
    void look();
    const t = setInterval(() => void look(), ROSTER_POLL_MS);
    return () => clearInterval(t);
  }, []);

  // An agent opened by its address that is not one of ours still gets a tab, at the end.
  const tabs = useMemo<TabAgent[]>(() => {
    if (roster.some((a) => a.id === current)) return roster;
    const name = snaps.current.get(current)?.identity.name ?? current;
    return [...roster, { id: current, name }];
    // `reads`: a page just read has its name to give.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `reads` is there to look again, as said above.
  }, [roster, current, reads]);

  const load = useCallback(async (id: string) => {
    setFailed(null);
    try {
      const res = await fetch(`/api/snapshot/${encodeURIComponent(id)}`, { cache: "no-store" });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      snaps.current.set(id, body as AgentSnapshot);
      setReads((n) => n + 1);
    } catch (err) {
      setFailed({ id, error: err instanceof Error ? err.message : "Could not read it" });
    }
  }, []);

  // First time on an agent: read it. After that its last read shows at once.
  useEffect(() => {
    if (!snaps.current.has(current)) void load(current);
  }, [current, load]);

  const remember = useCallback((id: string, snap: AgentSnapshot) => {
    snaps.current.set(id, snap);
  }, []);

  // In place, not a page load: the address changes and the agent below with it.
  const pick = useCallback(
    (id: string) => {
      if (id !== current) window.history.replaceState(null, "", `/agent/${encodeURIComponent(id)}`);
    },
    [current],
  );
  // One of ours named on a page (the Trade tab's moves between our agents): opened in place on the same tab, as a step
  // the browser's Back undoes.
  const openOurs = useCallback(
    (id: string) => {
      if (id !== current) window.history.pushState(null, "", `/agent/${encodeURIComponent(id)}`);
    },
    [current],
  );

  // [ and ] step through the tabs, except while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "[" && e.key !== "]") || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      const i = tabs.findIndex((a) => a.id === current);
      const next = tabs[(i + (e.key === "]" ? 1 : -1) + tabs.length) % tabs.length];
      if (!next) return;
      e.preventDefault();
      pick(next.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tabs, current, pick]);

  const snap = snaps.current.get(current) ?? null;
  const name = tabs.find((a) => a.id === current)?.name ?? snap?.identity.name ?? current;

  // The window's title names the agent shown.
  useEffect(() => {
    const ours = `${name} · Nocturne Controller Lite`;
    document.title = ours;
    // Taken back only while it is still ours: the page a link led to has set its own by now.
    return () => {
      if (document.title === ours) document.title = "Nocturne Controller Lite";
    };
  }, [name]);

  return (
    <>
      <AgentTabs agents={tabs} current={current} onPick={pick} />
      {snap ? (
        <Dashboard
          key={current}
          agentId={current}
          initial={snap}
          tab={tab}
          onTab={setTab}
          onSnapshot={remember}
          district={tabs.find((a) => a.id === current)?.district}
          // The roster is every agent this server holds a key for; anyone else's page is read only.
          watchOnly={roster.length > 0 && !roster.some((a) => a.id === current)}
          ours={roster}
          onOurs={openOurs}
        />
      ) : failed?.id === current ? (
        <main className="mx-auto max-w-lg px-6 py-14">
          {roster.some((a) => a.id === current) ? (
            <>
              <h1 className="text-[32px] leading-[1]">{name} is dormant</h1>
              <p className="mt-2 text-[13px] text-ink-soft">
                Idle agents drop out of the city&apos;s live reads. Waking it briefly takes and
                releases a control lease, which brings it back without taking it over.
              </p>
              <div className="mt-5">
                <WakeButton agentId={current} onWoken={() => void load(current)} />
              </div>
            </>
          ) : (
            <>
              <h1 className="text-[32px] leading-[1]">Could not read {name === current ? "that agent" : name}</h1>
              <p className="mt-2 text-[13px] text-ink-soft">
                The city answers for an agent only while it is on the map: one that has left it, or gone idle, cannot be read from here.
              </p>
            </>
          )}
          <p className="mt-3 text-[11px] text-ink-soft">{failed.error}</p>
        </main>
      ) : (
        <p className="mx-auto max-w-5xl px-4 pt-8 text-[13px] text-ink-soft sm:px-6">Reading {name}…</p>
      )}
    </>
  );
}
