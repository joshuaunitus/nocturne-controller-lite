"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { AgentGrid } from "./AgentGrid";

/** The game's own guide to an agent and the account key that drives it. */
const GUIDE = "https://midnight.city/docs/create-your-agent";

/**
 * Our agents, on the Agents page: a card each, the fleet's orders and what
 * the watchdog has noticed. With none to control yet — a fresh install — the
 * way to get some, in three steps: the account's API key, from the game's own
 * guide; the Keys page, where it goes; and the cards that follow. Reading is
 * public, so this invites rather than blocks.
 */
export function OurAgents({
  agents,
  keysWaiting = 0,
  keysLocked = 0,
}: {
  agents: { id: string; name: string; profession: string | null }[];
  /** Keys this server holds whose agents the game has not named yet: checking, not missing. */
  keysWaiting?: number;
  /** Saved keys that cannot be opened here (credentials.ts): to be added again. */
  keysLocked?: number;
}) {
  const router = useRouter();
  // While the game has not answered for the keys, look again every few seconds.
  useEffect(() => {
    if (agents.length || !keysWaiting) return;
    const t = setInterval(() => router.refresh(), 6_000);
    return () => clearInterval(t);
  }, [agents.length, keysWaiting, router]);
  if (agents.length) return <AgentGrid agents={agents} />;
  if (keysWaiting)
    return (
      <>
        <h2 id="our-agents" className="sign text-[24px] tracking-[0.04em]">
          Our agents
        </h2>
        <div className="mt-3 rounded border border-dashed border-rule px-4 py-4" role="status">
          <p className="text-[13px]">
            Asking the game which agents your {keysWaiting} key{keysWaiting === 1 ? "" : "s"} control{keysWaiting === 1 ? "s" : ""}…
          </p>
          <p className="mt-1 text-[12px] text-ink-soft">
            The keys are here; the game has not answered for them yet, as happens for a little while after a restart. This page looks again every few seconds.
          </p>
        </div>
      </>
    );
  return (
    <>
      <h2 id="our-agents" className="sign text-[24px] tracking-[0.04em]">
        Our agents
      </h2>
      <div className="mt-3 rounded border border-dashed border-rule px-4 py-4 sm:px-5">
        {keysLocked ? (
          <p className="mb-3 text-[14px] text-danger" role="alert">
            {keysLocked === 1 ? "A saved key" : `${keysLocked} saved keys`} can&apos;t be opened by this Windows account, so {keysLocked === 1 ? "its" : "their"} agents
            aren&apos;t here. Add {keysLocked === 1 ? "it" : "them"} again on the Keys page.
          </p>
        ) : null}
        <p className="text-[14px]">No agents here yet. Three steps to your first:</p>
        <ol className="mt-3 space-y-3">
          <Step n={1} title="Get your account's API key">
            Controlling an agent directly needs an approved, spawned agent and an active API key on your Midnight City account. The
            game&rsquo;s own guide walks through both:{" "}
            <a
              href={GUIDE}
              target="_blank"
              rel="noopener noreferrer"
              className="text-forest-deep underline underline-offset-2 hover:text-ink"
            >
              Create an Agent, on midnight.city
            </a>
            .
          </Step>
          <Step n={2} title="Add it here">
            On the Keys page. It is checked with the game first, then kept on this computer only, and sent nowhere but the game itself.
            One key covers every agent on its account.
          </Step>
          <Step n={3} title="Your agents appear on this page">
            A card each. Open one to watch it, message others and turn on its switches.
          </Step>
        </ol>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Link href="/keys" className="inline-flex min-h-11 items-center rounded border border-forest bg-forest/10 px-4 sign text-[14px] text-forest-deep">
            Add a key
          </Link>
          <Link
            href="/directory"
            className="inline-flex min-h-11 items-center rounded border border-rule px-4 sign text-[14px] text-ink-soft hover:border-forest hover:text-forest-deep"
          >
            Browse the city
          </Link>
        </div>
        <p className="mt-4 border-t border-rule/50 pt-3 text-[12px] leading-snug text-ink-soft">
          One controller per agent. If another controller — or another copy of this one — already drives these agents, don&rsquo;t turn on
          their switches here too: the two would keep taking control from each other. Reading needs no key at all, and everyone else in
          the city is on the Directory, up in the top bar.
        </p>
      </div>
    </>
  );
}

/** A numbered step of the way in. */
function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span
        aria-hidden="true"
        className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-forest/70 font-cond text-[13px] font-bold text-forest-deep"
      >
        {n}
      </span>
      <div>
        <p className="sign text-[15px] tracking-[0.03em]">
          <span className="sr-only">Step {n}: </span>
          {title}
        </p>
        <p className="mt-0.5 text-[13px] leading-snug text-ink-soft">{children}</p>
      </div>
    </li>
  );
}
