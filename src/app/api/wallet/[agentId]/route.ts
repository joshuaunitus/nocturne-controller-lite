import { NextResponse } from "next/server";
import { isAuthorized } from "@/lib/mcity/auth";
import { McityError } from "@/lib/mcity/client";
import { getWallet, publishWallet } from "@/lib/mcity/control";
import type { WalletAddresses } from "@/lib/mcity/wallet-rules";

export const dynamic = "force-dynamic";

/** The wallet the City shows for an agent: `{ wallet }`, null for none. */
export async function GET(_req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  try {
    return NextResponse.json({ wallet: await getWallet(agentId) }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error" }, { status: 502 });
  }
}

/**
 * Publish the agent's own wallet addresses for the City to show:
 * `{ addresses: { unshieldedAddress, shieldedAddress, dustAddress, cardanoAddress } }`.
 * The game's 400 is an address malformed or for the wrong network; its 409,
 * an address another agent has already published.
 */
export async function POST(req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }
  const { agentId } = await params;
  const body = (await req.json().catch(() => ({}))) as { addresses?: Partial<WalletAddresses> };
  try {
    const wallet = await publishWallet(agentId, (body.addresses ?? {}) as WalletAddresses);
    return NextResponse.json({ wallet });
  } catch (err) {
    const status = err instanceof McityError && err.status ? err.status : 400;
    const why =
      status === 409
        ? "Another agent has already published one of these addresses."
        : err instanceof Error
          ? err.message
          : "Publishing failed.";
    return NextResponse.json({ error: why }, { status: status >= 400 && status < 600 ? status : 400 });
  }
}
