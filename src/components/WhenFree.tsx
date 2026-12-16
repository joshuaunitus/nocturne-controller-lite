"use client";

import { useState } from "react";
import type { ConversationSummary } from "@/lib/mcity/conversations";
import { formatAgo } from "@/lib/mcity/time";
import { readJson } from "@/lib/http";
import type { WhenFree } from "@/lib/mcity/when-free";

/**
 * An answer to the city's rule that an agent may start a conversation only
 * while none of its own is open, and only with someone free to talk: Send
 * when free keeps a first line on the server until both sides are free, then
 * says it (mcity/when-free.ts). And, since there is no way to close a
 * conversation, each open one shows when it closes by itself — an hour after
 * its last line — and how many lines each side has left.
 */

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** "in 38 min", "in 1 h 5 min", or "any moment". */
function inTime(ms: number): string {
  const left = ms - Date.now();
  if (left <= 60_000) return "any moment";
  const min = Math.round(left / 60_000);
  return min < 60 ? `in ${min} min` : `in ${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
}

/** For a row in the list: when an open conversation closes by itself. */
export function closesLabel(c: ConversationSummary): string | null {
  if (c.closed || !c.closesAtMs) return null;
  return `Closes ${clock(c.closesAtMs)}`;
}

const mini =
  "h-7 rounded border border-rule/70 px-2.5 sign text-[12.5px] text-ink-soft transition-colors hover:border-forest hover:text-forest-deep disabled:opacity-40";
const miniDanger =
  "h-7 rounded border border-danger/50 px-2.5 sign text-[12.5px] text-danger transition-colors hover:border-danger disabled:opacity-40";

/* ---------- Send when free ---------- */

/** Beside a line to someone: keep it until both are free, then say it. */
export function WhenFreeSend({
  agentId,
  toId,
  toName,
  text,
  disabled = false,
  primary = false,
  onQueued,
}: {
  agentId: string;
  toId: string;
  toName: string;
  text: string;
  disabled?: boolean;
  /** Drawn as the main press — where a line cannot be sent at once at all. */
  primary?: boolean;
  onQueued: (note: { tone: "good" | "danger"; text: string }) => void;
}) {
  const [busy, setBusy] = useState(false);

  const queue = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/when-free/${encodeURIComponent(agentId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ targetAgentId: toId, text: text.trim() }),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Could not keep it (${res.status})`);
      onQueued({
        tone: "good",
        text: `Kept for ${toName}: it goes the moment both are free. It is on the Chats list under Waiting to send.`,
      });
    } catch (err) {
      onQueued({ tone: "danger", text: err instanceof Error ? err.message : "Could not keep the line" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void queue()}
      disabled={disabled || busy || !text.trim()}
      title={`Keep this line and say it the moment it and ${toName} are both free to talk`}
      className={
        primary
          ? "min-h-10 shrink-0 rounded border border-forest bg-forest/10 px-4 sign text-[14px] text-forest-deep disabled:opacity-40"
          : "min-h-8 shrink-0 rounded border border-rule px-3 sign text-[13px] text-ink-soft hover:border-forest hover:text-forest-deep disabled:opacity-40"
      }
    >
      {busy ? "Keeping…" : "Send when free"}
    </button>
  );
}

/* ---------- The lines waiting ---------- */

const tone: Record<WhenFree["status"], string> = {
  waiting: "text-amber",
  sending: "text-amber",
  sent: "text-forest-deep",
  failed: "text-danger",
  expired: "text-ink-soft",
  cancelled: "text-ink-soft",
};

const word: Record<WhenFree["status"], string> = {
  waiting: "Waiting",
  sending: "Saying it",
  sent: "Said",
  failed: "Not said",
  expired: "Given up",
  cancelled: "Cancelled",
};

/** Atop the conversations: lines waiting to be said, and what became of the last few. */
export function WhenFreeList({ agentId, items, onChanged }: { agentId: string; items: WhenFree[]; onChanged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (!items.length) return null;

  const act = async (id: string, dismiss: boolean) => {
    setBusy(id);
    setProblem(null);
    try {
      const res = await fetch(`/api/when-free/${encodeURIComponent(agentId)}?id=${encodeURIComponent(id)}${dismiss ? "&dismiss=1" : ""}`, { method: "DELETE" });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(null);
      onChanged();
    }
  };

  const waiting = items.filter((i) => i.status === "waiting" || i.status === "sending").length;
  return (
    <section aria-label="Waiting to send" className="border-b border-rule/40 bg-amber/5">
      <h4 className="px-3 pt-2 font-mono text-[11.5px] uppercase tracking-[0.12em] text-ink-soft">
        Waiting to send{waiting ? <span className="ml-1 text-amber">· {waiting}</span> : null}
      </h4>
      <ul>
        {items.map((i) => {
          const live = i.status === "waiting" || i.status === "sending";
          return (
            <li key={i.id} className="px-3 py-2 [&+li]:border-t [&+li]:border-rule/30">
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate text-[14px]">To {i.toName}</span>
                <span className={`shrink-0 font-mono text-[11.5px] uppercase tracking-wider ${tone[i.status]}`}>{word[i.status]}</span>
              </div>
              <p className="mt-0.5 line-clamp-2 text-[13.5px] leading-snug text-ink">“{i.text}”</p>
              {i.why ? <p className="mt-1 text-[12.5px] leading-snug text-ink-soft">{i.why}</p> : null}
              <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-[11px] text-ink-soft">
                {live ? (
                  <>
                    <span>{i.checkedAtMs ? `looked ${formatAgo(Date.now() - i.checkedAtMs)}` : "looking…"}</span>
                    {i.freeAtMs && i.freeAtMs > Date.now() ? <span>· free about {clock(i.freeAtMs)}</span> : null}
                    <span>· gives up {clock(i.expiresAtMs)}</span>
                    <button type="button" onClick={() => void act(i.id, false)} disabled={busy === i.id || i.status === "sending"} className={`${miniDanger} ml-auto`}>
                      {busy === i.id ? "…" : "Cancel"}
                    </button>
                  </>
                ) : (
                  <>
                    {i.doneAtMs ? <span>{formatAgo(Date.now() - i.doneAtMs)}</span> : null}
                    <button type="button" onClick={() => void act(i.id, true)} disabled={busy === i.id} className={`${mini} ml-auto`}>
                      {busy === i.id ? "…" : "Dismiss"}
                    </button>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {problem ? <p className="px-3 pb-2 text-[12.5px] text-danger">{problem}</p> : null}
    </section>
  );
}

/* ---------- When it closes ---------- */

/** Under an open conversation's name: when it closes by itself, and how many lines each side has left. */
export function CloseStrip({ conversation }: { conversation: ConversationSummary }) {
  if (conversation.closed || !conversation.closesAtMs) return null;
  const left = conversation.linesLeft;
  return (
    <div className="border-b border-rule/40 bg-panel-2/30 px-3 py-1.5 text-[13px] text-ink-soft">
      Closes by itself at <span className="text-ink">{clock(conversation.closesAtMs)}</span> ({inTime(conversation.closesAtMs)}) unless someone speaks
      {left ? ` · it has ${left.ours} ${left.ours === 1 ? "line" : "lines"} left, ${conversation.partnerName} ${left.theirs}` : ""}
    </div>
  );
}
