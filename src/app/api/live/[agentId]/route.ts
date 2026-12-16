import { controllableAgentIds } from "@/lib/mcity/control";
import { holdLive, liveFieldView, onLiveTick } from "@/lib/mcity/livefeed";

export const dynamic = "force-dynamic";

/**
 * One agent's space, live: a server-sent event per game tick with who and
 * what is there and where. Holds the city's live feed open while it is being
 * listened to; the browser never connects to the game itself.
 *
 * A stream ends itself after a while so a listener that vanished without a
 * word cannot hold the feed open for good; the browser's EventSource simply
 * reconnects.
 */
const MAX_STREAM_MS = 10 * 60_000;
/**
 * Who of the others in the space a tick carries: those within this many
 * tiles — the field's widest frame reaches 24 — the nearest so many of them,
 * and every agent of ours wherever it is. With the city at seventeen hundred
 * agents, a tick carried every one of the 262 in the Miners Cave, twice a
 * second, and the page drew them all.
 */
const NEAR_TILES = 30;
const MOST_AGENTS = 80;

export async function GET(req: Request, { params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  const ours = new Set(await controllableAgentIds().catch(() => [] as string[]));
  const encoder = new TextEncoder();
  const release = holdLive();
  let stop = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const write = (text: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop();
        }
      };
      const push = () =>
        write(`data: ${JSON.stringify(liveFieldView(agentId, { near: NEAR_TILES, most: MOST_AGENTS, keep: ours }))}\n\n`);
      const unsubscribe = onLiveTick(push);
      const ping = setInterval(() => write(": ping\n\n"), 15_000);
      const end = setTimeout(() => stop(), MAX_STREAM_MS);
      stop = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        clearInterval(ping);
        clearTimeout(end);
        release();
        try {
          controller.close();
        } catch {
          // Already closed by the other side.
        }
      };
      req.signal.addEventListener("abort", () => stop());
      // What is known now, before the next tick.
      push();
    },
    cancel() {
      stop();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      connection: "keep-alive",
    },
  });
}
