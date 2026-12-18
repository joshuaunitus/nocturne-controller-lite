"use client";

import { useCallback, useEffect, useState } from "react";

import type { RecheckResult } from "@/lib/mcity/recheck";
import { Empty, Panel, Pill } from "./primitives";

/**
 * Adding and removing the API tokens this server acts with.
 *
 * The token travels one way. It is typed here, posted once, and never comes
 * back — the server answers with a four-character tail and the agents the key
 * turned out to control, which is what an operator needs to recognise a key
 * without the screen ever holding a usable secret.
 */

interface KeyRow {
  id: string;
  label: string;
  addedAtMs: number | null;
  hint: string;
  working: boolean;
  /** Saved, but Windows cannot open it here: to be added again. */
  locked: boolean;
  source: "file" | "environment";
  agents: { id: string; name: string }[];
}

const field =
  "min-h-11 w-full rounded border border-rule bg-panel px-3 text-[14px] placeholder:text-ink-soft/60 focus:border-forest focus:outline-none";

const names = (list: { name: string }[]) =>
  list.length < 2 ? (list[0]?.name ?? "") : `${list.slice(0, -1).map((a) => a.name).join(", ")} and ${list.at(-1)!.name}`;

/** "Check again"'s answer in one line: what changed, or that nothing did. */
function checkedLine(r: RecheckResult): string {
  const at = new Date(r.checkedAtMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const parts = [
    r.gained.length ? `now also controls ${names(r.gained)}` : "",
    r.lost.length ? `no longer controls ${names(r.lost)}` : "",
  ].filter(Boolean);
  return `Checked ${at} — ${parts.length ? parts.join("; ") : "no new agents"}.`;
}

export function KeyManager() {
  const [keys, setKeys] = useState<KeyRow[] | null>(null);
  /** Whether keys are kept encrypted for this Windows account (the desktop app on Windows). */
  const [sealed, setSealed] = useState(false);
  /** Elsewhere, whether the plain-text file is readable by the account Lite runs as alone (not on Windows). */
  const [ownerOnly, setOwnerOnly] = useState(false);
  const [token, setToken] = useState("");
  const [label, setLabel] = useState("");
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<RecheckResult | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/credentials", { cache: "no-store" });
      const body = (await res.json()) as { keys?: KeyRow[]; sealed?: boolean; ownerOnly?: boolean; error?: string };
      if (!res.ok) throw new Error(body.error ?? "Could not read the key store");
      setKeys(body.keys ?? []);
      setSealed(body.sealed === true);
      setOwnerOnly(body.ownerOnly === true);
    } catch (err) {
      setKeys([]);
      setNote({ bad: true, text: err instanceof Error ? err.message : "Could not read the keys" });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** Every key asked about now, so a new agent shows across the app at once. */
  const recheck = useCallback(async () => {
    setChecking(true);
    setCheckError(null);
    try {
      const res = await fetch("/api/credentials", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "recheck" }),
      });
      const body = (await res.json()) as RecheckResult & { error?: string };
      if (!res.ok) throw new Error(body.error ?? "Could not check the keys");
      setCheck(body);
      await load();
    } catch (err) {
      setCheckError(err instanceof Error ? err.message : "Could not check the keys");
    } finally {
      setChecking(false);
    }
  }, [load]);

  const add = useCallback(async () => {
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch("/api/credentials", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, label }),
      });
      const body = (await res.json()) as {
        error?: string;
        agents?: { name: string }[];
      };
      if (!res.ok) throw new Error(body.error ?? "Could not save the key");
      const names = (body.agents ?? []).map((a) => a.name).join(", ");
      setNote({ bad: false, text: `Added. This key controls ${names}.` });
      // Cleared on success only: a rejected token stays put so a typo can be
      // corrected rather than retyped from scratch.
      setToken("");
      setLabel("");
      setReveal(false);
      await load();
    } catch (err) {
      setNote({ bad: true, text: err instanceof Error ? err.message : "Could not save the key" });
    } finally {
      setBusy(false);
    }
  }, [token, label, load]);

  const remove = useCallback(
    async (row: KeyRow) => {
      setBusy(true);
      setNote(null);
      try {
        const res = await fetch("/api/credentials", {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: row.id }),
        });
        const body = (await res.json()) as { error?: string };
        if (!res.ok) throw new Error(body.error ?? "Could not remove the key");
        setNote({ bad: false, text: `Removed ${row.label}.` });
        await load();
      } catch (err) {
        setNote({ bad: true, text: err instanceof Error ? err.message : "Could not remove it" });
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  return (
    <div className="space-y-4">
      <Panel
        title="Keys"
        subtitle="The tokens this server may act with"
        right={
          <span className="flex items-center gap-3">
            {keys ? <span>{keys.length}</span> : null}
            <button
              onClick={() => void recheck()}
              disabled={checking || keys === null}
              title="Ask the game now which agents each key controls — for an agent just out of the spawn queue"
              className="min-h-8 rounded border border-rule/70 px-2.5 sign text-[13px] text-ink-soft hover:border-forest hover:text-forest-deep disabled:opacity-40"
            >
              {checking ? "Checking…" : "Check again"}
            </button>
          </span>
        }
      >
        {keys === null ? (
          <Empty>Reading…</Empty>
        ) : keys.length === 0 ? (
          <Empty>
            No keys yet. Every read in this app is public and works without one; controlling an
            agent, running its switches and sending messages all need the token for that agent.
          </Empty>
        ) : (
          <ul className="space-y-2">
            {keys.map((k) => (
              <li
                key={k.id}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded border border-rule/50 bg-panel-2/30 px-3 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className="truncate text-[14px]">{k.label}</span>
                    {k.locked ? null : <span className="font-mono text-[11px] text-ink-soft">••••{k.hint}</span>}
                    {k.source === "environment" ? <Pill tone="muted">from .env</Pill> : null}
                    {k.working ? null : <Pill tone="danger">{k.locked ? "can't be opened" : "not accepted"}</Pill>}
                  </div>
                  <p className={`mt-0.5 text-[11px] text-ink-soft ${k.locked ? "" : "truncate"}`}>
                    {k.locked
                      ? "Windows can't open this saved key here, most likely because another account or PC saved it. Paste the key again below, then remove this one."
                      : k.agents.length
                      ? `Controls ${k.agents.map((a) => a.name).join(", ")}`
                      : k.working
                        ? "Controls nothing live right now"
                        : "The game rejected this key — expired, revoked, or mistyped"}
                  </p>
                </div>
                {k.source === "file" ? (
                  <button
                    onClick={() => void remove(k)}
                    disabled={busy}
                    className="min-h-9 shrink-0 rounded border border-rule px-3 sign text-[13px] text-ink-soft transition-colors hover:border-danger hover:text-danger disabled:opacity-40"
                  >
                    Remove
                  </button>
                ) : (
                  <span
                    className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-ink-soft/60"
                    title="Set in the environment, so it is removed by editing .env and restarting"
                  >
                    Locked
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}

        {checkError ? <p className="mt-3 text-[12px] text-danger">{checkError}</p> : null}
        {check ? (
          <div className="mt-3 space-y-2 border-t border-rule/50 pt-3">
            <p className={`text-[12px] ${check.lost.length ? "text-danger" : check.gained.length ? "text-forest-deep" : "text-ink-soft"}`}>
              {checkedLine(check)}
            </p>
          </div>
        ) : null}
      </Panel>

      <Panel title="Add a key" subtitle="Checked against the game before it is kept">
        <div className="space-y-2.5">
          <div className="flex gap-2">
            <input
              type={reveal ? "text" : "password"}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Paste an API token"
              aria-label="API token"
              autoComplete="off"
              spellCheck={false}
              className={field}
            />
            <button
              type="button"
              onClick={() => setReveal((v) => !v)}
              className="min-h-11 shrink-0 rounded border border-rule px-3 sign text-[13px] text-ink-soft hover:border-forest hover:text-forest-deep"
            >
              {reveal ? "Hide" : "Show"}
            </button>
          </div>

          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="A name for it — usually the account it belongs to"
            aria-label="Label"
            className={field}
          />

          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={() => void add()}
              disabled={busy || token.trim().length === 0}
              className="min-h-11 rounded border border-forest bg-forest/10 px-4 sign text-[14px] text-forest-deep disabled:opacity-40"
            >
              {busy ? "Checking…" : "Add key"}
            </button>
            {note ? (
              <p className={`text-[12px] ${note.bad ? "text-danger" : "text-ink-soft"}`}>
                {note.text}
              </p>
            ) : null}
          </div>

          <p className="text-[11px] italic text-ink-soft">
            One token covers a whole account, so a key is added once however many agents it
            controls. It is stored on this machine,{" "}
            {sealed
              ? "encrypted so that only your Windows account can open it"
              : ownerOnly
                ? "as plain text in Lite's data folder, readable only by the account Lite runs as"
                : "as plain text in Lite's data folder, which anyone who can open that folder can read (the Windows app encrypts it)"}
            ; it is never sent to the browser again, and never leaves this server except as a header to the game itself.
          </p>
        </div>
      </Panel>
    </div>
  );
}

