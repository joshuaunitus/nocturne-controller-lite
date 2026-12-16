// The Lite people have installed, run against the game as it is now.
//
// Its server starts with no key, on a throwaway data folder, and is only ever
// asked to show things (GET). With no key it can control nobody.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { startLite } from "../../tests/game/lite.mjs";
import { RELEASES } from "../release/common.mjs";
import { GAME } from "./game.mjs";

const num = (v) => v.split(".").map(Number);
const newest = (a, b) => num(b)[0] - num(a)[0] || num(b)[1] - num(a)[1] || num(b)[2] - num(a)[2];

/** The newest published release's own server. */
export function publishedServer() {
  for (const v of readdirSync(RELEASES).filter((d) => /^\d+\.\d+\.\d+$/.test(d)).sort(newest)) {
    const server = join(RELEASES, v, "linux", "stage", "server", "server.js");
    if (existsSync(join(RELEASES, v, "PUBLISHED.json")) && existsSync(server)) return { version: v, server };
  }
  return null;
}

/** What each page's data must have for Lite to show it. */
const LOOKS_RIGHT = {
  snapshot: (j) => j?.identity?.name && j?.space?.id && typeof j?.vitals === "object",
  "space-map": (j) => !!j && JSON.stringify(j).length > 500,
};

export async function tryLite(agentId, spaceId = "central") {
  const pub = publishedServer();
  if (!pub) return { version: null, problems: ["No published release found to run."] };
  const lite = await startLite({ gameUrl: `${GAME}/observer`, tokens: [], server: pub.server });
  const problems = [];
  const seen = {};
  try {
    const roster = await lite.get("/api/roster");
    if (JSON.stringify(roster.json ?? "").includes("user-agent-")) throw new Error("Lite found a key to use. This check runs it with none.");
    for (const [name, path] of [
      ["snapshot", `/api/snapshot/${encodeURIComponent(agentId)}`],
      ["space-map", `/api/space-map/${encodeURIComponent(spaceId)}`],
    ]) {
      const r = await lite.get(path);
      seen[name] = r;
      if (r.status !== 200 || !LOOKS_RIGHT[name](r.json)) problems.push(`Lite ${pub.version} cannot show its ${name}: ${r.status} ${r.text.slice(0, 160)}`);
    }
  } finally {
    await lite.stop();
  }
  return { version: pub.version, problems, seen };
}
