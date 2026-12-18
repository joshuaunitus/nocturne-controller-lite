import { NextResponse } from "next/server";

import { addKey, keysAreSealed, listKeys, removeKey } from "@/lib/mcity/credentials";
import { isAuthorized } from "@/lib/mcity/auth";
import { resolveAgentName } from "@/lib/mcity/agent-names";
import { recheckKeys } from "@/lib/mcity/recheck";

/**
 * The settings screen's back end.
 *
 * A token is only ever written in, never read back: GET returns a summary
 * carrying a four-character tail and the agents the key controls, which is
 * enough to tell two keys apart and nothing anyone could act with.
 */

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const keys = await listKeys();
    // Names rather than raw IDs, so the list says "Ada, Ben, Cleo"
    // instead of three opaque strings.
    const named = await Promise.all(
      keys.map(async (k) => ({
        ...k,
        agents: await Promise.all(
          k.agentIds.map(async (id) => ({ id, name: (await resolveAgentName(id)).name })),
        ),
      })),
    );
    // How the key file is kept, for the page to say so (a peer review, 2026-12-17: it said only "on this machine"):
    // sealed in the Windows app; elsewhere plain text, owner-only (0600) wherever files have modes, which Windows has not.
    return NextResponse.json({ keys: named, sealed: keysAreSealed(), ownerOnly: process.platform !== "win32" });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not read the key store" },
      { status: 500 },
    );
  }
}

export async function POST(req: Request) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  try {
    const body = (await req.json()) as { op?: unknown; token?: unknown; label?: unknown };
    // "Check again": every key asked about now — see recheck.ts.
    if (body.op === "recheck") return NextResponse.json(await recheckKeys());
    if (typeof body.token !== "string") {
      return NextResponse.json({ error: "Paste a token first." }, { status: 400 });
    }
    const result = await addKey(body.token, typeof body.label === "string" ? body.label : "");
    // 400 rather than 500: a rejected token is the operator's typo, not a
    // server fault, and the message says which.
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });

    const agents = await Promise.all(
      result.agentIds.map(async (id) => ({ id, name: (await resolveAgentName(id)).name })),
    );
    return NextResponse.json({ ok: true, agents });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not save the key" },
      { status: 500 },
    );
  }
}

export async function DELETE(req: Request) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  try {
    const { id } = (await req.json()) as { id?: unknown };
    if (typeof id !== "string") {
      return NextResponse.json({ error: "Which key?" }, { status: 400 });
    }
    if (id.startsWith("env-")) {
      return NextResponse.json(
        { error: "That key comes from the environment. Remove it from .env instead." },
        { status: 400 },
      );
    }
    if (!(await removeKey(id))) {
      return NextResponse.json({ error: "No such key." }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not remove the key" },
      { status: 500 },
    );
  }
}
