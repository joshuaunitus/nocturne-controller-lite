// Starts Lite's real server against the fake game, for a test.
//
// The server is the standalone build: `.next/standalone/server.js` after
// `npm run build`, or the one LITE_TEST_SERVER names (release:check passes the
// release's own stage). It gets a throwaway data folder, the fake game's URL
// and fake keys only, and an environment with every real MCITY_ setting taken
// out — so it can never reach the real game or a real key.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function liteServerPath() {
  const path = process.env.LITE_TEST_SERVER ? resolve(process.env.LITE_TEST_SERVER) : join(ROOT, ".next", "standalone", "server.js");
  if (!existsSync(path)) throw new Error(`No Lite server at ${path}. Run npm run build first, or set LITE_TEST_SERVER.`);
  return path;
}

const freePort = () =>
  new Promise((done, fail) => {
    const s = createServer();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });

/**
 * `dataDir`: a data folder of the test's own, left in place at the end. `seal`: what the desktop app would hand the
 * server to seal saved keys with (base64, the one in use first), `sealAfterMs` into its run.
 * @param {{ gameUrl: string, tokens: string[], server?: string, env?: Record<string, string>, dataDir?: string, seal?: string[], sealAfterMs?: number }} o
 */
export async function startLite({ gameUrl, tokens, server = liteServerPath(), env = {}, dataDir, seal, sealAfterMs = 0 }) {
  const port = await freePort();
  const data = dataDir ?? mkdtempSync(join(tmpdir(), "lite-game-test-"));
  const clean = {};
  for (const [k, v] of Object.entries(process.env)) {
    const K = k.toUpperCase();
    if (K.startsWith("MCITY_") || K === "HOSTNAME" || K === "PORT" || K === "NODE_OPTIONS" || K.startsWith("__NEXT")) continue;
    clean[k] = v;
  }
  const preload = seal ? ["-r", join(ROOT, "tests", "game", "seal-preload.cjs")] : [];
  const child = spawn(process.execPath, [...preload, server], {
    cwd: dirname(server),
    env: {
      ...clean,
      HOSTNAME: "127.0.0.1",
      PORT: String(port),
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      MCITY_DATA_DIR: data,
      MCITY_OBSERVER_URL: gameUrl,
      MCITY_API_TOKENS: tokens.join(","),
      ...(seal ? { LITE_TEST_SEAL: seal.join(","), LITE_TEST_SEAL_AFTER_MS: String(sealAfterMs) } : {}),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (c) => (out += c));
  child.stderr.on("data", (c) => (out += c));
  const base = `http://127.0.0.1:${port}`;

  const call = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // Not JSON: a page, or an error text.
    }
    return { status: res.status, json, text };
  };

  for (let i = 0; i < 240; i++) {
    if (child.exitCode !== null) throw new Error(`Lite's server ended at start (exit ${child.exitCode}):\n${out.slice(-1500)}`);
    try {
      const h = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (h.ok) break;
    } catch {
      // Not up yet.
    }
    await new Promise((r) => setTimeout(r, 250));
    if (i === 239) throw new Error(`Lite's server did not answer in 60 s:\n${out.slice(-1500)}`);
  }

  return {
    url: base,
    dataDir: data,
    output: () => out,
    get: (path) => call("GET", path),
    post: (path, body = {}) => call("POST", path, body),
    del: (path, body = {}) => call("DELETE", path, body),
    async stop() {
      if (child.exitCode === null) {
        child.kill();
        await new Promise((r) => child.once("exit", r));
      }
      if (!dataDir) rmSync(data, { recursive: true, force: true });
    },
  };
}

/** Polls `check` until it returns something truthy, or fails after `ms`. */
export async function eventually(check, ms = 15_000, what = "the condition") {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await check();
    if (last) return last;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${what}`);
}
