// What one look at the game says against what was known: what breaks Lite, and
// what is merely new.
import { AGENT_NEEDS, SHARED_NEEDS } from "./needs.mjs";
import { contentOf, makesSense } from "./game.mjs";
import { fits, mergeShapes, newFields, shapeOf } from "./shape.mjs";

const some = (list, n = 6) => (list.length > n ? `${list.slice(0, n).join(", ")} and ${list.length - n} more` : list.join(", "));

/** The look in brief, kept to compare the next one with. */
export function inBrief(look, before = null) {
  const shapes = {};
  for (const [name, v] of Object.entries(look.shared)) shapes[name] = shapeOf(v);
  for (const a of look.agents) for (const [name, v] of Object.entries(a.reads)) shapes[name] = mergeShapes(shapes[name], shapeOf(v));
  // Fields that come and go (an empty list today) stay known.
  for (const [name, s] of Object.entries(before?.shapes ?? {})) shapes[name] = mergeShapes(s, shapes[name]);
  return { skill: look.skill, notes: look.notes, content: contentOf(look), shapes };
}

/** What Lite needs and the game no longer gives. Nothing here depends on what was known. */
export function breaks(look) {
  const out = look.missing.map((m) => `${m.name}: no longer answered (${m.status}).`);
  const check = (name, need, value) => {
    for (const [place, { what, count }] of fits(need, value)) out.push(`${name}: ${place || "the whole answer"} is ${what}${count > 1 ? `, in ${count} places` : ""}.`);
  };
  for (const [name, need] of Object.entries(SHARED_NEEDS)) if (name in look.shared) check(name, need, look.shared[name]);
  for (const a of look.agents) for (const [name, need] of Object.entries(AGENT_NEEDS)) if (name in a.reads) check(name, need, a.reads[name]);
  out.push(...makesSense(look));
  return [...new Set(out)];
}

/** What is new since `known`, that Lite may not mind. */
export function changes(known, look) {
  const now = inBrief(look);
  const out = [];
  if (now.skill && known.skill?.version !== now.skill.version) out.push(`The rules for agents are a new version: ${now.skill.version} (was ${known.skill?.version ?? "none"}).`);
  else if (now.skill && known.skill.text !== now.skill.text) out.push("The rules' text changed, under the same version.");
  const told = now.notes.filter((n) => !known.notes.includes(n));
  if (told.length) out.push(`New in the release notes: ${told.join("; ")}.`);
  else if (!now.notes.length && known.notes.length) out.push("The release notes page could not be read as before.");

  if (known.content && now.content) {
    const { maps, ground, ...lists } = now.content;
    const was = known.content;
    for (const [id, size] of Object.entries(maps)) {
      if (!was.maps[id]) out.push(`New map: ${id} (${size}).`);
      else if (was.maps[id] !== size) out.push(`Map ${id} is ${size} (was ${was.maps[id]}).`);
    }
    for (const id of Object.keys(was.maps)) if (!maps[id]) out.push(`Map ${id} is gone.`);
    const moved = Object.keys(ground).filter((id) => was.ground[id] && was.ground[id] !== ground[id]);
    if (moved.length) out.push(`The ground changed on: ${some(moved)}.`);
    for (const [kind, ids] of Object.entries(lists)) {
      const added = ids.filter((i) => !was[kind].includes(i));
      const gone = was[kind].filter((i) => !ids.includes(i));
      if (added.length) out.push(`New ${kind}: ${some(added)}.`);
      if (gone.length) out.push(`Gone from ${kind}: ${some(gone)}.`);
    }
  }
  for (const [name, shape] of Object.entries(now.shapes)) {
    const fresh = newFields(known.shapes[name] ?? {}, shape);
    if (fresh.length) out.push(`${name}: new fields ${some(fresh)}.`);
  }
  return out;
}
