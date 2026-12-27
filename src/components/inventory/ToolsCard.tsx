"use client";

import { useState } from "react";
import type { ToolInfo } from "@/lib/mcity/item-info";
import { formatAgo } from "@/lib/mcity/time";
import { readJson } from "@/lib/http";
import { titleCase as cap } from "@/lib/text";
import { ItemSprite } from "./ItemSprite";

/** Tools shown before "+N more" when none is carried or kept. */
const FIRST = 4;

/** One of our agents, as the helper choice needs it (from the Inventory tab's look across bags). */
export interface ToolHelper {
  id: string;
  name: string;
  inControl: boolean;
  items: Record<string, number>;
}

const listOf = (from: string | undefined) => (from ?? "").split(",").map((t) => t.trim()).filter(Boolean);
const firstName = (name: string) => name.split(/\s+/)[0] || name;

/** How a helper is seeing to a tool, in a few words. */
const HOW: Record<NonNullable<ToolInfo["asked"]>["how"], string> = {
  spare: "sending its spare",
  queue: "making one first in its craft queue",
  trip: "off to its bench to make one",
};

/**
 * The tools, small: one line each with its Keep switch — those carried or kept
 * first, the ones it could make or buy behind "+N more". A tool is one to a bag
 * and breaks at random, a fraction of a percent a use; with Keep on, a new one
 * is made at the bench whenever none is carried (bought when it cannot be
 * made) and the agent goes back to what it was doing. The rest of what a tool
 * does is on hover. Shrunk on 2026-12-11 to give the gear card the room.
 *
 * Under them, since 2026-12-25, its helpers: other agents of ours Keep asks
 * first, in order — a spare sent across, or one made at their bench and sent
 * (automation.ts, askHelpers). A press saves at once; the order is the order
 * pressed. A kept tool a helper is seeing to says so on its line.
 */
