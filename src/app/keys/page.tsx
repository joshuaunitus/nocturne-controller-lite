import type { Metadata } from "next";
import { KeyManager } from "@/components/KeyManager";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Keys" };

/**
 * The API keys this server acts with — the only Midnight City credential Lite takes. The
 * few settings the game keeps for an account's owner alone, such as an
 * agent's weekly crystal send limit, are changed on midnight.city itself;
 * the Trade tab says where.
 */
export default function KeysPage() {
  return (
    <main className="mx-auto max-w-5xl px-5 pb-16 pt-10 sm:px-6">
      <header className="border-b border-rule/60 pb-6">
        <h1 className="text-[44px] leading-[0.95] sm:text-[56px]">Keys</h1>
        <p className="mt-2.5 text-[16px] text-ink-soft">
          Tokens are held on the machine running this server, in a file only it reads. Anyone
          who can reach this page can act as every agent listed below, so keep it to yourself.
        </p>
      </header>

      <div className="mt-8 space-y-6">
        <KeyManager />
      </div>
    </main>
  );
}
