"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { readJson } from "@/lib/http";

/**
 * Rouses a dormant agent. Waking briefly claims a lease and hands it straight
 * back, so the agent becomes readable again without the operator taking it over.
 */
export function WakeButton({
  agentId,
  onWoken,
  label = "Wake agent",
}: {
  agentId: string;
  onWoken?: () => void;
  label?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function wake() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/control/${encodeURIComponent(agentId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "wake" }),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Could not wake it (${res.status})`);

      // The agent rehydrates a moment after the lease lands.
      await new Promise((r) => setTimeout(r, 2500));
      if (onWoken) onWoken();
      else router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not wake it");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <button
        onClick={wake}
        disabled={busy}
        className="sign min-h-11 rounded border border-forest bg-forest px-5 text-[14px] font-bold text-paper disabled:opacity-40"
      >
        {busy ? "Waking…" : label}
      </button>
      {error ? <p className="mt-2 text-[12px] text-danger">{error}</p> : null}
    </div>
  );
}
