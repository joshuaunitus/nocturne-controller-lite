import { NextResponse } from "next/server";

/**
 * For a container runtime to ask whether the server is up. Open without a
 * session, so it says nothing but that: no agents, no keys, no version.
 */
export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json({ ok: true });
}
