"use client";

import { useState } from "react";
import type { ToolInfo } from "@/lib/mcity/item-info";
import { titleCase as cap } from "@/lib/text";
import { ItemSprite } from "./ItemSprite";

/** Tools shown before "+N more" when none is carried or kept. */
const FIRST = 4;

/**
 * The tools, small: one line each with its Keep switch — those carried or kept
 * first, the ones it could make or buy behind "+N more". A tool is one to a bag
 * and breaks at random, a fraction of a percent a use; with Keep on, a new one
 * is made at the bench whenever none is carried (bought when it cannot be
 * made) and the agent goes back to what it was doing. The rest of what a tool
 * does is on hover. Shrunk on 2026-12-11 to give the gear card the room.
 */
export function ToolsCard({
  tools,
  busy,
  locked,
  note,
  onKeep,
  onMake,
  className = "",
}: {
  tools: ToolInfo[];
  busy: string | null;
  locked: boolean;
  note: { bad: boolean; text: string } | null;
  onKeep: (tool: ToolInfo) => void;
  onMake: (tool: ToolInfo) => void;
  className?: string;
}) {
  const [all, setAll] = useState(false);
  const carried = tools.filter((t) => t.held).length;
  const main = tools.filter((t) => t.held || t.kept);
  const first = main.length ? main : tools.slice(0, FIRST);
  const shown = all ? tools : first;
  const more = tools.length - first.length;
  const tag = "shrink-0 font-mono text-[10.5px] uppercase tracking-wider";

  return (
    <section className={`rounded-md border border-rule/70 bg-panel ${className}`}>
      <header className="flex items-baseline justify-between gap-2 border-b border-rule/70 px-3 py-2">
        <h2 className="sign text-[16px] leading-tight text-ink">Tools</h2>
        <span className="truncate text-[12px] text-ink-soft" title="Keep remakes one when it breaks, and buys one when it cannot be made">
          {tools.length ? `${carried} carried · keep remakes` : ""}
        </span>
      </header>
      <div className="px-3 py-2">
        {tools.length ? (
          <ul className="space-y-1">
            {shown.map((t) => {
              const r = t.recipe;
              const makeable = !!r && !r.blockedReason;
              const about = [
                `${t.name} — ${cap(t.skill)} +${t.workBonusPercent}% work, +${t.yieldPercent}% yield, breaks ${t.wearPercent}% a use`,
                t.level < t.requiredLevel ? `Works from ${cap(t.skill)} ${t.requiredLevel}` : null,
                r
                  ? `Made at the ${(r.workstation ?? "bench").replace(/_/g, " ")} (${cap(r.skill)} ${r.requiredLevel}) from ${r.inputs
                      .map((i) => `${i.need} ${i.name} (have ${i.have.toLocaleString()})`)
                      .join(" + ")}${r.blockedReason ? ` — ${r.blockedReason}` : ""}`
                  : "Nothing makes it",
                t.buy ? `Sold by the ${t.buy.merchant} in ${t.buy.spaceId} for ${t.buy.price} crystal — Keep buys it there when it cannot be made` : null,
              ]
                .filter(Boolean)
                .join("\n");
              return (
                <li key={t.id} title={about} className="flex min-w-0 items-center gap-1.5">
                  <ItemSprite icon={t.icon} name={t.name} size={18} />
                  <span className="min-w-0 flex-1 truncate text-[13px]">{t.name}</span>
                  {t.held ? (
                    <span className={`${tag} text-forest-deep`}>carried</span>
                  ) : makeable ? (
                    <button
                      type="button"
                      onClick={() => onMake(t)}
                      disabled={busy !== null || locked}
                      className="shrink-0 rounded border border-forest bg-forest/10 px-1.5 py-px sign text-[11.5px] text-forest-deep disabled:opacity-40"
                    >
                      {busy === `craft:${r!.id}` ? "…" : "Make"}
                    </button>
                  ) : t.buy ? (
                    <span className={`${tag} text-ink-soft`}>buy · {t.buy.price}</span>
                  ) : (
                    <span className={`${tag} text-amber`}>{r ? "short" : "none"}</span>
                  )}
                  <button
                    type="button"
                    onClick={() => onKeep(t)}
                    disabled={busy !== null || (!r && !t.buy && !t.kept)}
                    aria-pressed={t.kept}
                    title={
                      t.kept
                        ? "Keeping: a new one is made — or bought, when it cannot be made — whenever none is carried"
                        : "Keep one: make a new one whenever none is carried, and buy one when it cannot be made"
                    }
                    className={`shrink-0 rounded-full border px-1.5 py-px sign text-[11.5px] transition-colors disabled:opacity-40 ${
                      t.kept
                        ? "border-forest bg-forest/15 text-forest-deep"
                        : "border-rule/70 text-ink-soft/60 hover:border-forest hover:text-forest-deep"
                    }`}
                  >
                    {busy === `keep:${t.id}` ? "…" : "keep"}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-[13px] text-ink-soft">None carried, and none this agent can make yet.</p>
        )}
        {more > 0 ? (
          <button
            type="button"
            onClick={() => setAll((v) => !v)}
            aria-expanded={all}
            className="mt-1.5 font-mono text-[11.5px] uppercase tracking-wider text-ink-soft hover:text-forest-deep"
          >
            {all ? "Fewer" : `+${more} more it can make or buy`}
          </button>
        ) : null}
        {note ? <p className={`mt-1.5 text-[12.5px] leading-snug ${note.bad ? "text-danger" : "text-ink-soft"}`}>{note.text}</p> : null}
      </div>
    </section>
  );
}
