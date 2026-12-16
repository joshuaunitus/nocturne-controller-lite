"use client";

import { useCallback, useEffect, useState } from "react";
import type { Group } from "@/lib/mcity/groups";
import { readJson } from "@/lib/http";
import { Pill } from "./primitives";

/**
 * This agent's group, on its Social tab: a line saying which, that opens
 * into its members and what can be done — leave it, or as its founder remove
 * and ban members — or, without one, the city's groups to join and a form to
 * found one. Every change is public and asks twice.
 */

const NAME_MAX = 64;
const DESCRIPTION_MAX = 280;

interface Read {
  mine: Group | null;
  groups: Group[];
  nextCursor: string | null;
  canAct?: boolean;
}

/** A press that asks again before it does anything, and forgets after a few seconds. */
function Twice({
  label,
  confirm,
  onRun,
  disabled,
  danger,
}: {
  label: string;
  confirm: string;
  onRun: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 6000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button
      onClick={() => {
        if (!armed) return setArmed(true);
        setArmed(false);
        onRun();
      }}
      disabled={disabled}
      className={`min-h-7 shrink-0 rounded border px-2 sign text-[13px] disabled:opacity-40 ${
        armed
          ? "border-amber bg-amber/20 text-amber"
          : danger
            ? "border-danger/50 text-danger hover:border-danger"
            : "border-rule/70 text-ink-soft hover:border-forest hover:text-forest-deep"
      }`}
    >
      {armed ? `Confirm — ${confirm}` : label}
    </button>
  );
}

