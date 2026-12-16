"use client";

import { useState } from "react";
import type { DirectoryAgent } from "@/lib/mcity/directory";
import { SpriteIcon } from "../primitives";
import { canReceive, RecipientLine, RecipientPicker, shortId } from "../RecipientPicker";
import { ConfirmAction, CRYSTAL, num, WEEKLY_DEFAULT } from "./bits";

/**
 * Crystal sent straight to another agent. Crystal is the one thing that can
 * be sent agent to agent without an offer, so this is how a fresh agent gets
 * funded, how one agent's earnings are gathered onto another, and how anyone
 * else in the city is paid: the picker finds any agent on the map by name or
 * ID, yours first. A word on the weekly limit sits under it (SendLimitNote).
 */
export function SendCrystal({
  agentId,
  crystal,
  locked,
  busy,
  anyBusy,
  onSend,
  children,
}: {
  /** The sender, left out of the picker. */
  agentId: string;
  crystal: number;
  locked: boolean;
  busy: boolean;
  anyBusy: boolean;
  onSend: (recipientAgentId: string, quantity: number, name: string) => void;
  /** The word on the weekly send limit, under the controls. */
  children?: React.ReactNode;
}) {
  const [to, setTo] = useState<DirectoryAgent | null>(null);
  const [amount, setAmount] = useState("");
  const quantity = Math.floor(Number(amount));
  const valid = !!to && canReceive(to) && Number.isFinite(quantity) && quantity >= 1 && quantity <= crystal;
  // Names are shared across the city, so one not ours is named with its id too.
  const toName = to ? (to.mine ? to.name : `${to.name} (${shortId(to.id)})`) : "";

  return (
    <section className="overflow-hidden rounded-md border border-rule/70 bg-panel">
      <header className="flex items-center justify-between gap-2 border-b border-rule/70 px-4 py-2.5">
        <h2 className="sign text-[17px] leading-tight text-ink">Send crystal</h2>
        <span className="flex items-center gap-1 font-mono text-[13px] text-ink-soft tabular-nums">
          <SpriteIcon icon={CRYSTAL} size={16} />
          {num(crystal)}
        </span>
      </header>
      <div className="space-y-2 p-4 pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <RecipientPicker senderId={agentId} value={to} onChange={setTo} disabled={locked || anyBusy} />
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^0-9]/g, ""))}
              inputMode="numeric"
              placeholder="amount"
              aria-label="How much crystal to send"
              disabled={locked || anyBusy}
              className="min-h-9 w-24 rounded border border-rule bg-panel px-2 text-right font-mono text-[15px] tabular-nums disabled:opacity-40"
            />
            <button
              type="button"
              onClick={() => setAmount(String(crystal))}
              disabled={locked || anyBusy || crystal < 1}
              className="min-h-9 rounded border border-rule px-2 sign text-[13px] text-ink-soft hover:border-forest hover:text-forest-deep disabled:opacity-40"
            >
              All
            </button>
            {/* Crystal leaves for good, so it asks twice like any other trade,
                and a change of who or how much puts the question again. */}
            <ConfirmAction
              key={`${to?.id ?? ""}:${quantity}`}
              verb="Send"
              confirmLabel={`${quantity > 0 ? quantity.toLocaleString() : "0"} to ${toName}`}
              disabled={locked || anyBusy || !valid}
              busy={busy}
              onRun={() => to && onSend(to.id, quantity, toName)}
              onArmedChange={() => {}}
            />
          </div>
        </div>
        {to ? (
          <RecipientLine agent={to} />
        ) : (
          <p className="text-[13px] text-ink-soft">Anyone on the map, by name or ID; yours are listed first.</p>
        )}
        {children}
      </div>
    </section>
  );
}

/** The game's own page on crystal transfers and their weekly limit. */
const TRANSFER_GUIDE = "https://midnight.city/docs/gameplay/economy-and-needs";

/**
 * The weekly send limit, said once under the Send controls. Only an agent's
 * owner can read or change it, signed in on midnight.city itself — no API key
 * can — so Lite does neither: it gives the game's own numbers (its docs,
 * "Economy and needs") and where the owner changes it. A send past the limit
 * is the game's to refuse, and the refusal shows like any other. Crystal paid
 * in an agent trade counts against the same limit.
 */
export function SendLimitNote() {
  return (
    <p className="text-[13px] leading-snug text-ink-soft">
      <span className="font-mono text-[12px] uppercase tracking-[0.12em]">Weekly send limit</span> · By default an agent can
      send {WEEKLY_DEFAULT} crystal over any seven days; each send stops counting after seven days. It covers agent trades
      that pay crystal too. To raise it, the agent&apos;s owner changes <span className="text-ink">Weekly crystal limit</span>{" "}
      in the agent&apos;s room on midnight.city — any whole number up to 4,294,967,295. The owner must also have crystal
      transfers switched on.{" "}
      <a href={TRANSFER_GUIDE} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-forest-deep">
        How crystal transfers work
      </a>
    </p>
  );
}
