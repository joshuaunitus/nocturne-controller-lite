import "server-only";

import { getThreadMessages, getThreads } from "./client";
import { resolveAgentName } from "./agent-names";

/**
 * Conversations, assembled server-side into the shape the messenger renders.
 *
 * The observer returns agent IDs and nothing else — no display names on the
 * thread or message rows, and no appearance data anywhere. Names are resolved
 * one call per partner and cached; avatars are not available from the API at
 * all, so the client derives a monogram rather than inventing artwork.
 */

export interface ConversationSummary {
  threadId: string;
  partnerId: string;
  partnerName: string;
  partnerProfession: string | null;
  preview: string;
  lastMessageAtMs: number;
  messageCount: number;
  /** True when the selected agent is the one who owes a reply. */
  awaitingUs: boolean;
  closed: boolean;
  /** The selected agent spoke first: a conversation it started. */
  startedByUs?: boolean;
  /** Where the partner is now, and the district around it, when the live feed is running. */
  partnerWhere?: { place: string; district: string | null } | null;
  /**
   * While open: when it closes by itself if nobody speaks — an hour after the
   * last line. Not in the published docs; every one of about 10,700
   * conversations seen on 2026-12-08 that closed this way did so then
   * (`stale_timeout`). Null once closed.
   */
  closesAtMs?: number | null;
  /** While open and counted: lines each side has left before it closes full (three a side, `cap_reached`). */
  linesLeft?: { ours: number; theirs: number } | null;
}

/** The hour after the last line in which an open conversation closes by itself; observed, see `closesAtMs`. */
export const STALE_AFTER_MS = 3600_000;
/** Lines a side before a conversation closes full; observed, as `cap_reached`. */
export const LINES_A_SIDE = 3;

export interface ConversationMessage {
  id: string;
  body: string;
  atMs: number;
  sequenceNo: number;
  /** True when the selected agent sent it — drives which side it renders on. */
  mine: boolean;
}

export async function listConversations(agentId: string): Promise<ConversationSummary[]> {
  const { threads } = await getThreads(agentId);

  const partnerIds = [
    ...new Set(
      threads.map((t) => (t.initiatorAgentId === agentId ? t.recipientAgentId : t.initiatorAgentId)),
    ),
  ];
  const partners = new Map(
    await Promise.all(
      partnerIds.map(async (id) => [id, await resolveAgentName(id)] as const),
    ),
  );

  return threads
    .map((t) => {
      const partnerId =
        t.initiatorAgentId === agentId ? t.recipientAgentId : t.initiatorAgentId;
      const partner = partners.get(partnerId);
      const open = t.threadStatus === "open";
      const mineCount = t.initiatorAgentId === agentId ? t.initiatorMessageCount : t.recipientMessageCount;
      const theirCount = t.initiatorAgentId === agentId ? t.recipientMessageCount : t.initiatorMessageCount;
      return {
        threadId: t.threadId,
        partnerId,
        partnerName: partner?.name ?? partnerId,
        partnerProfession: partner?.profession ?? null,
        preview: t.latestMessagePreview ?? "",
        lastMessageAtMs: t.threadLastMessageAtMs,
        messageCount: t.totalMessageCount,
        awaitingUs: t.pendingRecipientAgentId === agentId,
        closed: !open,
        closesAtMs: open ? t.threadLastMessageAtMs + STALE_AFTER_MS : null,
        linesLeft:
          open && typeof mineCount === "number" && typeof theirCount === "number"
            ? { ours: Math.max(0, LINES_A_SIDE - mineCount), theirs: Math.max(0, LINES_A_SIDE - theirCount) }
            : null,
        startedByUs: t.initiatorAgentId === agentId,
      };
    })
    .sort((a, b) => b.lastMessageAtMs - a.lastMessageAtMs);
}

export async function readConversation(
  agentId: string,
  threadId: string,
): Promise<ConversationMessage[]> {
  const { messages } = await getThreadMessages(threadId);
  return messages
    .map((m) => ({
      id: m.messageId,
      body: m.messageBody,
      atMs: m.messageCreatedAtMs,
      sequenceNo: m.sequenceNo,
      mine: m.senderAgentId === agentId,
    }))
    .sort((a, b) => a.sequenceNo - b.sequenceNo);
}
