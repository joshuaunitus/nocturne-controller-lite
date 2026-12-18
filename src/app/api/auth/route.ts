import { NextResponse } from "next/server";

import {
  MIN_PASSWORD,
  SESSION_COOKIE,
  envPasswordProblem,
  isPasswordSet,
  issueSession,
  setPassword,
  verifyPassword,
} from "@/lib/mcity/auth";
import { addressOf, admitSignIn } from "@/lib/mcity/sign-in-limits";

/**
 * Signing in, signing out, and setting the password in the first place.
 *
 * Open to unauthenticated callers by necessity — it is the way in — so the
 * setup branch is the one that needs care: it may only run while no password
 * exists, or it would be a way to replace one.
 */

export const dynamic = "force-dynamic";

const TOO_SHORT = MIN_PASSWORD;
/** A wrong password is answered this much late (sign-in-limits.ts counts the tries themselves). */
const WRONG_ANSWER_MS = 1_000;

function isHttps(req: Request): boolean {
  const forwarded = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (forwarded) return forwarded === "https";
  return new URL(req.url).protocol === "https:";
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    password?: unknown;
    action?: unknown;
  };
  const password = typeof body.password === "string" ? body.password : "";

  if (body.action === "setup") {
    // Once a password exists this route will not replace it. Whoever is asking
    // has not proved they are the operator, and "set a password" would
    // otherwise read as "take the server over".
    if (await isPasswordSet()) {
      return NextResponse.json(
        { error: "A password is already set. Sign in with it instead." },
        { status: 409 },
      );
    }
    if (password.length < TOO_SHORT) {
      return NextResponse.json(
        { error: `Use at least ${TOO_SHORT} characters.` },
        { status: 400 },
      );
    }
    await setPassword(password);
  } else {
    const problem = envPasswordProblem();
    if (problem) return NextResponse.json({ error: problem }, { status: 403 });
    const turn = admitSignIn(addressOf(req));
    if (!turn.ok) {
      const minutes = Math.ceil(turn.waitMs / 60_000);
      return NextResponse.json(
        { error: `Too many tries at the password. Wait ${minutes} min, then try again.` },
        { status: 429, headers: { "retry-after": String(Math.ceil(turn.waitMs / 1000)) } },
      );
    }
    const right = await verifyPassword(password);
    turn.done(right);
    if (!right) {
      await new Promise((r) => setTimeout(r, WRONG_ANSWER_MS));
      return NextResponse.json({ error: "That is not the password." }, { status: 401 });
    }
  }

  const session = await issueSession();
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, session.value, {
    httpOnly: true,
    sameSite: "strict",
    // Secure exactly when the connection is HTTPS — directly, or through a
    // reverse proxy that terminates TLS and says so. It used to follow the
    // Host instead, which marked the cookie Secure on a plain-HTTP LAN
    // address; a browser refuses to store one there, so signing in answered
    // "ok" and then led straight back to the login page.
    secure: isHttps(req),
    path: "/",
    maxAge: session.maxAgeSeconds,
  });
  return res;
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
  return res;
}
