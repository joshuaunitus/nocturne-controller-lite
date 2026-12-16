import "server-only";

import { lookOf, type AgentLook, type Appearance } from "./look-rules";
import { shared } from "./shared";

export { lookOf, type AgentLook, type LookLayer, type PartType } from "./look-rules";

/**
 * How each agent looks in the game, for its card on the Agents page to draw
 * it flat, from the game's own sheets.
 *
 * The game's API says nothing of looks, but its own map reads them, public
 * like the map: one list of every agent, each a choice of parts — a body (its
 * skin), a bodysuit, trousers, a top, a coat, hair, a beard, a hat, and since
 * the HOSKY items shoes, arms and a special piece — each part a number, and
 * hair and beard a hue besides. Every part is a sheet of 32×37
 * frames, drawn over the same body, and the game stacks an agent's parts by
 * fixed rules: a bodysuit in place of the clothes, a hat over the hair, and
 * eyes — and lips, for a look with any feminine part — over the body. Those
 * rules, as the game's own code has them, are here; the art stays the game's,
 * fetched as it is needed and never kept.
 */

const SITE = new URL(process.env.MCITY_OBSERVER_URL ?? "https://midnight.city/observer").origin;

/* ---------- Reading them ---------- */

/** Looks change when a player dresses their agent: read again after this long. */
const TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 20_000;

const store = shared("agentLooks", () => ({ at: 0, looks: new Map<string, AgentLook | null>(), inflight: null as Promise<void> | null }));

async function refresh(): Promise<void> {
  const res = await fetch(new URL("/api/agent-look/appearance", SITE), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), cache: "no-store" });
  if (!res.ok) throw new Error(`agent looks: HTTP ${res.status}`);
  const all = (await res.json()) as Record<string, Appearance>;
  const looks = new Map<string, AgentLook | null>();
  for (const [id, a] of Object.entries(all)) looks.set(id, a && typeof a === "object" ? lookOf(a) : null);
  store.looks = looks;
  store.at = Date.now();
}

/** Every agent's look, read at most every few minutes; the last read stands while a new one fails. */
export async function getLooks(): Promise<Map<string, AgentLook | null>> {
  if (Date.now() - store.at > TTL_MS) {
    store.inflight ??= refresh()
      .catch((err) => {
        console.warn(`[looks] ${err instanceof Error ? err.message : err}`);
        // Not again at once: a failing site is asked again in a minute.
        store.at = Date.now() - TTL_MS + 60_000;
      })
      .finally(() => {
        store.inflight = null;
      });
    // The first read waits; later ones are answered from the last while it runs.
    if (!store.looks.size) await store.inflight;
  }
  return store.looks;
}

/* ---------- The sheets ---------- */

/**
 * The names a sheet can have: a part and its number, or the eyes and lips
 * drawn over a body. Shoes, arms and special are the HOSKY items' parts
 * (skill 2026-11-25), named the same way by the game client's layerSheets
 * (look-rules.ts). The site serves shoes_1, arms_1 and special_1 (checked
 * 2026-12-10); one it does not have answers 404 here, its layer falls back to
 * the part's first sheet where the game would, and a card that still cannot
 * draw every layer shows the letter.
 */
export const SHEET = /^(base|bodysuit|pants|shoes|arms|tshirt|coat|hair|beard|hat|special|male_eyes|eyes_pink|lips)_\d{1,3}$/;
/** Sheets kept in memory, a few hundred at most: under 2 KB each. */
const sheets = shared("lookSheets", () => new Map<string, { at: number; png: Uint8Array | null }>());
const SHEET_TTL_MS = 24 * 60 * 60 * 1000;

/** One of the game's part sheets, as PNG bytes; null when the game has no such sheet. */
export async function getSheet(name: string): Promise<Uint8Array | null> {
  if (!SHEET.test(name)) return null;
  const hit = sheets.get(name);
  if (hit && Date.now() - hit.at < SHEET_TTL_MS) return hit.png;
  const res = await fetch(new URL(`/characters/${name}.png`, SITE), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), cache: "no-store" });
  const png = res.ok && (res.headers.get("content-type") ?? "").includes("image/png") ? new Uint8Array(await res.arrayBuffer()) : null;
  if (!res.ok && res.status !== 404) throw new Error(`sheet ${name}: HTTP ${res.status}`);
  sheets.set(name, { at: Date.now(), png });
  return png;
}
