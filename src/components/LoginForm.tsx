"use client";

import { useCallback, useState } from "react";

/**
 * Where to go once signed in: `from` as the browser itself reads it against
 * this server's address, and only if that lands on this server — else home.
 *
 * A path that starts with "/" is not enough. "//elsewhere.example" and
 * "/\elsewhere.example" are other sites to a browser, and it drops tabs and
 * newlines anywhere in an address before reading it, so "/<tab>/elsewhere" is
 * one too — and a link like that, followed by a password typed in good faith,
 * would land the operator on a page that could ask for it again. Resolving
 * with the same parser the navigation uses means the check and the journey
 * cannot disagree. The resolved address itself is what is followed: its path
 * rebuilt into a string can start with "//" all over again.
 */
function backHere(from: string): string {
  try {
    const target = new URL(from, window.location.origin);
    return target.origin === window.location.origin ? target.href : "/";
  } catch {
    return "/";
  }
}

/**
 * Signing in, or setting the password the first time. One form: the only
 * difference is which word is on the button and whether the server is being
 * told to create rather than check.
 */
export function LoginForm({ setup, from }: { setup: boolean; from: string }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setBusy(true);
      setError(null);
      try {
        const res = await fetch("/api/auth", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(setup ? { action: "setup", password } : { password }),
        });
        const body = (await res.json()) as { error?: string };
        if (!res.ok) throw new Error(body.error ?? "That did not work.");
        // A full load rather than a router push: the cookie is new, and every
        // server component on the way in needs to be rendered with it.
        window.location.href = backHere(from);
      } catch (err) {
        setError(err instanceof Error ? err.message : "That did not work.");
        setBusy(false);
      }
    },
    [password, setup, from],
  );

  return (
    <form onSubmit={submit} className="space-y-3">
      <input
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder={setup ? "Choose a password" : "Password"}
        aria-label="Password"
        autoComplete={setup ? "new-password" : "current-password"}
        autoFocus
        className="min-h-11 w-full rounded border border-rule bg-panel px-3 text-[14px] placeholder:text-ink-soft/60 focus:border-forest focus:outline-none"
      />
      <button
        type="submit"
        disabled={busy || password.length === 0}
        className="min-h-11 w-full rounded border border-forest bg-forest/10 px-4 sign text-[14px] text-forest-deep disabled:opacity-40"
      >
        {busy ? "…" : setup ? "Set password" : "Sign in"}
      </button>
      {error ? <p className="text-[12px] text-danger">{error}</p> : null}
    </form>
  );
}