export function ToolsCard({
  agentId,
  tools,
  busy,
  locked,
  note,
  onKeep,
  onMake,
  from,
  agents,
  onSaved,
  className = "",
}: {
  agentId: string;
  tools: ToolInfo[];
  busy: string | null;
  locked: boolean;
  note: { bad: boolean; text: string } | null;
  onKeep: (tool: ToolInfo) => void;
  onMake: (tool: ToolInfo) => void;
  /** Keep tool's helpers as saved: ids joined by commas, in order. */
  from: string | undefined;
  /** Our agents, this one among them. */
  agents: ToolHelper[];
  /** After the helpers are saved: read the tools again. */
  onSaved: () => void;
  className?: string;
}) {
  const [all, setAll] = useState(false);
  const [picking, setPicking] = useState(false);
  /** The helpers as last pressed, until the saved ones catch up. */
  const [pressed, setPressed] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [helpNote, setHelpNote] = useState<{ bad: boolean; text: string } | null>(null);

  const saved = listOf(from);
  const helpers = pressed ?? saved;
  const others = agents.filter((a) => a.id !== agentId);
  const nameOf = (id: string) => others.find((a) => a.id === id)?.name ?? id;
  const anyKept = tools.some((t) => t.kept);

  const carried = tools.filter((t) => t.held).length;
  const main = tools.filter((t) => t.held || t.kept);
  const first = main.length ? main : tools.slice(0, FIRST);
  const shown = all ? tools : first;
  const more = tools.length - first.length;
  const tag = "shrink-0 font-mono text-[10.5px] uppercase tracking-wider";

  const save = async (next: string[]) => {
    setPressed(next);
    setSaving(true);
    setHelpNote(null);
    try {
      const res = await fetch(`/api/control/${encodeURIComponent(agentId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "automation", automation: { tools: { from: next.join(",") } } }),
      });
      const data = await readJson(res);
      if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);
      const names = next.map((id) => firstName(nameOf(id)));
      setHelpNote({
        bad: false,
        text: names.length ? `Keep asks ${names.join(", then ")} first.` : "Keep makes or buys its own again.",
      });
      onSaved();
    } catch (err) {
      setPressed(null);
      setHelpNote({ bad: true, text: err instanceof Error ? err.message : "Not saved" });
    } finally {
      setSaving(false);
    }
  };
  const toggle = (id: string) => void save(helpers.includes(id) ? helpers.filter((h) => h !== id) : [...helpers, id]);

  return (
    <section className={`rounded-md border border-rule/70 bg-panel ${className}`}>
      <header className="flex items-baseline justify-between gap-2 border-b border-rule/70 px-3 py-2">
        <h2 className="sign text-[16px] leading-tight text-ink">Tools</h2>
        <span
          className="truncate text-[12px] text-ink-soft"
          title={
            helpers.length
              ? "Keep asks its helpers first — a spare sent across, or one made at their bench — then makes one, or buys one when it cannot be made"
              : "Keep remakes one when it breaks, and buys one when it cannot be made"
          }
        >
          {tools.length ? `${carried} carried · ${helpers.length ? "helpers first" : "keep remakes"}` : ""}
        </span>
      </header>
      <div className="px-3 py-2">
        {tools.length ? (
          <ul className="space-y-1">
            {shown.map((t) => {
              const r = t.recipe;
              const makeable = !!r && !r.blockedReason;
              const spares = helpers.filter((id) => (others.find((a) => a.id === id)?.items[t.id] ?? 0) > 0).map((id) => firstName(nameOf(id)));
              const about = [
                `${t.name} — ${cap(t.skill)} +${t.workBonusPercent}% work, +${t.yieldPercent}% yield, breaks ${t.wearPercent}% a use`,
                t.level < t.requiredLevel ? `Works from ${cap(t.skill)} ${t.requiredLevel}` : null,
                r
                  ? `Made at the ${(r.workstation ?? "bench").replace(/_/g, " ")} (${cap(r.skill)} ${r.requiredLevel}) from ${r.inputs
                      .map((i) => `${i.need} ${i.name} (have ${i.have.toLocaleString()})`)
                      .join(" + ")}${r.blockedReason ? ` — ${r.blockedReason}` : ""}`
                  : "Nothing makes it",
                t.buy ? `Sold by the ${t.buy.merchant} in ${t.buy.spaceId} for ${t.buy.price} crystal — Keep buys it there when it cannot be made` : null,
                spares.length ? `A spare with ${spares.join(" and ")}` : null,
                t.asked ? `Asked ${t.asked.helperName} ${formatAgo(Date.now() - t.asked.sinceMs)}: ${HOW[t.asked.how]}, then sent across` : null,
              ]
                .filter(Boolean)
                .join("\n");
              return (
                <li key={t.id} title={about} className="flex min-w-0 items-center gap-1.5">
                  <ItemSprite icon={t.icon} name={t.name} size={18} />
                  <span className="min-w-0 flex-1 truncate text-[13px]">{t.name}</span>
                  {t.held ? (
                    <span className={`${tag} text-forest-deep`}>carried</span>
                  ) : t.asked ? (
                    <span className={`${tag} text-amber`}>from {firstName(t.asked.helperName)}</span>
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
                  ) : helpers.length && r && r.level < r.requiredLevel ? (
                    <span className={`${tag} text-ink-soft`} title={`${cap(r.skill)} ${r.requiredLevel} makes it — a helper can`}>
                      by helper
                    </span>
                  ) : (
                    <span className={`${tag} text-amber`}>{r ? "short" : "none"}</span>
                  )}
                  <button
                    type="button"
                    onClick={() => onKeep(t)}
                    disabled={busy !== null || (!r && !t.buy && !t.kept && !helpers.length)}
                    aria-pressed={t.kept}
                    title={
                      t.kept
                        ? `Keeping: ${helpers.length ? "asked of its helpers first, then " : ""}a new one is made — or bought, when it cannot be made — whenever none is carried`
                        : `Keep one: ${helpers.length ? "ask its helpers first, then " : ""}make a new one whenever none is carried, and buy one when it cannot be made`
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

        {others.length && (anyKept || helpers.length) ? (
          <div className="mt-2 border-t border-rule/50 pt-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <span
                className={`${tag} text-ink-soft`}
                title="Other agents of ours Keep asks first when a kept tool breaks, in order: one carrying a spare sends it across at once; else one that can make it does — first in its craft queue, or on a quick trip to its bench — and sends it. With none able, this agent makes or buys its own."
              >
                Helpers
              </span>
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                {helpers.length ? (
                  helpers.map((id, i) => (
                    <span key={id} className="inline-flex items-center gap-1 rounded-full border border-forest/60 bg-forest/10 px-1.5 py-px text-[11.5px] text-forest-deep">
                      <span className="font-mono text-[10px] opacity-70">{i + 1}</span>
                      {firstName(nameOf(id))}
                    </span>
                  ))
                ) : (
                  <span className="text-[12px] text-ink-soft">none — makes its own</span>
                )}
              </span>
              <button
                type="button"
                onClick={() => setPicking((v) => !v)}
                aria-expanded={picking}
                className="shrink-0 font-mono text-[10.5px] uppercase tracking-wider text-ink-soft hover:text-forest-deep"
              >
                {picking ? "done" : "change"}
              </button>
            </div>
            {picking ? (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {others.map((a) => {
                  const at = helpers.indexOf(a.id);
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => toggle(a.id)}
                      disabled={saving}
                      aria-pressed={at >= 0}
                      title={`${a.name}${a.inControl ? "" : " — not under control here now, so it cannot help until it is"}${
                        at >= 0 ? `: asked ${at === 0 ? "first" : `${at + 1}${at === 1 ? "nd" : at === 2 ? "rd" : "th"}`} — press to take it off` : " — press to ask it after those chosen"
                      }`}
                      className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-px text-[11.5px] transition-colors disabled:opacity-40 ${
                        at >= 0
                          ? "border-forest bg-forest/15 text-forest-deep"
                          : `border-rule/70 hover:border-forest hover:text-forest-deep ${a.inControl ? "text-ink-soft" : "text-ink-soft/50"}`
                      }`}
                    >
                      {at >= 0 ? <span className="font-mono text-[10px] opacity-70">{at + 1}</span> : null}
                      {firstName(a.name)}
                    </button>
                  );
                })}
              </div>
            ) : null}
            {helpNote ? <p className={`mt-1 text-[12px] leading-snug ${helpNote.bad ? "text-danger" : "text-ink-soft"}`}>{helpNote.text}</p> : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
