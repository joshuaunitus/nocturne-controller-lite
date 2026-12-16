import { NextResponse } from "next/server";

import {
  SESSION_COOKIE,
  isPasswordSet,
  issueSession,
  setPassword,
  verifyPassword,
} from "@/lib/mcity/auth";

/**
 * Signing in, signing out, and setting the password in the first place.
 *
 * Open to unauthenticated callers by necessity — it is the way in — so the
 * setup branch is the one that needs care: it may only run while no password
 * exists, or it would be a way to replace one.
 */

export const dynamic = "force-dynamic";

const TOO_SHORT = 8;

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
  } else if (!(await verifyPassword(password))) {
    return NextResponse.json({ error: "That is not the password." }, { status: 401 });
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
