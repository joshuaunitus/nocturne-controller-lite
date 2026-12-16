// @ts-check
"use strict";

/**
 * The desktop app's logic that needs no Electron: version checks, the window
 * position rule, and Linux's start-at-sign-in file. Kept apart so it can be
 * tested with plain Node (helpers.test.cjs, `npm test` in the project).
 */

/** Whether version a is newer than b (x.y.z). @param {string} a @param {string} b */
function newer(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
}

/** This system as the download manifest names it: windows-x64, linux-x64, macos-arm64… @param {string} platform @param {string} arch */
function platformKey(platform, arch) {
  const os = platform === "win32" ? "windows" : platform === "darwin" ? "macos" : platform;
  return `${os}-${arch}`;
}

/** @param {unknown} v */
const plainVersion = (v) => (typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v) ? v : null);

/**
 * The newest version the download page lists for this system, or null.
 *
 * Since manifest 2 each system has its own entry under `platforms`. Before
 * that there was only the top level, which was the Windows release — and
 * still is, so that the Windows apps already installed, which read nothing
 * else, keep being told about Windows releases. Any other system reads its own
 * entry only: a Windows release is never its update.
 *
 * @param {unknown} info the parsed latest.json
 * @param {string} key from platformKey()
 */
function latestFor(info, key) {
  if (!info || typeof info !== "object") return null;
  const manifest = /** @type {Record<string, unknown>} */ (info);
  const platforms = manifest.platforms;
  if (platforms && typeof platforms === "object") {
    const own = /** @type {Record<string, unknown>} */ (platforms)[key];
    if (own && typeof own === "object") return plainVersion(/** @type {Record<string, unknown>} */ (own).version);
  }
  return key.startsWith("windows-") ? plainVersion(manifest.version) : null;
}

/**
 * Whether a saved window's title bar would land on one of the displays there
 * are now — enough of it to grab — so the window goes back where it was, and
 * otherwise opens centred. (A window snapped to a screen edge saves a position
 * a few pixels outside its display, which still counts.)
 * @param {{ x: number, y: number, width: number, height: number }} bounds
 * @param {{ x: number, y: number, width: number, height: number }[]} workAreas
 */
function titleBarOnScreen(bounds, workAreas) {
  const bar = { x: bounds.x, y: bounds.y, width: bounds.width, height: 32 };
  const needWidth = Math.min(120, bar.width / 2);
  return workAreas.some((a) => {
    const w = Math.min(bar.x + bar.width, a.x + a.width) - Math.max(bar.x, a.x);
    const h = Math.min(bar.y + bar.height, a.y + a.height) - Math.max(bar.y, a.y);
    return w >= needWidth && h >= 8;
  });
}

/* ---------- Linux: the start-at-sign-in file ---------- */

/** A desktop-entry string: backslashes doubled, line breaks escaped. @param {string} s */
function entryString(s) {
  return s.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t");
}

/**
 * One argument of an Exec line, by the desktop-entry rules: quoted when it
 * holds a reserved character (a space, for one — the .deb installs into
 * "/opt/Nocturne Controller Lite"), with ", `, $ and \ escaped inside the
 * quotes; % doubled, as it starts a field code; and then written as a
 * desktop-entry string, which doubles every backslash again.
 * @param {string} arg
 */
