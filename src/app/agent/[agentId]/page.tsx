import Link from "next/link";
import { AgentDesk } from "@/components/AgentDesk";
import { rosterNames } from "@/lib/mcity/roster";
import { buildSnapshot, type AgentSnapshot } from "@/lib/mcity/snapshot";

export const dynamic = "force-dynamic";

export default async function AgentPage({
  params,
  searchParams,
}: {
  params: Promise<{ agentId: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const id = decodeURIComponent((await params).agentId);
  const asked = (await searchParams).tab;
  const tab = Array.isArray(asked) ? asked[0] : (asked ?? null);
  const [read, roster] = await Promise.all([
    buildSnapshot(id).then(
      (snap): { snap: AgentSnapshot | null; error: string | null } => ({ snap, error: null }),
      (err: unknown) => ({ snap: null, error: err instanceof Error ? err.message : "Unknown error" }),
    ),
    rosterNames(),
  ]);

  // One of ours opens among the agent tabs even when it cannot be read — it is
  // dormant, and can be woken from there.
  if (read.snap || roster.some((a) => a.id === id)) {
    return <AgentDesk roster={roster} agentId={id} initial={read.snap} tab={tab} />;
  }

  return (
    <main className="mx-auto max-w-lg px-6 py-16">
      <h1 className="text-[32px] leading-[1]">Could not read that agent</h1>
      <p className="mt-2 text-[13px] text-ink-soft">{read.error}</p>
      <p className="mt-2.5 text-[16px] text-ink-soft">
        Agent <code className="font-mono">{id}</code> may not be live at this observer, and no
        token is configured for it.
      </p>
      <Link
        href="/agents"
        className="mt-6 inline-block min-h-11 rounded border border-rule px-4 py-2.5 sign text-[14px] hover:border-forest hover:text-forest-deep"
      >
        ← Our agents
      </Link>
    </main>
  );
}
