"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { GearStats, ItemInfo, WornSlot } from "@/lib/mcity/item-info";
import { titleCase as cap } from "@/lib/text";
import { ItemSprite } from "./ItemSprite";

const STATS = ["attack", "defence", "ranged", "vitality"] as const;

/** A piece's numbers in a few letters: "Atk +8 · Vit +2". */
export const statText = (s: GearStats | null): string =>
  s
    ? STATS.filter((k) => s[k] > 0)
        .map((k) => `${cap(k).slice(0, 3)} +${s[k]}`)
        .join(" · ")
    : "";
export const statSum = (s: GearStats | null): number => (s ? s.attack + s.defence + s.ranged + s.vitality : 0);

/** The pieces in the bag that go in a slot: those the game would put on now first, then the strongest. */
export function piecesFor(items: ItemInfo[] | null, slot: string): ItemInfo[] {
  return (items ?? [])
    .filter((i) => i.equip?.slot === slot && i.quantity > 0)
    .sort(
      (a, b) =>
        Number(a.equip!.blockedReason !== null) - Number(b.equip!.blockedReason !== null) ||
        statSum(b.equip!.stats) - statSum(a.equip!.stats) ||
        a.equip!.requiredLevel - b.equip!.requiredLevel ||
        a.name.localeCompare(b.name),
    );
}

const button =
  "shrink-0 rounded border border-rule/70 px-2 py-0.5 sign text-[12.5px] text-ink-soft hover:border-forest hover:text-forest-deep disabled:opacity-40";

/**
 * Every gear slot in a small card at the top of the Inventory tab: a button a
 * slot, saying what is worn there, that drops down a menu of it — what is worn,
 * with Unequip, and the bag's pieces for the slot, each with Equip when the game
 * would put it on now (or what it waits for) and how its points in all compare
 * with what is worn. Equip best puts on, slot by slot, the best piece the game
 * takes where it beats what is worn, the best being the most points in all.
 *
 * It was a full-width panel under the bag until 2026-12-11; it is up top now,
 * condensed, with a dropdown for each slot.
 * Whether equipping into a filled slot hands the old piece back to the bag is
 * the game's to say; not yet seen.
 */
