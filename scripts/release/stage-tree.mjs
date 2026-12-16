// One walk of a staged server (or of the server inside a packed app), shared
// by scripts/desktop-prepare.mjs, which stages it, and the release pipeline,
// which checks it again after moving it between systems and packing it.
//
// It counts and measures the files, hashes their content into one value that
// does not depend on the system it is computed on, and lists what must never
// be in a server that is packaged for more than one system: links, and
// programs — native code is right for one system at most. Programs are found
// by their first bytes as well as by their names, since an ELF binary needs no
// extension.
import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** Names that are programs or packages of them, whatever is inside. */
const PROGRAM_NAME = /\.(node|exe|dll|so|dylib|appimage|deb|rpm|dmg|msi)$|\.so(\.\d+)+$/i;

/** What the first bytes say a file is, when it is native code (or WebAssembly, which is portable). */
export function magicKind(/** @type {Buffer} */ head) {
  if (head.length >= 4 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) return "ELF";
  if (head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a) return "PE";
  if (head.length >= 4) {
    const word = head.readUInt32BE(0);
    if (word === 0xfeedface || word === 0xfeedfacf || word === 0xcefaedfe || word === 0xcffaedfe || word === 0xcafebabe) return "Mach-O";
    if (word === 0x0061736d) return "wasm";
  }
  return null;
}

function head(/** @type {string} */ file) {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(4);
    const n = readSync(fd, buf, 0, 4, 0);
    return buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

/**
 * @typedef {{
 *   files: number,
 *   bytes: number,
 *   longest: string,
 *   contentHash: string,
 *   links: string[],
 *   programs: string[],
 *   wasm: string[],
 *   paths: string[],
 * }} TreeInfo
 */

/**
 * Walks `dir`. Paths in the result are relative to it, with forward slashes,
 * so a tree hashes the same on Windows and Linux.
 * @param {string} dir
 * @param {{ skip?: (rel: string) => boolean }} [options] rel paths (forward slashes) to leave out, with everything under them
 * @returns {TreeInfo}
 */
export function walkTree(dir, options = {}) {
  /** @type {{ rel: string, size: number, sha: string }[]} */
  const entries = [];
  /** @type {string[]} */
  const links = [];
  /** @type {string[]} */
  const programs = [];
  /** @type {string[]} */
  const wasm = [];
  (function walk(d) {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const rel = relative(dir, p).split(sep).join("/");
      if (options.skip?.(rel)) continue;
      const st = lstatSync(p);
      if (st.isSymbolicLink()) {
        links.push(rel);
        continue;
      }
      if (st.isDirectory()) {
        walk(p);
        continue;
      }
      const kind = st.size > 0 ? magicKind(head(p)) : null;
      if (kind === "wasm") wasm.push(rel);
      else if (kind || PROGRAM_NAME.test(name)) programs.push(kind ? `${rel} (${kind})` : rel);
      entries.push({ rel, size: st.size, sha: createHash("sha256").update(readFileSync(p)).digest("hex") });
    }
  })(dir);

  entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const all = createHash("sha256");
  let bytes = 0;
  let longest = "";
  for (const e of entries) {
    all.update(`${e.rel}\0${e.size}\0${e.sha}\n`);
    bytes += e.size;
    if (e.rel.length > longest.length) longest = e.rel;
  }
  return {
    files: entries.length,
    bytes,
    longest,
    contentHash: all.digest("hex"),
    links,
    programs,
    wasm,
    paths: entries.map((e) => e.rel),
  };
}
