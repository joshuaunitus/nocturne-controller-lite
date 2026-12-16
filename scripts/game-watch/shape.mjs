// Comparing game data by its shape: whether it has what Lite needs (fits), and
// which fields it has at all (shapeOf), to see what was added or went away.

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "list" : typeof v);
const show = (v) => (typeof v === "string" ? JSON.stringify(v.slice(0, 40)) : typeOf(v));

/**
 * Where `value` misses what `need` asks (see needs.mjs): Map of place -> { what, count }.
 * A list's thousand rows missing the same field are one line.
 */
export function fits(need, value, place = "", out = new Map()) {
  const miss = (what) => {
    const hit = out.get(place);
    if (hit) hit.count++;
    else out.set(place, { what, count: 1 });
    return out;
  };
  if (typeof need === "string") {
    if (!need.split("|").includes(typeOf(value))) miss(value === undefined ? `gone (was ${need})` : `now ${show(value)} (was ${need})`);
    return out;
  }
  if (Array.isArray(need)) {
    if (!Array.isArray(value)) return miss(value === undefined ? "gone (was a list)" : `now ${show(value)} (was a list)`);
    for (const v of value) fits(need[0], v, `${place}[]`, out);
    return out;
  }
  if (need.$opt) return value === null || value === undefined ? out : fits(need.$opt, value, place, out);
  if (typeOf(value) !== "object") return miss(value === undefined ? "gone" : `now ${show(value)} (was an object)`);
  if (need.$map) {
    for (const v of Object.values(value)) fits(need.$map, v, `${place}.*`, out);
    return out;
  }
  for (const [key, n] of Object.entries(need)) fits(n, value[key], place ? `${place}.${key}` : key, out);
  return out;
}

/** Fields whose keys are ids, not field names: their values are looked at together. */
const KEYED = new Set([
  "agentNames", "agentSeeds", "blockedCounts", "equipment", "equippedItems", "grids", "inventory", "skills", "domainScores",
]);
/** Free-form by kind of event or action: new kinds come and go, and Lite reads only what it knows. */
const LOOSE = new Set(["payload", "destination", "details", "behavior"]);

/** Every field in `value`, as place -> "type|type". */
export function shapeOf(value, { ignore = [] } = {}) {
  const found = new Map();
  const walk = (v, place, key) => {
    const t = typeOf(v);
    if (place) {
      if (!found.has(place)) found.set(place, new Set());
      found.get(place).add(t);
    }
    if (LOOSE.has(key) || ignore.includes(place)) return;
    if (t === "list") for (const x of v) walk(x, `${place}[]`, "");
    else if (t === "object") {
      const keys = Object.keys(v);
      const keyed = KEYED.has(key) || keys.length > 60;
      for (const k of keys) walk(v[k], `${place}${place ? "." : ""}${keyed ? "*" : k}`, k);
    }
  };
  walk(value, "", "");
  return Object.fromEntries([...found].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, [...v].sort().join("|")]));
}

/** Two shapes of one read as one: every field either has. */
export function mergeShapes(a = {}, b = {}) {
  const out = { ...a };
  for (const [k, t] of Object.entries(b)) out[k] = [...new Set([...(out[k]?.split("|") ?? []), ...t.split("|")])].sort().join("|");
  return out;
}

const parentOf = (place) => (place.endsWith("[]") ? place.slice(0, -2) : place.slice(0, Math.max(0, place.lastIndexOf("."))));

/**
 * Fields `now` has that `known` has not, where `known` had their neighbours.
 * What was empty or null before (no quests done, no group) and is filled now
 * is not new, only unseen.
 */
export function newFields(known, now) {
  const inside = new Set(Object.keys(known).map(parentOf));
  return Object.keys(now).filter((k) => !(k in known) && inside.has(parentOf(k)));
}
