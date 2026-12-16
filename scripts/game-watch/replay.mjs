// Serves a saved game again, as the game's site would: the same answers to the
// same reads, and nothing else (no actions, no keys).
//
//   node scripts/game-watch/replay.mjs <saved folder> [port]
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { loadAnswers } from "./saved.mjs";

/** `answers`: path -> { status, type, body }. Change it to change the game. */
export async function replay(answers, port = 0) {
  const server = createServer((req, res) => {
    const hit = req.method === "GET" ? answers.get(req.url) : null;
    if (!hit) {
      res.writeHead(404, { "content-type": "text/plain" });
      return res.end("not saved");
    }
    res.writeHead(hit.status, { "content-type": hit.type });
    res.end(hit.type.startsWith("image/") ? Buffer.from(hit.body, "base64") : hit.body);
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => (server.closeAllConnections(), server.close(() => r()))) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { url } = await replay(loadAnswers(resolve(process.argv[2] ?? ".")), Number(process.argv[3] ?? 0));
  console.log(`The saved game is at ${url} (MCITY_OBSERVER_URL=${url}/observer). Ctrl+C ends it.`);
}
