import { NextResponse } from "next/server";
import { readFleetBags } from "@/lib/mcity/fleet-bags";

export const dynamic = "force-dynamic";

/**
 * What each of our agents carries, for the Inventory tab's look across bags
 * (fleet-bags.ts). `?fresh=a,b` reads those bags again whatever the age of
 * their last read: the two sides of a send, just after it.
 */
export async function GET(req: Request) {
  const fresh = (new URL(req.url).searchParams.get("fresh") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 4);
  try {
    return NextResponse.json(await readFleetBags(fresh), { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "The bags could not be read." }, { status: 500 });
  }
}
