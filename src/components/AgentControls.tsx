"use client";

import { useControl } from "./useControl";

/**
 * Taking and handing back the agent, beside its name.
 *
 * This used to be a panel at the top of the Control tab explaining itself in
 * two sentences. The explanation only mattered the first time; what matters
 * every other time is whether the buttons say Take or Release. So the words
 * are gone and the buttons stand next to the name they act on, visible from
 * every tab rather than only the one.
 */
export function AgentControls({ agentId }: { agentId: string }) {
  const { control, note, busy, post } = useControl(agentId);

  if (!control) return null;
  if (!control.canControl) {
    return (
      <span className="sign rounded border border-rule/70 px-2.5 py-1 text-[12px] text-ink-soft">
        Watch only
      </span>
    );
  }

  const button =
    "sign min-h-9 rounded border px-3 text-[13px] transition-colors disabled:opacity-40";

  return (
    <span className="flex flex-wrap items-center gap-2">
      {control.waiting ? (
        <span title={control.waiting.why} className="text-[12px] text-amber">
          Waiting for the game
        </span>
      ) : null}
      {/* Waited for, it is still ours to let go of: Release is how that is called off. */}
      {control.armed || control.waiting ? (
        <button
          onClick={() =>
            post("release", { op: "release" }, "Control released — the city is driving again.", true)
          }
          disabled={busy !== null}
          title="Hand control back — the city drives again. Its switches go off and its craft queue is dropped"
          className={`${button} border-rule text-ink hover:border-forest`}
        >
          {busy === "release" ? "…" : "Release"}
        </button>
      ) : (
        <button
          onClick={() => post("arm", { op: "arm" }, "You have control.", true)}
          disabled={busy !== null}
          className={`${button} border-forest bg-forest font-bold text-paper`}
        >
          {busy === "arm" ? "…" : "Take control"}
        </button>
      )}

      {/* Quiet when it works, because the buttons themselves report the state.
          A refusal still has to be said out loud. */}
      {note?.tone === "danger" ? (
        <span className="text-[11px] text-danger">{note.text}</span>
      ) : null}
    </span>
  );
}
