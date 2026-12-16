"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ActionSurface } from "@/lib/mcity/actions";
import type { ControlState } from "@/lib/mcity/control";
import type { AutomationConfig } from "@/lib/mcity/automation";
import type { CraftJob, CraftQueueView } from "@/lib/mcity/craft-queue";
import type { Preset } from "@/lib/mcity/presets";
import type { Owner } from "@/lib/mcity/ownership";
import { readJson } from "@/lib/http";

export type Note = { tone: "good" | "warn" | "danger"; text: string } | null;

const POLL_MS = 6000;

/**
 * One read of the control endpoint, shared by every tab that can press a
 * button. Control, Crafting and Trade all need the same surface and the same
 * submit-then-confirm behaviour, and running three copies of it would mean
 * three polls and three different ideas of what the agent is doing.
 */
export function useControl(agentId: string, { paused = false } = {}) {
  const [surface, setSurface] = useState<ActionSurface | null>(null);
  const [control, setControl] = useState<ControlState | null>(null);
  const [pins, setPins] = useState<string[]>([]);
  const [automation, setAutomation] = useState<AutomationConfig | null>(null);
  /** The craft queue's job for this agent, running or last finished. */
  const [craftJob, setCraftJob] = useState<CraftJob | null>(null);
  /** What waits behind it. */
  const [craftQueue, setCraftQueue] = useState<CraftQueueView | null>(null);
  /** Lines the agent keeps ready to say. */
  const [presets, setPresets] = useState<Preset[]>([]);
  /** A placement holding the agent: its switches wait until it lets go. */
  const [heldBy, setHeldBy] = useState<Owner | null>(null);
  const [offline, setOffline] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef<string | null>(null);
  const misses = useRef(0);

  busyRef.current = busy;

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/control/${encodeURIComponent(agentId)}`, {
        cache: "no-store",
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      setSurface(body.surface as ActionSurface | null);
      setControl(body.control as ControlState);
      setPins((body.pins as string[]) ?? []);
      setAutomation((body.automation as AutomationConfig) ?? null);
      setCraftJob((body.craftJob as CraftJob | null) ?? null);
      setCraftQueue((body.craftQueue as CraftQueueView | null) ?? null);
      setPresets((body.presets as Preset[]) ?? []);
      setHeldBy((body.heldBy as Owner | null) ?? null);
      setOffline(Boolean(body.offline));
      misses.current = 0;
    } catch (err) {
      // The observer drops the occasional read. One miss is not worth a red
      // banner over a board that is still perfectly good — say something only
      // once it looks like more than a blip.
      misses.current += 1;
      if (misses.current >= 3) {
        setNote({
          tone: "warn",
          text: `${err instanceof Error ? err.message : "Could not load"} — showing the last good read.`,
        });
      }
    }
  }, [agentId]);

  useEffect(() => {
    setSurface(null);
    setControl(null);
    setNote(null);
    void load();
  }, [agentId, load]);

  useEffect(() => {
    const t = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      // Never refresh mid-submit, or while the caller says to hold still.
      if (busyRef.current || paused) return;
      void load();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [load, paused]);

  /**
    * Says whether it was taken.
    *
    * @param quiet Report only failures. A switch that stays flipped is its own
    *   receipt, and a banner announcing it pushed the whole page down to say
    *   what the switch beside your cursor already showed.
    */
  const post = useCallback(
    async (key: string, body: Record<string, unknown>, success: string, quiet = false): Promise<boolean> => {
      setBusy(key);
      setNote(null);
      try {
        const res = await fetch(`/api/control/${encodeURIComponent(agentId)}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = await readJson(res);
        if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);

        // An action reports what the world actually did, never just that it was
        // accepted. Unconfirmed stays visibly unconfirmed.
        // The game refuses actions it has already accepted, and says why only
        // in its event log. A refusal is not a success with a caveat.
        if (data.status === "failed")
          setNote({ tone: "danger", text: `${success} — refused: ${data.detail}` });
        else if (quiet) setNote(null);
        else if (data.status === "pending")
          setNote({ tone: "warn", text: `${success} — ${data.detail}` });
        else if (data.status === "confirmed")
          setNote({ tone: "good", text: `${success} — ${data.detail}` });
        else setNote({ tone: "good", text: success });
        await load();
        return data.status !== "failed";
      } catch (err) {
        setNote({ tone: "danger", text: err instanceof Error ? err.message : "Action failed" });
        return false;
      } finally {
        setBusy(null);
      }
    },
    [agentId, load],
  );

  const act = useCallback(
    (key: string, action: Record<string, unknown>, label: string) =>
      post(key, { op: "action", action }, label),
    [post],
  );

  return {
    surface,
    control,
    pins,
    setPins,
    automation,
    craftJob,
    craftQueue,
    presets,
    heldBy,
    offline,
    note,
    setNote,
    busy,
    load,
    post,
    act,
  };
}
