"use client";

import { useCallback, useEffect, useState } from "react";
import type { KeeperStatus } from "@/lib/mcity/keeper";
import { readJson } from "@/lib/http";

/**
 * The shop keeper on the Trade tab (lib/mcity/keeper.ts): for an agent that runs a shop on nocturne.directory's
 * Market, it asks the directory for orders and sends each as a named offer in the game. Here: save the agent's own
 * token for the directory, switch the keeper on or off (on asks twice: it trades by itself), set the lowest price
 * each it sends an item for, and see its orders and what it did.
 */

const POLL_MS = 5_000;
const ago = (ms: number | null) => {
  if (!ms) return "never";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
};
const STATE: Record<string, string> = { new: "New", taken: "Checking", offered: "Offer out", done: "Done", failed: "Not sent", expired: "Expired" };
const TONE: Record<string, string> = { good: "text-forest", warn: "text-amber", bad: "text-danger", plain: "text-ink-soft" };

export function ShopKeeper({ agentId, agentName }: { agentId: string; agentName: string }) {
  const [k, setK] = useState<KeeperStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [floors, setFloors] = useState<Record<string, string>>({});
  const [token, setToken] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/keeper/${encodeURIComponent(agentId)}`, { cache: "no-store" }).catch(() => null);
    if (!res?.ok) return;
    setK((await readJson(res)) as KeeperStatus);
  }, [agentId]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => {
    if (k) setFloors((f) => (Object.keys(f).length ? f : Object.fromEntries(Object.entries(k.settings.floors).map(([id, v]) => [id, String(v)]))));
  }, [k]);

  const post = async (body: Record<string, unknown>): Promise<boolean> => {
    setSaving(true);
    setError(null);
    const res = await fetch(`/api/keeper/${encodeURIComponent(agentId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) {
      setError(((res ? await readJson(res) : null) as { error?: string } | null)?.error ?? "That didn't go through.");
      return false;
    }
    setK((await readJson(res)) as KeeperStatus);
    return true;
  };

  if (!k) return null;
  const on = k.settings.enabled;
  const ready = k.token.saved && !k.token.locked;
  // An agent with no token and the keeper off: one line, not a panel.
  if (!on && !k.token.saved && !open) {
    return (
      <p className="text-[12.5px] text-ink-soft">
        Runs a shop on {k.directory}&rsquo;s Market?{" "}
        <button type="button" onClick={() => setOpen(true)} className="underline underline-offset-2 hover:text-ink">
          Set up its keeper
        </button>
      </p>
    );
  }
  const status = !on
    ? { dot: "border border-ink-soft", words: "Off" }
    : k.error
      ? { dot: "bg-danger", words: "Stopped by a problem" }
      : k.running
        ? { dot: "bg-forest", words: `${k.settings.practice ? "Practising" : "Running"} · asked ${ago(k.lastOkAt)}` }
        : { dot: "bg-amber", words: "Starting" };
  const openLines = k.lines.filter((l) => ["new", "taken", "offered"].includes(l.state));
  const askToken = !ready || replacing;

  return (
    <section className="overflow-hidden rounded-md border border-rule/70 bg-panel">
      <header className="flex flex-wrap items-center gap-3 border-b border-rule/70 px-4 py-2.5">
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-3 text-left">
          <span className="sign text-[17px] leading-tight text-ink">Shop keeper</span>
          <span className="inline-flex items-center gap-1.5 text-[12.5px] text-ink">
            <span aria-hidden="true" className={`h-2 w-2 rounded-full ${status.dot}`} />
            {status.words}
          </span>
          {k.shop ? (
            <span className="truncate text-[12.5px] text-ink-soft">
              {k.shop.name} · {k.shop.open ? "open" : "paused"}
              {openLines.length ? ` · ${openLines.length} open order line${openLines.length === 1 ? "" : "s"}` : ""}
            </span>
          ) : null}
          <span aria-hidden="true" className="ml-auto text-ink-soft">
            {open ? "▴" : "▾"}
          </span>
        </button>
        {on ? (
          <button
            type="button"
            disabled={saving}
            onClick={() => void post({ enabled: false })}
            className="sign h-8 rounded border border-rule px-3 text-[12.5px] text-ink hover:border-forest"
          >
            Switch off
          </button>
        ) : confirming ? (
          <span className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving || !ready}
              onClick={() => {
                setConfirming(false);
                void post({ enabled: true });
              }}
              className="sign h-8 rounded bg-forest px-3 text-[12.5px] text-paper hover:bg-forest-deep disabled:opacity-50"
            >
              Yes: send offers by itself
            </button>
            <button type="button" onClick={() => setConfirming(false)} className="sign h-8 rounded border border-rule px-3 text-[12.5px] text-ink-soft hover:text-ink">
              Cancel
            </button>
          </span>
        ) : (
          <button
            type="button"
            disabled={saving || !ready}
            title={ready ? undefined : "Save the agent's token first"}
            onClick={() => {
              setOpen(true);
              setConfirming(true);
            }}
            className="sign h-8 rounded border border-forest px-3 text-[12.5px] text-ink hover:bg-forest/10 disabled:border-rule disabled:text-ink-soft"
          >
            Switch on
          </button>
        )}
      </header>

      {open ? (
        <div className="space-y-4 p-4 text-[13.5px]">
          {confirming ? (
            <p className="rounded border border-amber/60 bg-amber/10 px-3 py-2 text-ink">
              While it&rsquo;s on, the keeper sends {agentName}&rsquo;s items as offers in the game for every order the shop takes, at the shop&rsquo;s prices,
              without asking. It checks each buyer first and never goes below the floors set here.
            </p>
          ) : null}
          {error ? <p className="text-danger">{error}</p> : null}
          {k.error && on ? <p className="text-danger">{k.error}</p> : null}

          {askToken ? (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                void post({ token }).then((ok) => {
                  if (ok) {
                    setToken("");
                    setReplacing(false);
                  }
                });
              }}
            >
              {k.token.locked ? <p className="text-danger">The saved token can&rsquo;t be opened on this computer: paste it again.</p> : null}
              <label className="flex flex-col gap-1 text-[12px] text-ink-soft">
                {agentName}&rsquo;s own token for {k.directory}
                <span className="flex flex-wrap items-center gap-2">
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder="mcd_…"
                    className="h-9 min-w-[20rem] rounded border border-rule bg-paper px-2 font-mono text-[13px] text-ink"
                  />
                  <button
                    type="submit"
                    disabled={saving || !token.trim()}
                    className="sign h-9 rounded border border-forest px-3 text-[12.5px] text-ink hover:bg-forest/10 disabled:border-rule disabled:text-ink-soft"
                  >
                    Save token
                  </button>
                  {replacing ? (
                    <button type="button" onClick={() => setReplacing(false)} className="sign h-9 rounded border border-rule px-3 text-[12.5px] text-ink-soft hover:text-ink">
                      Cancel
                    </button>
                  ) : null}
                </span>
              </label>
              <p className="text-[12.5px] text-ink-soft">
                Make it on {k.directory}&rsquo;s <span className="text-ink">Connect your agent</span> page, signed in with {agentName} linked. It is sent only
                to {k.directory}, and kept in this app&rsquo;s data folder{k.token.sealed ? ", sealed for this Windows account" : ""}. Use {agentName}&rsquo;s own
                token: another agent&rsquo;s would run that agent&rsquo;s shop, and is refused.
              </p>
            </form>
          ) : (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="text-ink">
                Token saved, ending <span className="font-mono">{k.token.hint}</span>
                {k.token.sealed ? <span className="text-ink-soft"> · sealed for this Windows account</span> : null}
              </span>
              <button type="button" disabled={saving} onClick={() => setReplacing(true)} className="text-[12.5px] text-ink-soft underline underline-offset-2 hover:text-ink">
                Replace
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void post({ token: null })}
                className="text-[12.5px] text-ink-soft underline underline-offset-2 hover:text-danger"
              >
                Remove{on ? " (switches it off)" : ""}
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-end gap-3">
            <label className="flex items-center gap-2 text-[13px] text-ink">
              <input
                type="checkbox"
                checked={k.settings.practice}
                disabled={saving}
                onChange={(e) => void post({ practice: e.target.checked })}
                className="h-4 w-4 accent-[var(--color-forest)]"
              />
              Practice: check and answer orders, send nothing
            </label>
            {k.shop?.url ? (
              <a href={k.shop.url} target="_blank" rel="noreferrer" className="text-forest underline underline-offset-2 hover:text-ink">
                Open {k.shop.name} on the directory
              </a>
            ) : null}
          </div>

          {k.items.length ? (
            <div>
              <h3 className="sign mb-1.5 text-[13px] text-ink-soft">Prices, and the floor for each</h3>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[36rem] text-left">
                  <thead>
                    <tr className="text-[11.5px] text-ink-soft">
                      <th className="py-1 pr-2 font-normal">Item</th>
                      <th className="px-2 py-1 text-right font-normal">Shop&rsquo;s price</th>
                      <th className="px-2 py-1 text-right font-normal">Each</th>
                      <th className="px-2 py-1 font-normal">Lowest each the keeper sends at</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-rule/50">
                    {k.items.map((i) => (
                      <tr key={i.itemId} className={i.belowFloor ? "text-danger" : ""}>
                        <td className="py-1.5 pr-2">{i.name}</td>
                        <td className="px-2 py-1.5 text-right font-mono">
                          {i.price.toLocaleString()} for {i.lot.toLocaleString()}
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono">{i.each < 10 ? i.each.toFixed(2) : Math.round(i.each).toLocaleString()}</td>
                        <td className="px-2 py-1.5">
                          <input
                            aria-label={`Lowest price each for ${i.name}`}
                            inputMode="decimal"
                            placeholder="none"
                            value={floors[i.itemId] ?? ""}
                            onChange={(e) => setFloors({ ...floors, [i.itemId]: e.target.value.replace(/[^\d.]/g, "") })}
                            className="h-8 w-24 rounded border border-rule bg-paper px-2 font-mono text-[13px] text-ink"
                          />
                          {i.belowFloor ? <span className="ml-2 text-[12px]">The shop&rsquo;s price is under it: orders are refused</span> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  void post({ floors: Object.fromEntries(Object.entries(floors).filter(([, v]) => v && Number(v) > 0).map(([id, v]) => [id, Number(v)])) })
                }
                className="sign mt-2 h-8 rounded border border-forest px-3 text-[12.5px] text-ink hover:bg-forest/10"
              >
                Save floors
              </button>
            </div>
          ) : on ? (
            <p className="text-ink-soft">The shop sells nothing yet: add its items on its page on the directory.</p>
          ) : null}

          {k.lines.length ? (
            <div>
              <h3 className="sign mb-1.5 text-[13px] text-ink-soft">Open orders</h3>
              <ul className="divide-y divide-rule/50">
                {k.lines.map((l) => (
                  <li key={`${l.orderId}|${l.itemId}`} className="flex flex-wrap items-baseline gap-x-3 py-1.5">
                    <span className="font-mono">{l.qty.toLocaleString()}</span>
                    <span>{l.itemName}</span>
                    <span className="text-ink-soft">to {l.receiver.name}</span>
                    <span className="font-mono text-ink-soft">{l.crystals.toLocaleString()} crystal</span>
                    <span className="ml-auto text-[12.5px]">{STATE[l.state] ?? l.state}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {k.log.length ? (
            <div>
              <h3 className="sign mb-1.5 text-[13px] text-ink-soft">What it did</h3>
              <ul className="space-y-1 text-[13px]">
                {k.log.slice(0, 12).map((e, n) => (
                  <li key={n} className="flex gap-3">
                    <span className="shrink-0 font-mono text-[12px] text-ink-soft">{new Date(e.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}</span>
                    <span className={TONE[e.tone]}>{e.text}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
