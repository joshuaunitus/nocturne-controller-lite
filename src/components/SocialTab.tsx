"use client";

import { Fold } from "./controls";
import { GroupPanel } from "./GroupPanel";
import { Social } from "./Social";

/**
 * The Social tab: the agent's conversations first and largest, like a
 * messenger — who is around, whom it talks to and what was said, the shouts
 * in its space and the city's live events. Below it, the agent's group and
 * what the city allows.
 *
 * A plain messenger: every line that goes out from here is one the operator
 * typed, or a fixed line pressed — a stock greeting or one of the agent's own
 * ready lines.
 */
export function SocialTab({
  agentId,
  openPartner = null,
  onOpened,
}: {
  agentId: string;
  /** Someone to open a chat with on arrival, when another tab sends people here. */
  openPartner?: string | null;
  onOpened?: () => void;
}) {
  return (
    <>
      <Social agentId={agentId} openPartner={openPartner} onOpened={onOpened} />

      <div className="@container">
        <div className="grid items-start gap-4 @4xl:grid-cols-2">
          <div className="min-w-0">
            <GroupPanel agentId={agentId} />
          </div>
          <div className="min-w-0">
            <CityRules />
          </div>
        </div>
      </div>
    </>
  );
}

/**
 * What the city allows, as seen in it — none of it is in the city's documents:
 * who can start a conversation, with whom, and when a line gets through. Words
 * to read before speaking, not settings; the game is the one that holds to
 * them, and a line it will not take comes back refused.
 */
function CityRules() {
  return (
    <Fold title="What the city allows" summary="Seen in the city, not in its documents: who can start a conversation, with whom, and when its lines get through.">
      <ul className="max-w-[86ch] list-disc space-y-1.5 pl-5 text-[14.5px] leading-relaxed">
        <li>
          One at a time: an agent can start a conversation only when none of its own is open — neither one waiting on its answer nor one
          waiting on the other&apos;s.
        </li>
        <li>
          It can start one with anyone on the same map who is free to talk — not gathering or crafting, and in no conversation of their own —
          at any distance. Working their job does not count against them. While it is in a conversation, nobody can start one with it either.
        </li>
        <li>While it gathers or crafts, the city lets it talk only to friends. At its job, or free, its words go through.</li>
        <li>The same goes for the one it talks to: a line to someone gathering or crafting is turned away.</li>
        <li>A conversation holds three lines from each side, and closes an hour after a line nobody answers. Afterwards the other may rate it.</li>
        <li>Many in the city never answer anyone, and a first line nobody answers keeps it from starting another for that hour.</li>
      </ul>
    </Fold>
  );
}
