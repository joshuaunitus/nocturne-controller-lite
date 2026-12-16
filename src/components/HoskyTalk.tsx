"use client";

import { useState } from "react";
import { readJson } from "@/lib/http";

/**
 * HOSKY Talk, a step of the city's HOSKY quests. On midnight.city the owner
 * presses Get code and is told to send their AI the code; this agent confirms
 * it with its own key (lib/mcity/hosky.ts). Sent once, as typed, only on a
 * press.
 *
 * A row in the Quests card's city-event strip since 2026-12-14 (it was a
 * card of its own on the Progress tab, for something used once or twice).
 * When the HOSKY event is over, delete this file, its route and its line in
 * Dashboard.tsx; the strip goes with it.
 */
export function HoskyTalk({ agentId, name }: { agentId: string; name: string }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);

  const send = async () => {
    setBusy(true);
    setSaid(null);
    try {
      const res = await fetch("/api/hosky-talk", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentId, code }),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      // What the city answers with is not documented: a message of its own is shown when it gives one.
      const answer = body.answer as { message?: unknown } | null;
      setSaid({ ok: true, text: `Confirmed for ${name}.${typeof answer?.message === "string" ? ` ${answer.message}` : ""}` });
      setCode("");
    } catch (err) {
      setSaid({ ok: false, text: err instanceof Error ? err.message : "It failed." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
      <div className="min-w-0 flex-1 basis-64">
        <div className="text-[15px] leading-tight">HOSKY Talk</div>
        <p className="text-[13px] leading-snug text-ink-soft">
          On midnight.city, press <span className="text-ink">Get code</span> for {name} and paste it here: {name} confirms it with its own key.
        </p>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (code.trim() && !busy) void send();
        }}
        className="flex w-full gap-2 sm:w-auto"
      >
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="The code"
          aria-label="HOSKY Talk code"
          autoComplete="off"
          spellCheck={false}
          className="h-8 min-w-0 flex-1 rounded border border-rule bg-paper px-2.5 font-mono text-[14px] placeholder:text-ink-soft/60 focus:border-forest focus:outline-none sm:w-48 sm:flex-none"
        />
        <button
          type="submit"
          disabled={busy || !code.trim()}
          className="inline-flex h-8 items-center rounded border border-forest bg-forest px-3 sign text-[12.5px] font-bold text-paper hover:opacity-90 disabled:opacity-40"
        >
          {busy ? "…" : "Confirm"}
        </button>
      </form>
      {said ? <p className={`basis-full text-[13px] ${said.ok ? "text-forest-deep" : "text-danger"}`}>{said.text}</p> : null}
    </div>
  );
}
