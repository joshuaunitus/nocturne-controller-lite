// The download manifest, controller-lite/latest.json: what the download page
// shows and what every installed app reads to learn of a newer version.
//
// Version 2 lists each system's release under `platforms`; its top level is
// the Windows release, as it always was, because the Windows apps already
// installed (0.1.0, 0.1.1) read nothing else:
//
//   { version, file, size, sha256, releasedAt, notes?,            ← the Windows release
//     manifest: 2,
//     platforms: { "windows-x64": { version, releasedAt, files: [{ kind, file, size, sha256 }] },
//                  "linux-x64":   { … files: [deb, appimage] } } }
//
// Pure functions only: check.mjs builds and checks the manifest, publish.mjs
// uploads it. The download site validates what it serves with its own module;
// check.mjs runs that too when it can be found.
import { KIND_PLATFORM, PLAIN_VERSION, PLATFORMS } from "./common.mjs";

export const KIND_EXT = { nsis: ".exe", deb: ".deb", appimage: ".AppImage" };
const NAME = /^[A-Za-z0-9._-]{1,200}$/;
const SHA256 = /^[0-9a-f]{64}$/;
/** The site refuses a manifest over 16 KB; staying under half keeps room for later systems. */
export const MAX_BYTES = 8 * 1024;

/**
 * The manifest for a release of `version` covering `platforms`, with `files`
 * ({ kind, file, size, sha256 }) as built. Platforms this release does not
 * cover keep their entries from `live`, the manifest published now — so a
 * Windows-only hotfix leaves the Linux release listed as it was. A live
 * manifest from before version 2 has only the Windows top level; that is
 * carried as the Windows entry.
 */
export function buildManifest({ version, notes, releasedAt, files, platforms, live }) {
  /** @type {Record<string, { version: string, releasedAt: string, files: { kind: string, file: string, size: number, sha256: string }[] }>} */
  const entries = {};
  if (live && typeof live === "object") {
    if (live.platforms && typeof live.platforms === "object") {
      for (const [key, entry] of Object.entries(live.platforms)) if (PLATFORMS.includes(key)) entries[key] = entry;
    } else if (typeof live.version === "string" && typeof live.file === "string") {
      entries["windows-x64"] = {
        version: live.version,
        releasedAt: live.releasedAt,
        files: [{ kind: "nsis", file: live.file, size: live.size, sha256: live.sha256 }],
      };
    }
  }
  for (const platform of platforms) {
    const mine = files.filter((f) => KIND_PLATFORM[f.kind] === platform).map(({ kind, file, size, sha256 }) => ({ kind, file, size, sha256 }));
    if (!mine.length) throw new Error(`No files for ${platform} in this release.`);
    entries[platform] = { version, releasedAt, files: mine };
  }
  const windows = entries["windows-x64"];
  const nsis = windows?.files.find((f) => f.kind === "nsis");
  if (!windows || !nsis) throw new Error("There is no Windows release to put at the top level, where installed Windows apps look.");
  // The notes belong to the release at the top level.
  const topNotes = windows.version === version ? notes : live?.version === windows.version ? live?.notes : undefined;
  return {
    version: windows.version,
    file: nsis.file,
    size: nsis.size,
    sha256: nsis.sha256,
    releasedAt: windows.releasedAt,
    ...(topNotes ? { notes: topNotes } : {}),
    manifest: 2,
    platforms: Object.fromEntries(PLATFORMS.filter((p) => entries[p]).map((p) => [p, entries[p]])),
  };
}

