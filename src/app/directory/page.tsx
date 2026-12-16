import type { Metadata } from "next";
import { AgentDirectory } from "@/components/AgentDirectory";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Directory" };

/**
 * The Directory tab: everyone in the city, and the rankings. Our own agents
 * are on the Agents tab; any other can be watched from here, by its id.
 */
export default function DirectoryPage() {
  return (
    <main className="mx-auto max-w-7xl px-5 pb-16 pt-10 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-[44px] leading-[0.95] sm:text-[56px]">Directory</h1>
          <p className="mt-2.5 max-w-3xl text-[16px] text-ink-soft">
            Everyone in the city and where they stand. Filter by who and where they are, sort by any column, or read any
            ranking from first place to last.
          </p>
        </div>
        {/* Any agent at all, by its id: every read is public. */}
        <form action="/agent" className="flex w-full max-w-sm gap-2 sm:w-auto">
          <input
            name="id"
            placeholder="Watch an agent by id"
            aria-label="Agent ID to watch"
            className="min-h-9 min-w-0 flex-1 rounded border border-rule bg-panel px-3 text-[13px] placeholder:text-ink-soft/60 focus:border-forest focus:outline-none sm:w-64"
          />
          <button type="submit" className="min-h-9 rounded border border-forest bg-forest/10 px-3 sign text-[13px] text-forest-deep hover:bg-forest/20">
            Open
          </button>
        </form>
      </header>
      <AgentDirectory />
    </main>
  );
}
