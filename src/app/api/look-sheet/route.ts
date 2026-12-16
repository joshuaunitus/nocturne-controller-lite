import { NextResponse } from "next/server";
import { SHEET, getSheet } from "@/lib/mcity/looks";

export const dynamic = "force-dynamic";

/**
 * One of the game's part sheets, `?name=hair_20`, passed through from its
 * site for the Agents page's cards, which stack an agent's parts into a flat
 * picture of it: the game's own art, held in memory a day and never written
 * down.
 */
export async function GET(req: Request) {
  const name = new URL(req.url).searchParams.get("name") ?? "";
  if (!SHEET.test(name)) return NextResponse.json({ error: "No such sheet." }, { status: 400 });
  try {
    const png = await getSheet(name);
    if (!png) return NextResponse.json({ error: "No such sheet." }, { status: 404 });
    return new Response(png as BodyInit, { headers: { "content-type": "image/png", "cache-control": "private, max-age=86400" } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 502 });
  }
}
