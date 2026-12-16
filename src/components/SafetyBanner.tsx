"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { readJson } from "@/lib/http";
import type { BannerState } from "@/app/api/safety-stop/route";
import identity from "../../desktop/identity.json";

const POLL_MS = 30_000;
const DOWNLOAD = identity.downloadPage;
const BUTTON = "inline-flex min-h-9 items-center rounded border px-3 sign text-[13px] disabled:opacity-50";

/**
 * Agents the game has let go of, while it gives no control of them: that they are asked for, and that what they were
 * on is kept — so nobody goes round switching things back on, or takes it for a fault of this app's.
 */
function WaitingNote({ waiting }: { waiting: NonNullable<BannerState["waiting"]> }) {
  const n = waiting.agentIds.length;
  return (
    <div role="status" className="border-b border-amber/40 bg-amber/10 px-4 py-2 text-[13px] sm:px-6">
      <p>
        <span className="font-medium text-ink">
          The game has let go of {n === 1 ? "one of your agents" : `${n} of your agents`}.
        </span>{" "}
        <span className="text-ink-soft">
          Since {new Date(waiting.sinceMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} it gives no control of{" "}
          {n === 1 ? "it" : "them"}.{" "}
          {waiting.heldByAnyone === 0 ? "Nobody else has control of an agent either, so it is the game, not this app. " : ""}
          Switches, craft queues and runs on the Map are kept, and carry on by themselves once it does.
        </span>
      </p>
    </div>
  );
}

/**
 * The safety stop, across the top of every page while it holds something: what
 * makes no sense, what is paused, and the way on. "Carry on anyway" asks once
 * more, as agents then act on what this app may be misreading.
 */
export function SafetyBanner() {
  const path = usePathname() ?? "/";
  const [state, setState] = useState<BannerState | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (document.hidden) return;
    const res = await fetch("/api/safety-stop", { cache: "no-store" }).catch(() => null);
    if (res?.ok) setState((await readJson(res)) as BannerState);
  }, []);
  const away = path.startsWith("/login");
  useEffect(() => {
    if (away) return;
    const now = setTimeout(() => void load(), 0);
    const t = setInterval(() => void load(), POLL_MS);
    const shown = () => void load();
    document.addEventListener("visibilitychange", shown);
    return () => {
      clearTimeout(now);
      clearInterval(t);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [load, away]);

  const send = async (op: "carry-on" | "hold") => {
    setBusy(true);
    const res = await fetch("/api/safety-stop", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op }) }).catch(() => null);
    if (res?.ok) setState((await readJson(res)) as BannerState);
    setAsking(false);
    setBusy(false);
  };

  if (away || !state) return null;
  const note = state.waiting ? <WaitingNote waiting={state.waiting} /> : null;
  if (!state.stopped && !state.ignored) return note;
  const why = state.reasons.join("; ");

  if (state.ignored) {
    return (
      <>
        {note}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-amber/40 bg-amber/10 px-4 py-2 text-[13px] sm:px-6">
          <p className="min-w-0 flex-1 basis-72">
            <span className="font-medium text-ink">Carrying on as you asked.</span>{" "}
            <span className="text-ink-soft">The game&rsquo;s data still makes no sense to this app: {why}.</span>
          </p>
          <button type="button" disabled={busy} onClick={() => void send("hold")} className={`${BUTTON} border-rule text-ink`}>
            Stop again
          </button>
        </div>
      </>
    );
  }

  const one = !state.everyone && state.agentIds.length === 1 ? state.agentIds[0] : null;
  const stop = (
    <div role="alert" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b-2 border-danger bg-danger/10 px-4 py-2.5 text-[13px] sm:px-6">
      <div className="min-w-0 flex-1 basis-72">
        <p>
          <span className="font-medium text-ink">Safety stop.</span>{" "}
          <span className="text-ink">The game&rsquo;s data no longer makes sense to this app: {why}.</span>
        </p>
        <p className="mt-0.5 text-ink-soft">
          {one ? (
            <>
              Everything automatic is paused for{" "}
              <Link href={`/agent/${encodeURIComponent(one)}`} className="underline underline-offset-2 hover:text-ink">
                one agent
              </Link>
            </>
          ) : (
            "Everything automatic is paused"
          )}
          {state.feeds ? ", except eating and healing" : ""}. Your switches stay on, and carry on by themselves once it makes sense again. If the game was
          updated, look for a{" "}
          <a href={DOWNLOAD} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-ink">
            newer version
          </a>{" "}
          of this app.
        </p>
      </div>
      {asking ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ink">Agents may go to the wrong places. Sure?</span>
          <button type="button" disabled={busy} onClick={() => void send("carry-on")} className={`${BUTTON} border-danger text-danger`}>
            Yes, carry on
          </button>
          <button type="button" disabled={busy} onClick={() => setAsking(false)} className={`${BUTTON} border-rule text-ink`}>
            Stay stopped
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => setAsking(true)} className={`${BUTTON} border-rule text-ink`}>
          Carry on anyway
        </button>
      )}
    </div>
  );
  return (
    <>
      {note}
      {stop}
    </>
  );
}