export function GearCard({
  gear,
  items,
  busy,
  locked,
  note,
  onEquip,
  onUnequip,
  onEquipBest,
  onPick,
  className = "",
}: {
  gear: WornSlot[];
  items: ItemInfo[] | null;
  busy: string | null;
  locked: boolean;
  note: { bad: boolean; text: string } | null;
  onEquip: (it: ItemInfo) => void;
  onUnequip: (w: WornSlot) => void;
  onEquipBest: (pieces: ItemInfo[]) => void;
  onPick: (id: string) => void;
  className?: string;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const root = useRef<HTMLElement>(null);
  const menuBase = useId();

  // One menu open at a time: shut by a press anywhere else, or by Escape — which hands the focus back to its slot.
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      root.current?.querySelector<HTMLElement>(`[data-slot="${open}"]`)?.focus();
      setOpen(null);
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  const best = gear.flatMap((w) => {
    const top = piecesFor(items, w.slot).find((i) => i.equip!.blockedReason === null);
    return top && (!w.item || statSum(top.equip!.stats) > statSum(w.stats)) ? [top] : [];
  });
  const filled = gear.filter((w) => w.item).length;
  // What everything worn adds up to: the game's own numbers for each piece, summed.
  const totals = STATS.map((k) => [k, gear.reduce((n, w) => n + (w.stats?.[k] ?? 0), 0)] as const)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${cap(k).slice(0, 3)} ${n}`)
    .join(" · ");
  const head = "px-1.5 font-mono text-[11px] uppercase tracking-[0.12em] text-ink-soft";

  return (
    <section ref={root} className={`rounded-md border border-rule/70 bg-panel ${className}`}>
      <header className="flex items-center justify-between gap-2 border-b border-rule/70 px-3 py-2">
        <div className="min-w-0">
          <h2 className="sign text-[16px] leading-tight text-ink">Gear</h2>
          <p className="truncate text-[12px] text-ink-soft" title="What is worn adds up to this, by the game's numbers for each piece">
            {gear.length ? `${filled} of ${gear.length} worn${totals ? ` · ${totals}` : ""}` : "Loading…"}
          </p>
        </div>
        {best.length && !locked ? (
          <button
            type="button"
            onClick={() => onEquipBest(best)}
            disabled={busy !== null}
            title={`Put on ${best.map((i) => i.name).join(", ")}`}
            className={button}
          >
            Equip best ({best.length})
          </button>
        ) : null}
      </header>
      <div className="p-2">
        {locked ? <p className="mb-1.5 px-1 text-[12.5px] text-ink-soft">A live event holds the agent: nothing goes on or off until it ends.</p> : null}
        <ul className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          {gear.map((w, i) => {
            const pieces = piecesFor(items, w.slot);
            const better = best.find((b) => b.equip!.slot === w.slot);
            const changing = busy === `unequip:${w.slot}` || pieces.some((p) => busy === `equip:${p.id}`);
            const isOpen = open === w.slot;
            const menuId = `${menuBase}-${w.slot}`;
            // Menus on the right-hand slots open leftwards, so none runs off the card's side.
            const align = `${i % 2 === 1 ? "right-0" : "left-0"} ${i % 4 >= 2 ? "sm:left-auto sm:right-0" : "sm:left-0 sm:right-auto"}`;
            return (
              <li key={w.slot} className="relative">
                <button
                  type="button"
                  data-slot={w.slot}
                  onClick={() => setOpen(isOpen ? null : w.slot)}
                  aria-expanded={isOpen}
                  aria-controls={menuId}
                  title={`${cap(w.slot)}: ${w.item ? `${w.item.name}${statText(w.stats) ? ` (${statText(w.stats)})` : ""}` : "nothing worn"} — ${
                    pieces.length ? `${pieces.length} in the bag for it` : "none in the bag for it"
                  }${better ? `; ${better.name} is better` : ""}`}
                  className={`relative flex h-[56px] w-full items-center gap-2 rounded border pl-1.5 pr-1 text-left transition-colors ${
                    isOpen ? "border-forest bg-forest/10" : "border-rule/60 bg-panel-2/40 hover:border-forest"
                  }`}
                >
                  {w.item ? (
                    <ItemSprite icon={w.item.icon} name={w.item.name} size={26} />
                  ) : (
                    <span aria-hidden="true" className="h-[26px] w-[26px] shrink-0 rounded border border-dashed border-rule/60" />
                  )}
                  {/* Slot, name and points on three lines, so the name has the width; the ▾ sits in the corner. */}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1 pr-3">
                      <span className="truncate font-mono text-[10px] uppercase leading-[12px] tracking-[0.12em] text-ink-soft">{cap(w.slot)}</span>
                      {better ? (
                        <span aria-label="A better piece is in the bag" className="shrink-0 text-[9px] leading-[12px] text-forest-deep">
                          ▲
                        </span>
                      ) : null}
                    </span>
                    <span className={`block truncate text-[13px] leading-[16px] ${w.item ? "text-ink" : "text-ink-soft/70"}`}>
                      {changing ? "…" : (w.item?.name ?? "Empty")}
                    </span>
                    <span className="block truncate text-[11px] leading-[13px] text-forest-deep">{statText(w.stats) || " "}</span>
                  </span>
                  <svg
                    width="10"
                    height="10"
                    viewBox="0 0 10 10"
                    aria-hidden="true"
                    className={`absolute right-1 top-1.5 text-ink-soft transition-transform ${isOpen ? "rotate-180" : ""} ${pieces.length || w.item ? "" : "opacity-30"}`}
                  >
                    <path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>

                {isOpen ? (
                  <div
                    id={menuId}
                    className={`absolute top-full z-30 mt-1 w-[min(22rem,calc(100vw-2.5rem))] rounded-md border border-rule bg-panel shadow-[0_10px_30px_rgba(0,0,0,0.45)] ${align}`}
                  >
                    <div className="max-h-[min(60vh,26rem)] overflow-y-auto p-1.5">
                      <p className={head}>{cap(w.slot)} · worn</p>
                      {w.item ? (
                        <div className="flex items-center gap-2 rounded px-1.5 py-1">
                          <button
                            type="button"
                            onClick={() => {
                              onPick(w.item!.id);
                              setOpen(null);
                            }}
                            title={`Open ${w.item.name}`}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left hover:underline"
                          >
                            <ItemSprite icon={w.item.icon} name={w.item.name} size={24} />
                            <span className="min-w-0 truncate text-[14px]">{w.item.name}</span>
                          </button>
                          <span className="shrink-0 text-[12px] text-forest-deep">{statText(w.stats)}</span>
                          {!locked ? (
                            <button
                              type="button"
                              onClick={() => {
                                onUnequip(w);
                                setOpen(null);
                              }}
                              disabled={busy !== null}
                              title="Take it off and put it back in the bag"
                              className={button}
                            >
                              Unequip
                            </button>
                          ) : null}
                        </div>
                      ) : (
                        <p className="px-1.5 py-1 text-[13px] text-ink-soft">Nothing worn.</p>
                      )}
                      <p className={`${head} mt-1.5 border-t border-rule/40 pt-1.5`}>In the bag · {pieces.length}</p>
                      {pieces.length ? (
                        <ul>
                          {pieces.map((p) => {
                            const e = p.equip!;
                            const diff = w.item ? statSum(e.stats) - statSum(w.stats) : 0;
                            return (
                              <li key={p.id} className="flex items-center gap-2 rounded px-1.5 py-1 hover:bg-panel-2/60">
                                <button
                                  type="button"
                                  onClick={() => {
                                    onPick(p.id);
                                    setOpen(null);
                                  }}
                                  title={`Open ${p.name}`}
                                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                >
                                  <ItemSprite icon={p.icon} name={p.name} size={24} />
                                  <span className="min-w-0 truncate text-[14px]">
                                    {p.name}
                                    {p.quantity > 1 ? <span className="text-ink-soft"> ×{p.quantity.toLocaleString()}</span> : null}
                                  </span>
                                </button>
                                <span className="shrink-0 text-right text-[12px] text-ink-soft">
                                  {statText(e.stats)}
                                  {diff ? (
                                    <span className={diff > 0 ? "text-forest-deep" : "text-danger"} title="Points in all, against what is worn">
                                      {" "}
                                      ({diff > 0 ? "+" : "−"}
                                      {Math.abs(diff)})
                                    </span>
                                  ) : null}
                                </span>
                                {e.blockedReason === null ? (
                                  locked ? null : (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        onEquip(p);
                                        setOpen(null);
                                      }}
                                      disabled={busy !== null}
                                      className={button}
                                    >
                                      Equip
                                    </button>
                                  )
                                ) : (
                                  <span className="shrink-0 text-right text-[12px] text-danger" title={e.blockedReason}>
                                    {cap(e.skill)} {e.requiredLevel}
                                    <span className="text-ink-soft"> (at {e.level})</span>
                                  </span>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <p className="px-1.5 py-1 text-[13px] text-ink-soft">None in the bag for this slot.</p>
                      )}
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
        {note ? <p className={`mt-1.5 px-1 text-[12.5px] leading-snug ${note.bad ? "text-danger" : "text-ink-soft"}`}>{note.text}</p> : null}
      </div>
    </section>
  );
}
