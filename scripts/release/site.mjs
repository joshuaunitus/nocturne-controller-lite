// Talking to the download site: what it serves, and reading and writing its
// bucket with the download site project's own wrangler (no wrangler is
// installed here, and an unpinned npx one is never fetched).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { BUCKET, FILES_URL, MANIFEST_URL, PREFIX, SITE, fail, run } from "./common.mjs";

/**
 * The header the download site puts on every response under
 * /download/controller-lite/ once it can serve Linux files. Without it a 404
 * for a .deb name means "this site cannot serve that name", not "not uploaded
 * yet" — and wrangler cannot refuse to overwrite — so nothing is uploaded.
 */
export const SITE_MARKER = "x-lite-downloads";

const noCache = { "cache-control": "no-cache" };

/**
 * The live manifest, as the site serves it.
 *
 * A release has been published, so a 404 never means "nothing published": the
 * site answers 404 too when it cannot read or check its manifest — no bucket
 * binding, a manifest that fails its rules, an installer it lists missing or
 * the wrong size. Taken for "nothing there", a release would drop the other
 * system's entry and overwrite the manifest with no copy kept. So a 404 stops
 * the step, unless `allowNone`: a --test build (which publishes nothing) and a
 * rollback (which is how a broken manifest gets replaced).
 * @param {{ allowNone?: boolean }} [o]
 */
export async function liveManifest({ allowNone = false } = {}) {
  const res = await fetch(MANIFEST_URL, { headers: { accept: "application/json", ...noCache }, signal: AbortSignal.timeout(20_000) });
  if (res.status === 404) {
    if (allowNone) return null;
    fail(
      `The download site answers 404 for ${MANIFEST_URL}, though a release is published.\n` +
        "It does that when it cannot read or check its manifest: no bucket binding, a manifest that fails its rules,\n" +
        "an installer it lists missing or the wrong size. Nothing goes ahead until it serves one again\n" +
        "(npm run release:rollback puts a kept manifest back).",
    );
  }
  if (!res.ok) fail(`The live manifest answered HTTP ${res.status}.`);
  return res.json();
}

/** HEAD of one file through the site: status, size, ETag and whether the marker is there. */
export async function headFile(name) {
  const res = await fetch(`${FILES_URL}/${encodeURIComponent(name)}`, { method: "HEAD", headers: noCache, signal: AbortSignal.timeout(20_000) });
  return {
    status: res.status,
    size: Number(res.headers.get("content-length") ?? NaN),
    etag: (res.headers.get("etag") ?? "").replace(/^W\//, "").replace(/"/g, ""),
    marker: res.headers.get(SITE_MARKER),
  };
}

/** The first byte, asked for as a range: 206 with the whole size in content-range. */
export async function rangeCheck(name) {
  const res = await fetch(`${FILES_URL}/${encodeURIComponent(name)}`, { headers: { range: "bytes=0-0", ...noCache }, signal: AbortSignal.timeout(20_000) });
  const body = Buffer.from(await res.arrayBuffer());
  return { status: res.status, contentRange: res.headers.get("content-range"), bytes: body.length };
}

export async function downloadPage() {
  const res = await fetch("https://midnightcity.directory/download", { headers: noCache, signal: AbortSignal.timeout(20_000) });
  return { status: res.status, text: await res.text() };
}

function wrangler() {
  const path = join(SITE, "node_modules", "wrangler", "bin", "wrangler.js");
  if (!existsSync(path)) fail(`No wrangler in the download site's project (${path}). Run npm install there.`);
  return path;
}

/** `wrangler r2 object put …` against the real bucket (never the local one). Throws if it fails. */
export function uploadToBucket(name, file, contentType) {
  run(process.execPath, [wrangler(), "r2", "object", "put", `${BUCKET}/${PREFIX}/${name}`, "--file", file, "--content-type", contentType, "--remote"], { cwd: SITE });
}

/**
 * latest.json exactly as the bucket holds it — not as the site serves it,
 * which leaves out whatever fails its checks — saved to `file` before it is
 * replaced. A read, with wrangler: `{ ok: true, json }` (json null when the
 * object is not JSON), or `{ ok: false, missing, why }` — `missing` when the
 * bucket has no latest.json at all, as wrangler says ("The specified key does
 * not exist.").
 * @param {string} file
 */
export function saveBucketManifest(file) {
  rmSync(file, { force: true });
  const r = spawnSync(process.execPath, [wrangler(), "r2", "object", "get", `${BUCKET}/${PREFIX}/latest.json`, "--file", file, "--remote"], { cwd: SITE, encoding: "utf8" });
  if (r.status !== 0 || !existsSync(file)) {
    const said = `${r.stderr || ""}\n${r.stdout || ""}\n${r.error ?? ""}`;
    // eslint-disable-next-line no-control-regex
    const why = said.replace(/\u001b\[[0-9;]*m/g, "").trim().split("\n").filter(Boolean).slice(-3).join(" ") || `exit ${r.status}`;
    return { ok: false, missing: /specified key does not exist|NoSuchKey|\b10007\b/i.test(said), why };
  }
  try {
    return { ok: true, json: JSON.parse(readFileSync(file, "utf8")) };
  } catch {
    return { ok: true, json: null };
  }
}

/** The download site's pure manifest module (loaded by Node's type stripping), or why it cannot be. */
async function siteModule() {
  const path = join(SITE, "src", "lib", "downloads-manifest.ts");
  if (!existsSync(path)) return { why: `not found: ${path}` };
  const mod = await import(pathToFileURL(path).href);
  if (typeof mod.checkManifest !== "function") return { why: `${path} exports no checkManifest` };
  return { checkManifest: mod.checkManifest };
}

/**
 * The download site's own rules for a manifest, so what is checked here is
 * what the site will serve: `{ ok, problems, kept }`, or `{ ok: false,
 * problems: [why] }` when the module cannot be run.
 */
export async function siteRules(manifest) {
  const mod = await siteModule();
  if (!mod.checkManifest) return { ok: false, problems: [mod.why], kept: [] };
  const verdict = mod.checkManifest(JSON.parse(JSON.stringify(manifest)));
  const problems = verdict?.ok === false ? [String(verdict.why)] : Array.isArray(verdict?.problems) ? verdict.problems.map(String) : [];
  return { ok: verdict?.ok === true && verdict.manifest === 2 && problems.length === 0, problems, kept: Object.keys(verdict?.platforms ?? {}) };
}

/**
 * The manifest as the site would serve it once every file it names is in the
 * bucket: only the fields the site keeps, sha256 in lower case, notes cleaned,
 * entries that fail its rules left out (lib/server/downloads.ts, serveLatest).
 * What the site serves is compared with this, never with the file as written.
 * Null when the site would serve nothing from it.
 */
export async function siteForm(manifest) {
  const mod = await siteModule();
  if (!mod.checkManifest) fail(`The download site's rules cannot be run: ${mod.why}`);
  const c = mod.checkManifest(JSON.parse(JSON.stringify(manifest)));
  if (!c?.ok) return null;
  return c.manifest === 2 ? { ...c.release, manifest: 2, platforms: c.platforms } : c.release;
}