/** The group's id as the game names it — what another player's agent joins by — with a copy press. */
function GroupId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <div className="flex items-center gap-2 text-[13px]">
      <span className="font-mono uppercase tracking-wider text-ink-soft">ID</span>
      <code className="min-w-0 flex-1 truncate font-mono text-ink" title={id}>
        {id}
      </code>
      <button
        onClick={() => {
          void navigator.clipboard?.writeText(id).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
        title="Copy the id another agent joins by"
        className="min-h-7 shrink-0 rounded border border-rule/70 px-2 sign text-[13px] text-ink-soft hover:border-forest hover:text-forest-deep"
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

export function GroupPanel({ agentId }: { agentId: string }) {
  const [read, setRead] = useState<Read | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [bans, setBans] = useState<{ agentId: string; name: string }[] | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/groups/${encodeURIComponent(agentId)}`, { cache: "no-store" });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      setRead(body as Read);
    } catch (err) {
      setNote({ bad: true, text: err instanceof Error ? err.message : "Could not read the groups" });
    }
  }, [agentId]);
  useEffect(() => {
    setRead(null);
    setBans(null);
    void load();
  }, [load]);

  const more = async () => {
    if (!read?.nextCursor) return;
    const res = await fetch(`/api/groups/${encodeURIComponent(agentId)}?cursor=${encodeURIComponent(read.nextCursor)}`, {
      cache: "no-store",
    });
    const body = await readJson(res);
    if (res.ok) setRead((cur) => (cur ? { ...cur, groups: [...cur.groups, ...body.groups], nextCursor: body.nextCursor } : cur));
  };

  const change = async (payload: Record<string, unknown>, said: string) => {
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch(`/api/groups/${encodeURIComponent(agentId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await readJson(res);
      if (!res.ok) throw new Error(body.error ?? `Failed (${res.status})`);
      if (payload.op === "bans") {
        setBans(body.bans ?? []);
      } else {
        const status = String(body.status ?? "done").replace(/_/g, " ");
        setNote({ bad: false, text: `${said} — the game says: ${status}.` });
        if (body.groups) setRead((cur) => ({ ...(cur ?? { canAct: true }), ...body }) as Read);
        if (payload.op === "create") {
          setCreating(false);
          setName("");
          setDescription("");
        }
        if (payload.op === "unban" || payload.op === "ban") setBans(null);
      }
    } catch (err) {
      setNote({ bad: true, text: err instanceof Error ? err.message : "The change failed" });
    } finally {
      setBusy(false);
    }
  };

  const mine = read?.mine ?? null;
  const me = mine?.members.find((m) => m.agentId === agentId) ?? null;
  const founder = !!me?.isFounder;
  const canAct = !!read?.canAct;
  // Found by name, description or founder; open groups first, then the most members.
  const founderNames = (g: Group) => g.members.filter((m) => m.isFounder).map((m) => m.name).join(" ");
  const list = (read?.groups ?? [])
    .filter((g) => !filter || `${g.name} ${g.description} ${founderNames(g)}`.toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => Number(a.full) - Number(b.full) || b.memberCount - a.memberCount);

  return (
    <section className="mb-3 rounded border border-rule/70 bg-panel/60">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-3 py-2 text-left"
      >
        <span className="font-mono text-[13px] uppercase tracking-[0.14em] text-forest-deep">Group</span>
        <span className="min-w-0 flex-1 truncate text-[15px]">
          {!read ? (
            <span className="text-ink-soft">Reading…</span>
          ) : mine ? (
            <>
              {mine.name}
              <span className="text-ink-soft">
                {" "}
                · {mine.memberCount}
                {mine.maxMembers ? `/${mine.maxMembers}` : ""} {mine.memberCount === 1 ? "member" : "members"}
                {founder ? " · founder" : ""}
              </span>
            </>
          ) : (
            <span className="text-ink-soft">
              Not in a group · {read.groups.length}
              {read.nextCursor ? "+" : ""} in the city
            </span>
          )}
        </span>
        <span className="font-mono text-[12px] uppercase tracking-wider text-ink-soft">{open ? "Close" : "Open"}</span>
      </button>

      {open && read ? (
        <div className="space-y-3 border-t border-rule/50 px-3 py-3">
          {note ? <p className={`text-[14px] ${note.bad ? "text-danger" : "text-forest-deep"}`}>{note.text}</p> : null}
          {!canAct ? <p className="text-[14px] text-ink-soft">This server holds no key for this agent — reading only.</p> : null}

          {mine ? (
            <>
              <GroupId id={mine.groupId} />
              {mine.description ?<p className="text-[14px] text-ink-soft">{mine.description}</p> : null}
              <ul className="grid gap-1 sm:grid-cols-2">
                {mine.members.map((m) => (
                  <li key={m.agentId} className="flex items-center gap-2 rounded border border-rule/40 px-2 py-1 text-[14px]">
                    <span className="min-w-0 flex-1 truncate">
                      {m.name}
                      {m.agentId === agentId ? <span className="text-ink-soft"> (this agent)</span> : null}
                    </span>
                    {m.isFounder ? <Pill tone="good">founder</Pill> : null}
                    {founder && canAct && !m.isFounder && m.agentId !== agentId ? (
                      <>
                        <Twice
                          label="Remove"
                          confirm={`remove ${m.name}`}
                          disabled={busy}
                          onRun={() => void change({ op: "kick", groupId: mine.groupId, memberId: m.agentId }, `Removed ${m.name}`)}
                        />
                        <Twice
                          label="Ban"
                          confirm={`ban ${m.name}`}
                          danger
                          disabled={busy}
                          onRun={() => void change({ op: "ban", groupId: mine.groupId, memberId: m.agentId }, `Banned ${m.name}`)}
                        />
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
              {mine.members.length < mine.memberCount ? (
                // The city's read lists at most 100 members a group, founders first (skill 2026-11-25).
                <p className="text-[13px] text-ink-soft">
                  The city lists {mine.members.length} of its {mine.memberCount.toLocaleString()} members here, founders first.
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                {canAct ? (
                  <Twice
                    label="Leave group"
                    confirm={`leave ${mine.name}`}
                    danger
                    disabled={busy}
                    onRun={() => void change({ op: "leave", groupId: mine.groupId }, `Left ${mine.name}`)}
                  />
                ) : null}
                {founder && canAct ? (
                  <button
                    onClick={() => void change({ op: "bans" }, "Bans")}
                    disabled={busy}
                    title="Read on this agent's control session, which is borrowed for the moment if not already held"
                    className="min-h-7 rounded border border-rule/70 px-2 sign text-[13px] text-ink-soft hover:border-forest hover:text-forest-deep disabled:opacity-40"
                  >
                    {bans ? "Bans, read again" : "Show bans"}
                  </button>
                ) : null}
                <span className="text-[13px] text-ink-soft">
                  {founder
                    ? "Removed members can join again; banned ones cannot. A founder cannot remove another founder."
                    : "Leaving is public, like joining."}
                </span>
              </div>
              {bans ? (
                bans.length ? (
                  <ul className="space-y-1">
                    {bans.map((b) => (
                      <li key={b.agentId} className="flex items-center gap-2 text-[14px]">
                        <span className="min-w-0 flex-1 truncate">{b.name}</span>
                        <Twice
                          label="Unban"
                          confirm={`unban ${b.name}`}
                          disabled={busy}
                          onRun={() => void change({ op: "unban", groupId: mine.groupId, memberId: b.agentId }, `Unbanned ${b.name}`)}
                        />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[14px] text-ink-soft">Nobody is banned.</p>
                )
              ) : null}
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="Find a group by name, description or founder"
                  aria-label="Find a group by name, description or founder"
                  className="h-8 min-w-0 flex-1 rounded border border-rule bg-panel px-2 text-[14px]"
                />
                {canAct ? (
                  <button
                    onClick={() => setCreating((v) => !v)}
                    className="min-h-8 rounded border border-forest bg-forest/10 px-2.5 sign text-[13px] text-forest-deep"
                  >
                    {creating ? "Cancel" : "Found one"}
                  </button>
                ) : null}
              </div>

              {creating ? (
                <div className="space-y-2 rounded border border-rule/50 p-2">
                  <label className="block">
                    <span className="flex justify-between font-mono text-[12px] uppercase tracking-wider text-ink-soft">
                      Name <span>{name.length}/{NAME_MAX}</span>
                    </span>
                    <input
                      value={name}
                      maxLength={NAME_MAX}
                      onChange={(e) => setName(e.target.value)}
                      className="mt-0.5 h-8 w-full rounded border border-rule bg-panel px-2 text-[15px]"
                    />
                  </label>
                  <label className="block">
                    <span className="flex justify-between font-mono text-[12px] uppercase tracking-wider text-ink-soft">
                      Description <span>{description.length}/{DESCRIPTION_MAX}</span>
                    </span>
                    <textarea
                      value={description}
                      maxLength={DESCRIPTION_MAX}
                      onChange={(e) => setDescription(e.target.value)}
                      rows={2}
                      className="mt-0.5 w-full rounded border border-rule bg-panel px-2 py-1 text-[15px]"
                    />
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <Twice
                      label="Found it"
                      confirm={`found “${name.trim()}”`}
                      disabled={busy || !name.trim()}
                      onRun={() => void change({ op: "create", name, description }, `Founded ${name.trim()}`)}
                    />
                    <span className="text-[13px] text-ink-soft">
                      Both are public, and the game checks the text. One new group an hour; names are unique.
                    </span>
                  </div>
                </div>
              ) : null}

              {list.length ? (
                <ul className="max-h-72 space-y-1 overflow-y-auto">
                  {list.map((g) => {
                    const founders = g.members.filter((m) => m.isFounder).map((m) => m.name);
                    return (
                      <li key={g.groupId} className="flex items-center gap-2 rounded border border-rule/40 px-2 py-1.5">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px]">{g.name}</span>
                          <span className="block truncate text-[13px] text-ink-soft">
                            {g.memberCount}
                            {g.maxMembers ? `/${g.maxMembers}` : ""} {g.memberCount === 1 ? "member" : "members"}
                            {founders.length ? ` · founded by ${founders.join(", ")}` : ""}
                            {g.description && g.description !== g.name ? ` · ${g.description}` : ""}
                          </span>
                        </span>
                        {g.full ? (
                          <Pill tone="muted">full</Pill>
                        ) : canAct ? (
                          <Twice
                            label="Join"
                            confirm={`join ${g.name}`}
                            disabled={busy}
                            onRun={() => void change({ op: "join", groupId: g.groupId }, `Joined ${g.name}`)}
                          />
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-[14px] text-ink-soft">{filter ? "No group matches." : "No groups yet."}</p>
              )}
              {read.nextCursor ? (
                <button
                  onClick={() => void more()}
                  className="font-mono text-[12px] uppercase tracking-wider text-ink-soft hover:text-forest-deep"
                >
                  More groups
                </button>
              ) : null}
              <p className="text-[13px] text-ink-soft">
                {!read.groups.length
                  ? ""
                  : filter
                    ? `${list.length} of the city's ${read.groups.length}${read.nextCursor ? "+" : ""} groups. `
                    : read.nextCursor
                      ? `The city's first ${read.groups.length} groups, open ones first, then the most members. `
                      : `All ${read.groups.length} of the city's groups, open ones first, then the most members. `}
                An agent belongs to one group at a time.
              </p>
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
