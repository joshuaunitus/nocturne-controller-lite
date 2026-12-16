import { NextResponse, type NextRequest } from "next/server";
import { McityError } from "@/lib/mcity/client";
import { buildAgentDirectory, findAgents } from "@/lib/mcity/directory";

export const dynamic = "force-dynamic";

/**
 * Every agent in the city, tagged for the directory's filters. With `?q=`,
 * only those whose name or id fits it, best fit first — a picker's search
 * (`&limit=`, at most 50; `&not=<id>` leaves one out, the sender).
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const q = params.get("q");
  try {
    const body =
      q === null
        ? await buildAgentDirectory()
        : await findAgents(q.slice(0, 80), {
            limit: Math.min(50, Math.max(1, Math.round(Number(params.get("limit")) || 12))),
            not: params.get("not"),
          });
    return NextResponse.json(body, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    const status = err instanceof McityError ? (err.status ?? 502) : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unknown error" },
      { status },
    );
  }
}
