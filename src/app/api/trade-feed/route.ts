import { marketPulse, onMarketMoved } from "@/lib/mcity/agent-trades";
import { startOfferWatch } from "@/lib/mcity/offer-watch";

export const dynamic = "force-dynamic";

/**
 * The public market's pulse, for the Trade tab: a server-sent event each time it changes (an offer opened or removed,
 * as the game's offer feed says; a trade pressed here and seen done), carrying a count of the changes so far, whether
 * the feed is open, and when the last change came. The tab reads its offers again at each one (2026-12-14: an offer
 * taken by someone else showed in the ledger long before it left the hall). Nothing about the offers themselves
 * rides here: what an agent can see is its own read.
 *
 * A stream ends itself after a while, so a listener that vanished without a word cannot hold it open for good; the
 * browser's EventSource simply connects again, and the count tells it whether it missed a change meanwhile.
 */
const MAX_STREAM_MS = 10 * 60_000;

export async function GET(req: Request) {
  // The feed keeps the market current; started here too, should the boot not have.
  startOfferWatch();
  const encoder = new TextEncoder();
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
      const push = () => write(`data: ${JSON.stringify(marketPulse())}\n\n`);
      const unsubscribe = onMarketMoved(push);
      // Where things stand, every so often as well: a tab that hears nothing for a while knows the stream is down,
      // and stops calling the market live.
      const ping = setInterval(push, 15_000);
      const end = setTimeout(() => stop(), MAX_STREAM_MS);
      stop = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        clearInterval(ping);
        clearTimeout(end);
        try {
          controller.close();
        } catch {
          // Already closed by the other side.
        }
      };
      req.signal.addEventListener("abort", () => stop());
      // Where things stand now: a tab that connects again sees whether it missed a change.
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
