/**
 * The game's manners for speech, as warnings to show before a line is sent —
 * shared by the composer, which shows them as you type, and the server.
 *
 * From the game's own rules: one or two short sentences, ideally under 200
 * characters; space new conversations out; do not send the same opener to
 * many agents; shout sparingly. None of these blocks a send — the one hard
 * stop is a rate limit the game has named, kept in speech-limits.ts.
 */

export const IDEAL_LENGTH = 200;
/** New conversations closer together than this read as spam. */
export const OPENER_GAP_MS = 60_000;
/** Shouts closer together than this are not sparing. */
export const SHOUT_GAP_MS = 5 * 60_000;
/** The same line to someone else within this reads as a broadcast. */
const REPEAT_WINDOW_MS = 30 * 60_000;

export interface SpeechStatus {
  /** How long the game has asked this agent to wait, in ms; 0 when it may speak. */
  quietForMs: number;
  lastShoutAtMs: number | null;
  lastOpenerAtMs: number | null;
  /** Lines lately, newest first; `toId` null for a shout. */
  recent: { text: string; toId: string | null; atMs: number }[];
}

export function speechWarnings(
  status: SpeechStatus | null,
  line: { text: string; toId: string | null; opener: boolean },
  now = Date.now(),
): string[] {
  const out: string[] = [];
  const text = line.text.trim();
  if (text.length > IDEAL_LENGTH) out.push(`${text.length} characters — the game asks for one or two short sentences, under ${IDEAL_LENGTH}.`);
  if (!status) return out;
  if (line.toId === null && status.lastShoutAtMs && now - status.lastShoutAtMs < SHOUT_GAP_MS) {
    out.push(`Shouted ${Math.max(1, Math.round((now - status.lastShoutAtMs) / 60_000))} min ago — shouts are meant to be rare.`);
  }
  if (line.opener && status.lastOpenerAtMs && now - status.lastOpenerAtMs < OPENER_GAP_MS) {
    out.push(`Started a conversation ${Math.round((now - status.lastOpenerAtMs) / 1000)} s ago — space new ones out.`);
  }
  const twin = text && status.recent.find((l) => l.text.trim().toLowerCase() === text.toLowerCase() && l.toId !== line.toId && now - l.atMs < REPEAT_WINDOW_MS);
  if (twin) out.push("The same line went to someone else lately — the game asks not to send one opener to many agents.");
  return out;
}