/** Problems with a manifest by the rules the site serves it by; empty when it is fine. */
export function manifestProblems(m) {
  const problems = [];
  const file = (f, where) => {
    if (!f || typeof f !== "object") return problems.push(`${where}: not an object`);
    if (!Object.hasOwn(KIND_EXT, f.kind)) problems.push(`${where}: unknown kind ${f.kind}`);
    if (typeof f.file !== "string" || !NAME.test(f.file)) problems.push(`${where}: bad file name ${f.file}`);
    else if (KIND_EXT[f.kind] && !f.file.endsWith(KIND_EXT[f.kind])) problems.push(`${where}: ${f.file} does not end in ${KIND_EXT[f.kind]}`);
    if (!Number.isSafeInteger(f.size) || f.size <= 0) problems.push(`${where}: bad size ${f.size}`);
    if (typeof f.sha256 !== "string" || !SHA256.test(f.sha256)) problems.push(`${where}: bad sha256`);
  };
  if (!PLAIN_VERSION.test(m?.version ?? "")) problems.push(`top: version ${m?.version} is not x.y.z`);
  file({ kind: "nsis", file: m?.file, size: m?.size, sha256: m?.sha256 }, "top");
  if (Number.isNaN(Date.parse(m?.releasedAt))) problems.push("top: bad releasedAt");
  if (m?.notes !== undefined && (typeof m.notes !== "string" || m.notes.length > 1000)) problems.push("top: notes over 1,000 characters");
  if (m?.manifest !== 2) problems.push("manifest is not 2");
  const platforms = m?.platforms;
  if (!platforms || typeof platforms !== "object") problems.push("no platforms");
  else {
    for (const [key, entry] of Object.entries(platforms)) {
      if (!/^(windows|linux)-(x64|arm64)$/.test(key)) problems.push(`platforms: unknown key ${key}`);
      if (!PLAIN_VERSION.test(entry?.version ?? "")) problems.push(`${key}: version ${entry?.version} is not x.y.z`);
      if (Number.isNaN(Date.parse(entry?.releasedAt))) problems.push(`${key}: bad releasedAt`);
      if (!Array.isArray(entry?.files) || !entry.files.length) problems.push(`${key}: no files`);
      else entry.files.forEach((f, i) => file(f, `${key} file ${i + 1}`));
    }
    const win = platforms["windows-x64"];
    const nsis = win?.files?.find((f) => f.kind === "nsis");
    if (!win || !nsis) problems.push("platforms: no windows-x64 installer");
    else if (win.version !== m.version || nsis.file !== m.file || nsis.size !== m.size || nsis.sha256 !== m.sha256) problems.push("top level does not mirror windows-x64");
  }
  const bytes = Buffer.byteLength(JSON.stringify(m));
  if (bytes > MAX_BYTES) problems.push(`${bytes} bytes, over ${MAX_BYTES}`);
  return problems;
}

/**
 * Every file name the manifest refers to — none of which a new release may
 * reuse, since browsers keep a downloaded installer for a year.
 */
export function namesIn(m) {
  const names = new Set();
  if (typeof m?.file === "string") names.add(m.file);
  for (const entry of Object.values(m?.platforms ?? {})) for (const f of entry?.files ?? []) if (typeof f?.file === "string") names.add(f.file);
  return names;
}

/**
 * The newest version a manifest lists — at the top level or under any system —
 * which is the release that put it up: the top level stays the Windows release,
 * so a Linux-only release shows only under `platforms`. Null when it lists none.
 */
export function newestIn(m) {
  const versions = [m?.version, ...Object.values(m?.platforms ?? {}).map((p) => p?.version)].filter((v) => typeof v === "string" && PLAIN_VERSION.test(v));
  const parts = (v) => v.split(".").map(Number);
  const above = (a, b) => {
    const [pa, pb] = [parts(a), parts(b)];
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i];
    return false;
  };
  return versions.reduce((max, v) => (max === null || above(v, max) ? v : max), null);
}

/** The previous release's file of the same kind, for the size check, or null. */
export function previousFile(live, kind) {
  const platform = KIND_PLATFORM[kind];
  const entry = live?.platforms?.[platform];
  const fromEntry = entry?.files?.find((f) => f.kind === kind);
  if (fromEntry) return fromEntry;
  if (kind === "nsis" && typeof live?.file === "string") return { kind, file: live.file, size: live.size, sha256: live.sha256 };
  return null;
}
