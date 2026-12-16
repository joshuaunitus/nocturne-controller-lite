"use client";

import { useState, type ReactNode } from "react";
import type { ItemIcon } from "@/lib/mcity/item-icons";
import { BlockedReason, SpriteIcon } from "../primitives";

/**
 * One button in the Carried row, from one of the action surface's own
 * fixtures — healing and food so far — so a new usable item needs only an
 * entry here. The name is from its first home, the Pad.
 */
export interface PadItem {
  id: string;
  label: string;
  icon: ItemIcon;
  /** Carried stock, or null when there is nothing sensible to count. */
  count: number | null;
  action: Record<string, unknown>;
  /** Null when it can be used right now. */
  blockedReason: string | null;
  /** Red: health is low enough that this is the press that matters most. */
  danger?: boolean;
  /** Everything the button draws on, one line an item, in a menu beside it. */
  stock: PadStock[];
  menuTitle: string;
  /** Under the menu: how the pick is made, or the last meal. */
  menuNote: string;
}

/** One item behind a Carried button. */
export interface PadStock {
  id: string;
  name: string;
  icon: ItemIcon | null;
  quantity: number;
  /** "Restores 24 health", "Takes 24 off hunger". */
  effect: string;
  /** Use this one in particular — null where the game does the choosing. */
  action: Record<string, unknown> | null;
  /** The one a press of the button itself would use. */
  next?: boolean;
}

/**
 * Carried things to use — healing and food — as a row of icon buttons with a
 * count, each with a menu of what is behind it. It was the foot of the Pad in
 * Controls; it sits in the Panel now, under Doing now, so the Controls hold
 * only what is aimed at the pick.
 */
export function CarriedRow({
  items,
  busy,
  disabled,
  onUse,
  children,
}: {
  items: PadItem[];
  busy: string | null;
  disabled: boolean;
  onUse: (key: string, action: Record<string, unknown>, label: string) => void;
  /** More to press on the same row. */
  children?: ReactNode;
}) {
  // One menu open at a time, under the row.
  const [menu, setMenu] = useState<string | null>(null);
  const open = items.find((i) => i.id === menu && i.stock.length);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5">
        {items.map((item) => {
          const tone = item.danger ? "border-danger bg-danger/10 text-danger" : "border-rule bg-panel text-ink hover:border-forest";
          const hasMenu = item.stock.length > 0;
          return (
            <span key={item.id} className="flex">
              <button
                onClick={() => onUse(item.id, item.action, item.label)}
                disabled={disabled || busy !== null || item.blockedReason !== null}
                aria-label={item.label}
                title={item.blockedReason ?? item.label}
                className={`flex h-10 items-center gap-2 border px-2.5 disabled:opacity-40 ${hasMenu ? "rounded-l" : "rounded"} ${tone}`}
              >
                <SpriteIcon icon={item.icon} size={22} />
                {item.count !== null ? <span className="font-mono text-[13px] tabular-nums">{item.count.toLocaleString()}</span> : null}
              </button>
              {/* Stays pressable when the button is not: what is carried is worth seeing at full health too. */}
              {hasMenu ? (
                <button
                  onClick={() => setMenu((m) => (m === item.id ? null : item.id))}
                  aria-expanded={menu === item.id}
                  aria-label={`What ${item.menuTitle.toLowerCase()} is carried`}
                  title={`What ${item.menuTitle.toLowerCase()} is carried`}
                  className={`flex h-10 w-7 items-center justify-center rounded-r border border-l-0 ${tone}`}
                >
                  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className={`transition-transform ${menu === item.id ? "rotate-180" : ""}`}>
                    <path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              ) : null}
            </span>
          );
        })}
        {children}
      </div>
      {/* An item with nothing behind it says so; one dark only for a moment — full health, not hungry — keeps its reason to the hover. */}
      {items
        .filter((i) => i.blockedReason && (i.count === 0 || !i.stock.length))
        .map((i) => (
          <BlockedReason key={i.id}>
            {i.menuTitle}: {i.blockedReason}
          </BlockedReason>
        ))}
      {open ? (
        <div className="mt-2 rounded border border-rule/50 bg-panel px-2.5 py-2">
          <div className="mb-1 flex items-baseline justify-between gap-2">
            <p className="font-mono text-[12.5px] uppercase tracking-[0.14em] text-ink-soft">{open.menuTitle}</p>
            <span className="font-mono text-[12px] tabular-nums text-ink-soft">{(open.count ?? 0).toLocaleString()} carried</span>
          </div>
          <ul className="divide-y divide-rule/30">
            {open.stock.map((s) => (
              <li key={s.id} className="flex items-center gap-2 py-1.5">
                {s.icon ? <SpriteIcon icon={s.icon} size={22} /> : <span className="h-[22px] w-[22px] shrink-0" />}
                <span className="min-w-0 flex-1">
                  <span className="block text-[14.5px] leading-tight">
                    {s.name}
                    {s.next ? <span className="ml-1.5 rounded border border-forest/50 px-1 align-[1px] sign text-[12px] text-forest-deep">next</span> : null}
                  </span>
                  <span className="block text-[13px] leading-tight text-ink-soft">{s.effect}</span>
                </span>
                <span className="font-mono text-[14px] tabular-nums">{s.quantity.toLocaleString()}</span>
                {s.action ? (
                  <button
                    onClick={() => onUse(`${open.id}:${s.id}`, s.action!, `Use ${s.name}`)}
                    disabled={disabled || busy !== null || open.blockedReason !== null}
                    title={open.blockedReason ?? `Use ${s.name}`}
                    className="h-7 rounded border border-forest bg-forest/10 px-2 sign text-[13px] text-forest-deep disabled:opacity-40"
                  >
                    Use
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-[13px] leading-snug text-ink-soft">{open.menuNote}</p>
        </div>
      ) : null}
    </div>
  );
}