function execArg(arg) {
  let out = arg.replace(/%/g, "%%");
  if (/[\s"'\\><~|&;$*?#()`]/.test(arg)) out = `"${out.replace(/["`$\\]/g, (c) => `\\${c}`)}"`;
  return entryString(out);
}

/**
 * What the autostart file's Exec and TryExec keys say for this program:
 * started hidden, in the tray, when the user signs in (`args`, --hidden at
 * the end). TryExec makes the session skip the entry once the program is
 * gone, so an uninstalled app is not looked for at every sign-in.
 * @param {{ program: string, args?: string[] }} o
 */
function autostartTarget(o) {
  const args = o.args ?? ["--hidden"];
  return { exec: [o.program, ...args].map(execArg).join(" "), tryExec: entryString(o.program) };
}

/**
 * The autostart file for this app.
 * @param {{ program: string, args?: string[], name: string, comment: string, icon: string }} o
 */
function autostartEntry(o) {
  const { exec, tryExec } = autostartTarget(o);
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Version=1.0",
    `Name=${entryString(o.name)}`,
    `Comment=${entryString(o.comment)}`,
    `Exec=${exec}`,
    `TryExec=${tryExec}`,
    `Icon=${entryString(o.icon)}`,
    "Terminal=false",
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
}

/**
 * A desktop file's [Desktop Entry] keys, as written (the first of each key;
 * comments, blank lines and other groups left out), or null when it has no
 * such group — a file no session would start.
 * @param {string} text
 */
function entryKeys(text) {
  /** @type {Map<string, string> | null} */
  let keys = null;
  let group = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const header = /^\[(.+)\]$/.exec(line);
    if (header) {
      group = header[1];
      if (group === "Desktop Entry") keys ??= new Map();
      continue;
    }
    if (group !== "Desktop Entry" || !keys || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!keys.has(key)) keys.set(key, line.slice(eq + 1).trim());
  }
  return keys;
}

/**
 * Whether an autostart file, as found, starts the app: a desktop entry, not
 * hidden, and not switched off by a desktop's own settings — GNOME's
 * X-GNOME-Autostart-enabled=false, MATE's X-MATE-Autostart-enabled=false, and
 * the like.
 * @param {string} text
 */
function autostartOn(text) {
  const keys = entryKeys(text);
  if (!keys || /^true$/i.test(keys.get("Hidden") ?? "")) return false;
  for (const [key, value] of keys) if (/^X-[A-Za-z0-9]+-Autostart-enabled$/i.test(key) && /^false$/i.test(value)) return false;
  return true;
}

/** Whether an autostart file already starts this program, as autostartTarget says. @param {string} text @param {{ program: string, args?: string[] }} o */
function autostartStarts(text, o) {
  const keys = entryKeys(text);
  const want = autostartTarget(o);
  return !!keys && keys.get("Exec") === want.exec && keys.get("TryExec") === want.tryExec;
}

/**
 * An autostart file pointed at this program again: its Exec and TryExec lines
 * replaced — or added, at the top of the entry — and every other line left as
 * the user or their desktop wrote it (a delay, a changed name, a desktop's
 * own keys). Other groups keep theirs. Null for a file with no desktop entry.
 * @param {string} text
 * @param {{ program: string, args?: string[] }} o
 */
function autostartRetarget(text, o) {
  const { exec, tryExec } = autostartTarget(o);
  const lines = text.split(/\r?\n/);
  let group = "";
  let entryAt = -1;
  let hasExec = false;
  let hasTryExec = false;
  /** @type {string[]} */
  const out = [];
  for (const line of lines) {
    const header = /^\[(.+)\]$/.exec(line.trim());
    if (header) {
      group = header[1];
      if (group === "Desktop Entry" && entryAt < 0) entryAt = out.length;
      out.push(line);
      continue;
    }
    if (group === "Desktop Entry" && /^Exec\s*=/.test(line.trim())) {
      if (!hasExec) out.push(`Exec=${exec}`);
      hasExec = true;
    } else if (group === "Desktop Entry" && /^TryExec\s*=/.test(line.trim())) {
      if (!hasTryExec) out.push(`TryExec=${tryExec}`);
      hasTryExec = true;
    } else {
      out.push(line);
    }
  }
  if (entryAt < 0) return null;
  out.splice(entryAt + 1, 0, ...(hasExec ? [] : [`Exec=${exec}`]), ...(hasTryExec ? [] : [`TryExec=${tryExec}`]));
  return out.join("\n");
}

/** The program an autostart file starts, from its TryExec key, or null. @param {string} text */
function autostartProgram(text) {
  const value = entryKeys(text)?.get("TryExec");
  return value ? value.replace(/\\\\/g, "\\") : null;
}

module.exports = {
  newer,
  platformKey,
  latestFor,
  titleBarOnScreen,
  execArg,
  autostartTarget,
  autostartEntry,
  autostartOn,
  autostartStarts,
  autostartRetarget,
  autostartProgram,
};
