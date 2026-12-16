import { NextResponse } from "next/server";
import { getLooks } from "@/lib/mcity/looks";

export const dynamic = "force-dynamic";

/**
 * How agents look in the game, as the sheets to stack for each (see
 * lib/mcity/looks.ts): `?ids=a,b` for those agents, null for one with no
 * look to read.
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  try {
    const ids = (q.get("ids") ?? "").split(",").filter(Boolean).slice(0, 200);
    const all = await getLooks();
    return NextResponse.json({ looks: Object.fromEntries(ids.map((id) => [id, all.get(id) ?? null])) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 502 });
  }
}
