// @ts-check
"use strict";

/**
 * Controller Lite as a desktop app: the main process.
 *
 * Lite is a Next.js server plus pages, and its automation runs in the server.
 * So the app is three things:
 *
 * - The server, Next's standalone build, run in an Electron utility process
 *   (server-entry.cjs) on 127.0.0.1 and a port of its own. It dies with the
 *   app. Its keys, switches and logs live in a folder of this user's alone —
 *   %LOCALAPPDATA%\<product>\data on Windows, ~/.local/share/<product>/data
 *   on Linux — never in the install folder, which an update replaces, and
 *   never in a roaming profile, so keys never leave this machine.
 * - A window onto it. Pages are sandboxed, with no Node. A link that opens a
 *   new window goes to the default browser instead, as does any navigation
 *   off the app — the city itself, the download page.
 * - A tray icon. Closing the window keeps the server — and every agent's
 *   switches — running; Quit in the tray stops it, asking the server to save
 *   on its way out. Some Linux desktops show no tray icons (GNOME without its
 *   AppIndicator extension, Fedora's by default); there the app makes none,
 *   and closing the window asks, once, whether to keep running in the
 *   background — the apps menu brings the window back, its App menu quits.
 *   Where the app cannot tell whether its icon shows (see trayKind), it acts
 *   as if there were none.
 *
 * Command line: --hidden starts in the tray alone (how it starts at sign-in;
 * with no tray to rely on, it opens minimized instead); --quit tells a running
 * copy to quit. In development only, --data-dir=<absolute path> uses another
 * data folder.
 */

const { app, BrowserWindow, Menu, Notification, Tray, dialog, nativeImage, powerMonitor, safeStorage, screen, session, shell, utilityProcess } = require("electron");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const {
  autostartEntry,
  autostartOn,
  autostartProgram,
  autostartRetarget,
  autostartStarts,
  latestFor,
  newer,
  platformKey,
  titleBarOnScreen,
} = require("./helpers.cjs");
/** What makes this app itself and no other: its name, its data folder, where it looks for updates. A fork sets its own (README, "Making it your own"). */
const IDENTITY = require("./identity.json");
const { openSeal } = require("./seal.cjs");

const windows = process.platform === "win32";
const linux = process.platform === "linux";

const PRODUCT = IDENTITY.product;
/** The data folder's name: not always the app's, since a new name must not lose sight of anybody's keys. */
const DISK_NAME = IDENTITY.diskName;
/** Also the Start-at-sign-in registry value's name (Electron's default), which the uninstaller removes. */
const APP_ID = IDENTITY.appId;
const HOST = "127.0.0.1";
const FIRST_PORT = 3002;
const LAST_PORT = 3021;
/** Null: this build never looks for updates. */
const UPDATE_URL = /** @type {string | null} */ (IDENTITY.updateUrl);
const DOWNLOAD_PAGE = IDENTITY.downloadPage;
/** Windows Defender scans every file of a new install on its first start. */
const START_WAIT_MS = 60_000;
/**
 * How long the server gets to save and stop before it is stopped regardless.
 * A Linux session stops an app it started at sign-in five seconds after
 * asking, so there the whole quit must fit well inside that.
 */
const QUIT_WAIT_MS = linux ? 3_000 : 5_000;
/** Linux: when no tray host answered at the start, look again — the desktop's tray may come up after the app. */
const TRAY_RECHECK_MS = [15_000, 60_000];
/**
 * Linux desktops whose panels show the older kind of tray icon (XEmbed) that
 * Electron makes when no StatusNotifier host answers, as XDG_CURRENT_DESKTOP
 * names them: LXDE's panel, XFCE's and MATE's notification areas, Cinnamon's,
 * and KDE's through its proxy.
 */
const XEMBED_DESKTOPS = ["lxde", "xfce", "mate", "x-cinnamon", "cinnamon", "kde"];
/** More crashes than this inside the window below, and it stops trying. */
const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 10 * 60_000;
const LOG_CAP = 2 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60_000;
/** How soon the key for saved API keys is asked for again, where Electron has yet to save its own (a new install). */
const SEAL_RETRY_MS = 3_000;
/** server-entry.cjs's exit codes. */
const LOCKED = 3;
const NO_SERVER = 4;

/* ---------- Where things live ---------- */

const dev = !app.isPackaged;
/** A `--name=value` flag's value, or null. */
const flag = (/** @type {string} */ name) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
/**
 * Where this user's own data goes: %LOCALAPPDATA% on Windows (local, never
 * roaming); on Linux $XDG_DATA_HOME, ~/.local/share by default (data, not
 * the ~/.config that dotfile tools often copy around).
 */
function dataHome() {
  if (windows) return process.env.LOCALAPPDATA || app.getPath("appData");
  const xdg = process.env.XDG_DATA_HOME;
  if (linux) return xdg && path.isAbsolute(xdg) ? xdg : path.join(os.homedir(), ".local", "share");
  return app.getPath("appData");
}
const base = path.join(dataHome(), dev ? `${DISK_NAME} (dev)` : DISK_NAME);
const dataDir = (dev && flag("data-dir")) || path.join(base, "data");
const logDir = path.join(dataDir, "logs");
const logFile = path.join(logDir, "desktop.log");
const stateFile = path.join(base, "app", "desktop.json");
const serverDir = dev ? path.join(__dirname, ".stage", "server") : path.join(process.resourcesPath, "server");
/** Unpacked beside the archive (electron-builder's asarUnpack), so the utility process loads it from disk. */
const serverEntry = path.join(__dirname.replace(/app\.asar$/, "app.asar.unpacked"), "server-entry.cjs");
const asset = (/** @type {string} */ name) => path.join(__dirname, "assets", name);

// Chromium's own profile and caches beside the data, in the local profile too.
app.setPath("userData", path.join(base, "app"));

/* ---------- State kept between runs ---------- */

/**
 * @typedef {{
 *   port?: number,
 *   trayNoteShown?: boolean,
 *   updateNoticeFor?: string,
 *   bounds?: Electron.Rectangle,
 *   closeAction?: "background" | "quit",
 *   noSandboxNoted?: boolean,
 * }} DesktopState
 */

/** @returns {DesktopState} */
function readState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile, "utf8"));
  } catch {
    return {};
  }
}

/** @param {Partial<DesktopState>} patch */
function saveState(patch) {
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(stateFile, JSON.stringify({ ...readState(), ...patch }, null, 2), { mode: 0o600 });
  } catch (err) {
    log(`could not save state: ${String(err)}`);
  }
}

/* ---------- The log: the app's own lines and the server's ---------- */

/** @type {fs.WriteStream | null} */
let logStream = null;
let logged = 0;

function openLog() {
  // The log holds the server's output: for this user's eyes only, like the data beside it.
  fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
  try {
    if (fs.statSync(logFile).size > LOG_CAP) fs.renameSync(logFile, `${logFile}.1`);
  } catch {
    // No log yet.
  }
  logged = 0;
  logStream = fs.createWriteStream(logFile, { flags: "a", mode: 0o600 });
}

/** @param {string} line */
function log(line) {
  try {
    if (!logStream) openLog();
    const text = `${new Date().toISOString()} ${line}\n`;
    logStream?.write(text);
    logged += text.length;
    if (logged > LOG_CAP) {
      logStream?.end();
      logStream = null;
    }
  } catch {
    // A log that cannot be written is not worth stopping for.
  }
}

/** @param {string} who @param {Buffer | string} chunk */
function logOutput(who, chunk) {
  // eslint-disable-next-line no-control-regex
  for (const line of String(chunk).replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/)) {
    if (line.trim()) log(`${who}: ${line}`);
  }
}

/* ---------- Speaking to the person ---------- */

/** The window, when it is there to be a dialog's parent: a dialog with a hidden parent may never be seen. */
function visibleWindow() {
  return win && !win.isDestroyed() && win.isVisible() ? win : null;
}

/** @param {Electron.MessageBoxOptions} options */
function messageBox(options) {
  const parent = visibleWindow();
  return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
}

/** A web page in the default browser; a failure is logged, never thrown at the person. @param {string} url */
function openUrl(url) {
  shell.openExternal(url).catch((err) => log(`could not open ${new URL(url).origin}: ${String(err)}`));
}

/**
 * A folder or file in the system's own app for it. When there is none to hand
 * it to — no xdg-open, on some Linux systems an AppImage runs on — the path is
 * shown instead, so it can be found by hand.
 * @param {string} target
 */
async function openItem(target) {
  const problem = await shell.openPath(target).catch((err) => String(err));
  if (!problem) return;
  log(`could not open ${target}: ${problem}`);
  await messageBox({ type: "info", title: PRODUCT, message: "It's here", detail: `${target}\n\n(${problem})` });
}

/**
 * Notifications are held until clicked or closed: Electron keeps only a weak
 * hold on one, and a notification collected in the meantime no longer hears
 * its click.
 * @type {Set<Notification>}
 */
const notes = new Set();

/**
 * The app's icon at the size a notification shows it. On Linux the image
 * travels whole, pixel by pixel, to the notification server, and the app waits
 * for the answer: the 1024 px icon (4 MB) held the app up for seconds.
 * @type {Electron.NativeImage | null}
 */
let noteIcon = null;
function notificationIcon() {
  noteIcon ??= nativeImage.createFromPath(asset("icon.png")).resize({ width: 128, height: 128, quality: "best" });
  return noteIcon;
}

/** @param {{ title: string, body: string, onClick?: () => void }} o @returns {boolean} whether it could be shown */
function notify(o) {
  if (!Notification.isSupported()) return false;
  const note = new Notification({ title: o.title, body: o.body, icon: notificationIcon() });
  notes.add(note);
  const release = () => notes.delete(note);
  note.on("click", () => {
    release();
    o.onClick?.();
  });
  note.on("close", release);
  note.show();
  return true;
}

/* ---------- The port ---------- */

/** Whether nothing holds this port. "Permission denied" counts as held: Windows reserves ranges for Hyper-V and WSL. */
function portFree(/** @type {number} */ port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen({ port, host: HOST, exclusive: true }, () => probe.close(() => resolve(true)));
  });
}

/** Whether Controller Lite (or something that answers like it) is up on this port. */
function liteAt(/** @type {number} */ port, timeoutMs = 1_500) {
  return new Promise((resolve) => {
    const req = http.get({ host: HOST, port, path: "/api/health", timeout: timeoutMs }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => {
        if (body.length < 200) body += c;
      });
      res.on("end", () => resolve(res.statusCode === 200 && /"ok"\s*:\s*true/.test(body)));
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
  });
}

/**
 * The port to serve on: the one used last (pages keep their settings per
 * port), else 3002, else the next free one. Finding Lite already up on 3002
 * or the last port — a copy run from a terminal, most likely — is said out
 * loud rather than quietly stepped around: two controllers on the same agents
 * keep taking control from each other.
 */
async function choosePort() {
  const last = readState().port;
  /** @type {number[]} */
  const candidates = [];
  if (typeof last === "number" && Number.isInteger(last) && last >= 1024 && last <= 65535) candidates.push(last);
  for (let p = FIRST_PORT; p <= LAST_PORT; p++) candidates.push(p);
  const order = [...new Set(candidates)];

  // Lite's usual port and the last one used are looked at first, whichever
  // port this run ends up on: a Lite already answering there is another
  // controller, very likely holding the same keys.
  for (const port of new Set([FIRST_PORT, ...candidates.slice(0, 1)])) {
    if ((await portFree(port)) || !(await liteAt(port))) continue;
    log(`Controller Lite already answers on port ${port}`);
    const { response } = await messageBox({
      type: "warning",
      title: PRODUCT,
      message: "Controller Lite is already running on this computer",
      detail:
        `Something answering like Controller Lite is on port ${port} — perhaps a copy started from a terminal.\n\n` +
        "Two controllers must never drive the same agents: they keep taking control from each other. " +
        "Start this one as well only if the two hold different keys.",
      buttons: ["Quit", "Start anyway"],
      defaultId: 0,
      cancelId: 0,
    });
    if (response === 0) return null;
    break;
  }

  for (const port of order) if (await portFree(port)) return port;
  throw new Error(`No free port between ${FIRST_PORT} and ${LAST_PORT}.`);
}

/* ---------- The server ---------- */

/** @type {Electron.UtilityProcess | null} */
let server = null;
let port = 0;
let origin = "";
let ready = false;
let quitting = false;
/** @type {number[]} */
let crashes = [];

/** The server's environment: this one, cleaned of anything that would point it elsewhere, then Lite's own settings. */
function serverEnv() {
  /** @type {Record<string, string>} */
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    const k = key.toUpperCase();
    // HOSTNAME first of all: Git Bash and others set it to the machine's
    // name, and Next would then listen on the network. And no inherited
    // MCITY_* — a developer's tokens or data folder are not this app's.
    if (k === "HOSTNAME" || k === "PORT" || k === "NODE_ENV" || k === "NODE_OPTIONS") continue;
    if (k.startsWith("MCITY_") || k.startsWith("ELECTRON_") || k.startsWith("__NEXT")) continue;
    env[key] = value;
  }
  return {
    ...env,
    HOSTNAME: HOST,
    PORT: String(port),
    NODE_ENV: "production",
    MCITY_DATA_DIR: dataDir,
    NEXT_TELEMETRY_DISABLED: "1",
    // A Linux logout can end the app with no chance to save on the way out
    // (the display or session bus gone first): history is written sooner there.
    ...(linux ? { MCITY_HISTORY_SAVE_MS: "15000" } : {}),
  };
}

/**
 * What seals the API keys the server saves (seal.cjs), the one in use first.
 * Kept here for a server started again after a crash. None outside Windows:
 * there the files are this user's alone, and no more.
 * @type {string[]}
 */
let sealKeys = [];
let sealNote = "";

/** Opened before the server starts, which needs its keys at once to take up the switches. */
async function loadSeal() {
  if (!windows) return;
  const opened = await openSeal({ storage: safeStorage, dataDir, localState: path.join(app.getPath("userData"), "Local State") });
  sealKeys = opened.keys;
  if (opened.note !== sealNote) log(`saved keys: ${opened.note}`);
  sealNote = opened.note;
  // A new install: Electron writes its own key within seconds, and the server is told then.
  if (opened.later) setTimeout(() => void loadSeal().then(() => giveSeal(server)), SEAL_RETRY_MS).unref();
}

/** In memory, never in its environment, which other programs of this user can list. */
function giveSeal(/** @type {Electron.UtilityProcess | null} */ child) {
  try {
    child?.postMessage({ type: "seal", keys: sealKeys });
  } catch {
    // Gone already.
  }
}

function startServer() {
  const serverJs = path.join(serverDir, "server.js");
  if (!fs.existsSync(serverJs)) {
    void fatal(
      "Controller Lite's server is missing",
      dev ? "Run `npm run desktop:stage` in the controller-lite folder first." : "Reinstalling Controller Lite should put it back.",
    );
    return;
  }
  const child = utilityProcess.fork(serverEntry, [serverJs], {
    env: serverEnv(),
    cwd: serverDir,
    stdio: "pipe",
    serviceName: "Controller Lite server",
  });
  server = child;
  giveSeal(child);
  child.stdout?.on("data", (c) => logOutput("server", c));
  child.stderr?.on("data", (c) => logOutput("server!", c));
  child.on("message", (m) => {
    if (m && m.type === "runtime") checkRuntime(m);
  });
  child.once("exit", (code) => void serverExited(child, code));
  log(`server starting: ${origin}, data in ${dataDir}`);
}

/** Lite needs Node 22.13 or later, with fetch and WebSocket built in. */
function checkRuntime(/** @type {{ node: string, fetch: boolean, webSocket: boolean }} */ m) {
  log(`server runtime: Node ${m.node}, fetch ${m.fetch}, WebSocket ${m.webSocket}`);
  const [major, minor] = String(m.node).split(".").map(Number);
  const oldNode = major < 22 || (major === 22 && minor < 13);
  if (oldNode || !m.fetch || !m.webSocket) {
    void fatal("This build cannot run Controller Lite", `Its built-in Node is ${m.node}; Controller Lite needs 22.13 or later, with fetch and WebSocket.`);
  }
}

/** @param {Electron.UtilityProcess} child @param {number} code */
async function serverExited(child, code) {
  if (child !== server) return;
  server = null;
  log(`server exited (code ${code})`);
  if (quitting) return;
  ready = false;
  updateTray();
  if (code === LOCKED) {
    await fatal(
      "Another Controller Lite is using this app's data",
      `Only one server may hold these keys at a time. Quit the other one — ${
        windows ? "look for its icon in the tray" : "from its tray icon, or its window's App menu"
      } — and start this again.`,
    );
    return;
  }
  if (code === NO_SERVER) {
    await fatal("Controller Lite's server could not start", "Its files are incomplete. Reinstalling Controller Lite should fix it.");
    return;
  }
  const now = Date.now();
  crashes = [...crashes.filter((t) => now - t < RESTART_WINDOW_MS), now];
  if (crashes.length > MAX_RESTARTS) {
    await fatal(
      "Controller Lite's server keeps stopping",
      `It stopped ${crashes.length} times in a few minutes, so it has not been started again. The log says why:\n${logFile}`,
    );
    return;
  }
  log(`restarting the server (${crashes.length} of ${MAX_RESTARTS})`);
  await new Promise((r) => setTimeout(r, 2_000 * crashes.length));
  if (quitting) return;
  startServer();
  if (await waitForServer()) {
    ready = true;
    updateTray();
    if (win && !win.isDestroyed()) win.loadURL(home());
  }
}

/** Until the server answers, or it gives up, or the server stops. */
async function waitForServer() {
  const deadline = Date.now() + START_WAIT_MS;
  const child = server;
  while (Date.now() < deadline && server && server === child) {
    if (await liteAt(port, 2_000)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

/** Ask the server to save and stop; after a few seconds, stop it regardless. */
function stopServer() {
  return new Promise((resolve) => {
    const child = server;
    if (!child) return resolve(undefined);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(undefined);
    };
    child.once("exit", finish);
    try {
      child.postMessage("quit");
    } catch {
      // Already on its way out.
    }
    setTimeout(() => {
      if (done) return;
      log("the server did not stop when asked; stopping it");
      child.kill();
      setTimeout(finish, 1_000);
    }, QUIT_WAIT_MS);
  });
}

/* ---------- The window ---------- */

/** @type {BrowserWindow | null} */
let win = null;
const home = () => `${origin}/agents`;
/**
 * The page shown while the server starts, as a data: URL. The file it comes
 * from sits in the app's archive (app.asar), and with the fuse that takes
 * file:// pages' extra privileges away, Chromium cannot read a page from in
 * there — the window stayed blank until the server answered. The main
 * process reads it as it reads any file.
 */
function loadingUrl() {
  let html;
  try {
    html = fs.readFileSync(path.join(__dirname, "loading.html"), "utf8");
  } catch {
    html = `<!doctype html><meta charset="utf-8"><title>${PRODUCT}</title><body style="background:#0f1216;color:#d9dde3;font:15px system-ui">Starting Controller Lite…`;
  }
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/** Whether a URL is this app's own server. */
function ours(/** @type {string} */ url) {
  try {
    return origin !== "" && new URL(url).origin === origin;
  } catch {
    return false;
  }
}

/** Anywhere else goes to the default browser — https, or this app's own pages (to use a wallet extension there). */
function openOutside(/** @type {string} */ url) {
  try {
    const u = new URL(url);
    if (u.protocol === "https:" || (u.protocol === "http:" && ours(u.href))) {
      openUrl(u.href);
      log(`opened in the browser: ${u.origin}${u.pathname}`);
    } else {
      log(`refused to open: ${u.protocol}`);
    }
  } catch {
    // Not a URL.
  }
}

/** @param {{ minimized?: boolean }} [opts] minimized: opened in the taskbar only (a sign-in start with no tray to sit in) */
function showWindow(opts = {}) {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return;
  }
  const bounds = readState().bounds;
  // Back where it was, as long as that is still on a screen — a display
  // since unplugged would put it out of reach — and otherwise centred. On
  // Linux only its size: Wayland tells a window nothing of where it is
  // (every one reads 0,0), so a saved position means nothing there.
  const place = !linux && bounds && titleBarOnScreen(bounds, screen.getAllDisplays().map((d) => d.workArea)) ? { x: bounds.x, y: bounds.y } : {};
  const w = new BrowserWindow({
    width: bounds?.width ?? 1320,
    height: bounds?.height ?? 880,
    ...place,
    minWidth: 360,
    minHeight: 480,
    title: PRODUCT,
    // Windows picks the drawing made for each size out of an .ico; a .png it shrinks, and the mark blurs.
    icon: asset(windows ? "icon.ico" : "icon.png"),
    backgroundColor: "#0f1216",
    autoHideMenuBar: true,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win = w;
  w.once("ready-to-show", () => (opts.minimized ? w.minimize() : w.show()));
  // With no tray to rely on, closing the window is a choice: asked once, it
  // is let through (closeAnswered) or turned into a quit.
  let closeAnswered = false;
  w.on("close", (e) => {
    saveState({ bounds: w.getNormalBounds() });
    // On Linux the X window goes only once the main thread is free again, so
    // anything the "closed" handler waits on (a notification: libnotify sends
    // it synchronously) would hold the window on screen. Hidden first, it
    // leaves at once.
    if (!linux || trayShown() || quitting || closeAnswered) {
      if (linux) w.hide();
      return;
    }
    const choice = readState().closeAction;
    if (choice === "background") {
      w.hide();
      return;
    }
    e.preventDefault();
    if (choice === "quit") {
      void quitAll();
      return;
    }
    void (async () => {
      const { response, checkboxChecked } = await messageBox({
        type: "question",
        title: PRODUCT,
        message: "Keep Controller Lite running in the background?",
        detail:
          "Your agents' switches keep working while it runs. " +
          (tray
            ? `To come back, use its tray icon if your panel shows one, or ${comeBack()}. `
            : `This desktop shows no tray icons, so there is none to come back by: ${comeBack()}. `) +
          "Quit it from its window's App menu (Ctrl+Q).",
        buttons: ["Keep running", "Quit", "Cancel"],
        defaultId: 0,
        cancelId: 2,
        checkboxLabel: "Don't ask again",
        checkboxChecked: false,
      });
      if (response === 2) return;
      if (checkboxChecked) saveState({ closeAction: response === 1 ? "quit" : "background" });
      if (response === 1) {
        void quitAll();
        return;
      }
      closeAnswered = true;
      if (!w.isDestroyed()) w.close();
    })();
  });
  w.on("closed", () => {
    if (win === w) win = null;
    if (quitting) return;
    // The first time: say where it went, and why.
    if (readState().trayNoteShown) return;
    if (windows && tray) {
      tray.displayBalloon({
        iconType: "info",
        title: "Still running in the tray",
        content: "Controller Lite keeps going here so your agents' switches keep working. Right-click this icon to quit.",
      });
      saveState({ trayNoteShown: true });
    } else if (linux) {
      const shown = notify(
        trayShown()
          ? { title: "Still running in the tray", body: "Controller Lite keeps going so your agents' switches keep working. Its tray icon opens it again, or quits it." }
          : {
              title: "Still running in the background",
              body:
                "Controller Lite keeps going so your agents' switches keep working. To come back, " +
                `${tray ? `use its tray icon if your panel shows one, or ${comeBack()}` : comeBack()}; quit it from its window's App menu.`,
            },
      );
      if (shown) saveState({ trayNoteShown: true });
    }
  });
  if (ready) void w.loadURL(home());
  else void w.loadURL(loadingUrl());
}

/* ---------- The tray ---------- */

/** @type {Tray | null} */
let tray = null;
/** Linux: the tray icon is the older kind, made with no host there to show it (trayKind). */
let trayFallback = false;
/** A tray icon to rely on: made where a host shows it (always, outside Linux). */
const trayShown = () => !!tray && !trayFallback;
/** @type {{ version: string } | null} */
let update = null;

function trayImage() {
  const img = nativeImage.createFromPath(asset("tray-16.png"));
  try {
    img.addRepresentation({ scaleFactor: 2, buffer: fs.readFileSync(asset("tray-32.png")) });
  } catch {
    // One size will do.
  }
  return img;
}

/**
 * Linux: whether a tray host is on the session bus — the desktop shows tray
 * icons — asked as Chromium asks before it makes one: does anyone own
 * org.kde.StatusNotifierWatcher, and has a host registered with it. Without
 * one Electron would fall back to an old kind of tray that today's desktops
 * do not show. Asked with gdbus or busctl from the system's own folders, and
 * without the library path an AppImage's launcher sets, which points at its
 * own folders. No answer, or no tool to ask with, counts as no tray.
 * @returns {Promise<boolean>}
 */
async function trayHostPresent() {
  const env = { ...process.env };
  delete env.LD_LIBRARY_PATH;
  /** @param {string} file @param {string[]} args @returns {Promise<string | null>} */
  const ask = (file, args) => new Promise((done) => execFile(file, args, { env, timeout: 2_000 }, (err, out) => done(err ? null : String(out))));
  for (const dir of ["/usr/bin", "/bin"]) {
    const gdbus = path.join(dir, "gdbus");
    if (fs.existsSync(gdbus)) {
      const owned = await ask(gdbus, ["call", "--session", "--dest", "org.freedesktop.DBus", "--object-path", "/org/freedesktop/DBus", "--method", "org.freedesktop.DBus.NameHasOwner", "org.kde.StatusNotifierWatcher"]);
      if (owned !== null) {
        if (!/true/.test(owned)) return false;
        const host = await ask(gdbus, ["call", "--session", "--dest", "org.kde.StatusNotifierWatcher", "--object-path", "/StatusNotifierWatcher", "--method", "org.freedesktop.DBus.Properties.Get", "org.kde.StatusNotifierWatcher", "IsStatusNotifierHostRegistered"]);
        return host !== null && /true/.test(host);
      }
    }
    const busctl = path.join(dir, "busctl");
    if (fs.existsSync(busctl)) {
      const owned = await ask(busctl, ["--user", "call", "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "NameHasOwner", "s", "org.kde.StatusNotifierWatcher"]);
      if (owned !== null) {
        if (!/true/.test(owned)) return false;
        const host = await ask(busctl, ["--user", "get-property", "org.kde.StatusNotifierWatcher", "/StatusNotifierWatcher", "org.kde.StatusNotifierWatcher", "IsStatusNotifierHostRegistered"]);
        return host !== null && /true/.test(host);
      }
    }
  }
  return false;
}

/**
 * Linux: which tray icon to make, if any.
 *
 * - "host": a StatusNotifier host answers (KDE, Ubuntu's GNOME, XFCE, MATE,
 *   Cinnamon, LXQt…), so the icon shows, as on Windows.
 * - "fallback": none answers, on an X11 desktop whose panel is known to show
 *   the older kind of icon (XEmbed, through GTK 3) that Electron then makes
 *   instead (XEMBED_DESKTOPS). Nothing tells the app whether it really shows —
 *   on a panel that shows only the new kind, it is there but unseen — so the
 *   app also acts as with no tray: closing the window asks, a sign-in start
 *   shows the window minimized, and a host that comes up later (a panel
 *   slower than the app at sign-in) gets the real icon instead.
 * - null: no icon at all — on GNOME, which has not shown the older kind for
 *   years, on Wayland, which cannot, and on any desktop not known to show it
 *   (elementary's Pantheon, a bare window manager).
 * @returns {Promise<"host" | "fallback" | null>}
 */
async function trayKind() {
  if (!linux || (await trayHostPresent())) return "host";
  const desktops = (process.env.XDG_CURRENT_DESKTOP ?? "").toLowerCase().split(":");
  const wayland = process.env.XDG_SESSION_TYPE === "wayland" || !!process.env.WAYLAND_DISPLAY;
  if (wayland || !process.env.DISPLAY || desktops.includes("gnome")) return null;
  return desktops.some((d) => XEMBED_DESKTOPS.includes(d)) ? "fallback" : null;
}

/** @param {"host" | "fallback"} kind */
function createTray(kind) {
  if (tray || quitting) return;
  tray = new Tray(trayImage());
  trayFallback = kind === "fallback";
  tray.on("click", () => showWindow());
  updateTray();
}

const LOGIN = { args: ["--hidden"] };

/** Linux's start-at-sign-in file: an XDG autostart entry, named for the app. */
function autostartFile() {
  const xdg = process.env.XDG_CONFIG_HOME;
  return path.join(xdg && path.isAbsolute(xdg) ? xdg : path.join(os.homedir(), ".config"), "autostart", `${APP_ID}.desktop`);
}

/**
 * What a Linux sign-in should start: for an AppImage, the .AppImage file
 * itself ($APPIMAGE) — this process runs from a mount that is gone after the
 * session — and otherwise this program. $APPIMAGE is trusted only when this
 * process really runs from inside that AppImage ($APPDIR): a program started
 * from another AppImage inherits that one's.
 */
function linuxProgram() {
  const image = process.env.APPIMAGE;
  const mount = process.env.APPDIR;
  if (image && mount && path.isAbsolute(image) && process.execPath.startsWith(path.join(mount, path.sep))) return image;
  return process.execPath;
}

/** Whether this copy runs from an AppImage (see linuxProgram). */
const inAppImage = () => linux && linuxProgram() !== process.execPath;

/** How to get the window back with no tray: an AppImage has no apps-menu entry. */
const comeBack = () => (inAppImage() ? "run the AppImage file again" : "open Controller Lite again from your apps menu");

/**
 * What this copy's sign-in entry should start. An AppImage running unpacked
 * (--appimage-extract-and-run: a system without FUSE) is started the same
 * way at sign-in, or it would not start at all.
 */
function autostartWanted() {
  const mount = process.env.APPDIR ?? "";
  const extracted = inAppImage() && (process.env.APPIMAGE_EXTRACT_AND_RUN === "1" || path.basename(mount).startsWith("appimage_extracted_"));
  return { program: linuxProgram(), args: extracted ? ["--appimage-extract-and-run", "--hidden"] : ["--hidden"] };
}

/** @param {string} [text] the entry, or a new one */
function writeAutostart(text) {
  fs.mkdirSync(path.dirname(autostartFile()), { recursive: true });
  fs.writeFileSync(
    autostartFile(),
    text ??
      autostartEntry({
        ...autostartWanted(),
        name: PRODUCT,
        comment: "Starts Controller Lite in the background when you sign in, so your agents' switches keep working",
        icon: IDENTITY.packageName,
      }),
  );
}

/** Whether the app starts, in the tray, when this user signs in. Only an installed copy can. */
function startsAtSignIn() {
  if (!app.isPackaged) return false;
  if (linux) {
    try {
      return autostartOn(fs.readFileSync(autostartFile(), "utf8"));
    } catch {
      return false;
    }
  }
  return app.getLoginItemSettings(LOGIN).openAtLogin;
}

/** @param {boolean} on */
function setStartAtSignIn(on) {
  if (!app.isPackaged) return;
  if (linux) {
    // Electron's own setting does nothing on Linux; the desktop reads this file.
    try {
      if (on) writeAutostart();
      else fs.rmSync(autostartFile(), { force: true });
    } catch (err) {
      log(`could not change start at sign-in: ${String(err)}`);
      void messageBox({ type: "error", title: PRODUCT, message: "Couldn't change Start when I sign in", detail: `${autostartFile()}\n\n${String(err)}` });
    }
  } else {
    app.setLoginItemSettings({ ...LOGIN, openAtLogin: on });
  }
  log(`start at sign-in: ${startsAtSignIn() ? "on" : "off"}`);
  refreshMenus();
}

/**
 * Linux: a sign-in entry that names another program — an AppImage since moved
 * or replaced by a newer file, the old one deleted — would start nothing. So
 * each start points an entry that is on back at this copy: its Exec and
 * TryExec lines only, leaving whatever else the user or their desktop's
 * startup settings put there (a delay, a name). One switched off is left
 * alone.
 */
function keepAutostartCurrent() {
  if (!linux || !app.isPackaged) return;
  let text;
  try {
    text = fs.readFileSync(autostartFile(), "utf8");
  } catch {
    return;
  }
  const wanted = autostartWanted();
  if (!autostartOn(text) || autostartStarts(text, wanted)) return;
  const next = autostartRetarget(text, wanted);
  if (!next) return;
  try {
    writeAutostart(next);
    log(`start at sign-in now starts ${wanted.program} (it named ${autostartProgram(text) ?? "nothing"})`);
  } catch (err) {
    log(`could not update start at sign-in: ${String(err)}`);
  }
}

/**
 * The settings both menus carry — the tray's and the window's App menu, so
 * they can be reached without a tray too — built afresh each time, so either
 * menu shows what is true now.
 * @returns {Electron.MenuItemConstructorOptions[]}
 */
function settingsItems() {
  return [
    {
      label: "Start when I sign in",
      type: "checkbox",
      enabled: app.isPackaged,
      checked: startsAtSignIn(),
      click: (item) => setStartAtSignIn(item.checked),
    },
    ...(UPDATE_URL
      ? [
          update
            ? { label: `Version ${update.version} is out — download`, click: () => openUrl(DOWNLOAD_PAGE) }
            : { label: "Check for updates", click: () => void checkForUpdates(true) },
        ]
      : []),
  ];
}

/** The tray's menu and the window's, rebuilt together whenever a setting they show changes. */
function refreshMenus() {
  updateTray();
  Menu.setApplicationMenu(appMenu());
}

function updateTray() {
  if (!tray) return;
  const state = ready ? "running" : quitting ? "stopping" : "starting";
  tray.setToolTip(`${PRODUCT} — ${state}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      // GNOME's tray shows no tooltips: on Linux the state heads the menu instead.
      ...(linux ? /** @type {Electron.MenuItemConstructorOptions[]} */ ([{ label: `Controller Lite is ${state}`, enabled: false }, { type: "separator" }]) : []),
      { label: "Open Controller Lite", click: () => showWindow() },
      { label: "Open in your browser", enabled: ready, click: () => openUrl(home()) },
      { type: "separator" },
      ...settingsItems(),
      { label: "Open data folder", click: () => void openItem(dataDir) },
      { type: "separator" },
      { label: "Quit Controller Lite", click: () => void quitAll() },
    ]),
  );
}

/* ---------- Updates: told, never installed ---------- */

/** This system, as the download manifest names it: windows-x64, linux-x64. */
const PLATFORM = platformKey(process.platform, process.arch);

/**
 * What the download page says is the latest version for this system (its own
 * entry in the manifest; see latestFor in helpers.cjs). A newer one gets a
 * notice and a menu item that opens the page; installing it stays the
 * person's own act. Nothing about them is sent: it is a plain request.
 */
async function checkForUpdates(/** @type {boolean} */ asked) {
  if (!UPDATE_URL) return;
  /** @type {unknown} */
  let info = null;
  try {
    const res = await fetch(UPDATE_URL, { signal: AbortSignal.timeout(10_000), headers: { accept: "application/json" } });
    if (res.ok) info = await res.json();
    else if (res.status !== 404) throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    log(`update check failed: ${String(err)}`);
    if (asked) {
      await messageBox({ type: "info", title: PRODUCT, message: "Couldn't check for updates just now", detail: "Try again in a while." });
    }
    return;
  }
  const latest = latestFor(info, PLATFORM);
  if (latest && newer(latest, app.getVersion())) {
    update = { version: latest };
    refreshMenus();
    if (asked || readState().updateNoticeFor !== latest) {
      saveState({ updateNoticeFor: latest });
      notify({ title: `Controller Lite ${latest} is out`, body: "Click to open the download page.", onClick: () => openUrl(DOWNLOAD_PAGE) });
    }
    return;
  }
  if (asked) {
    await messageBox({
      type: "info",
      title: PRODUCT,
      message: latest
        ? `You have the latest version (${app.getVersion()})`
        : process.platform === "win32"
          ? "No release is published yet"
          : "No release for this system is listed yet",
      detail: latest ? "" : `This is version ${app.getVersion()}.`,
    });
  }
}

/* ---------- Stopping ---------- */

async function quitAll() {
  if (quitting) return;
  quitting = true;
  log("quitting");
  updateTray();
  await stopServer();
  tray?.destroy();
  tray = null;
  log("quit");
  logStream?.end();
  app.exit(0);
}

/** @param {string} message @param {string} detail */
async function fatal(message, detail) {
  log(`stopped: ${message}. ${detail}`);
  if (quitting) return;
  const { response } = await messageBox({
    type: "error",
    title: PRODUCT,
    message,
    detail,
    buttons: ["Quit", "Open the log"],
    defaultId: 0,
    cancelId: 0,
  });
  if (response === 1) await openItem(logFile);
  await quitAll();
}

/**
 * Windows signing out or shutting down: the app hears it only through a
 * window, so one hidden window stays open for it, and the server is asked to
 * save before the session ends.
 */
function watchSessionEnd() {
  const listener = new BrowserWindow({ show: false, width: 1, height: 1, skipTaskbar: true, focusable: false, webPreferences: { sandbox: true } });
  listener.on("query-session-end", () => {
    log("Windows is ending the session");
    void quitAll();
  });
  listener.on("session-end", () => {
    try {
      server?.postMessage("quit");
    } catch {
      // Gone.
    }
  });
}

/* ---------- Every page this app opens ---------- */

app.on("web-contents-created", (_e, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (e, url) => {
    if (ours(url)) return;
    e.preventDefault();
    openOutside(url);
  });
  contents.on("will-attach-webview", (e) => e.preventDefault());
});

function appMenu() {
  return Menu.buildFromTemplate([
    {
      label: "&App",
      submenu: [
        {
          label: "Open in your browser",
          click: () => {
            if (ready) openUrl(home());
          },
        },
        { label: "Open data folder", click: () => void openItem(dataDir) },
        { label: "Open the log", click: () => void openItem(logFile) },
        { type: "separator" },
        ...settingsItems(),
        { type: "separator" },
        { label: "Close window", role: "close" },
        { label: "Quit Controller Lite", accelerator: "CmdOrCtrl+Q", click: () => void quitAll() },
      ],
    },
    {
      label: "&Edit",
      submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }],
    },
    {
      label: "&View",
      submenu: [
        { role: "reload" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        { role: "toggleDevTools" },
      ],
    },
  ]);
}

/* ---------- Start ---------- */

/**
 * Outside Windows, the app's folders are this user's alone (0700), whatever
 * made them: an older version, a copy of a .data folder brought over by
 * hand. (Chromium makes its own profile folder that way; the server makes
 * its files 0600.) A file system with no modes is let be.
 */
function privateFolders() {
  if (windows) return;
  for (const folder of [base, path.join(base, "app"), dataDir]) {
    try {
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      fs.chmodSync(folder, 0o700);
    } catch {
      // Nothing to set, or not ours to set.
    }
  }
}

/**
 * Linux: an AppImage on a system that keeps programs out of user namespaces
 * (Ubuntu 24.04 and later) is started by its launcher with Chromium's sandbox
 * off. Said once, with where the .deb is — the .deb keeps the sandbox.
 */
function noteSandbox() {
  if (!inAppImage() || !app.commandLine.hasSwitch("no-sandbox") || readState().noSandboxNoted) return;
  log("running from an AppImage without Chromium's sandbox");
  const shown = notify({
    title: "Running without Chromium's sandbox",
    body: "This system keeps AppImages from using it. The .deb from the download page keeps it — click to open the page.",
    onClick: () => openUrl(DOWNLOAD_PAGE),
  });
  if (shown) saveState({ noSandboxNoted: true });
}

async function start() {
  privateFolders();
  if (windows) app.setAppUserModelId(APP_ID);
  log(`starting ${PRODUCT} ${app.getVersion()}${dev ? " (development)" : ""}`);
  if (!path.isAbsolute(dataDir)) {
    await fatal("The data folder must be an absolute path", dataDir);
    return;
  }
  Menu.setApplicationMenu(appMenu());

  // Only what a page here needs: writing to the clipboard (the copy buttons).
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, permission, done) => done(permission === "clipboard-sanitized-write"));
  ses.setPermissionCheckHandler((_wc, permission) => permission === "clipboard-sanitized-write");

  const hidden = process.argv.includes("--hidden");
  const kind = await trayKind();
  if (kind) createTray(kind);
  if (kind === "fallback") {
    log(`no StatusNotifier host on this X11 desktop (${process.env.XDG_CURRENT_DESKTOP}): making the older kind of tray icon, which its panel may show; closing the window will still ask`);
  } else if (!kind) {
    log(`this desktop shows no tray icons: closing the window will ask, and the way back is to ${comeBack()}`);
  }
  if (!trayShown()) {
    // The desktop's tray may come up after the app does — at sign-in above all.
    for (const ms of TRAY_RECHECK_MS) {
      setTimeout(() => {
        void (async () => {
          if (trayShown() || quitting || !(await trayHostPresent())) return;
          // The older kind of icon never turns into the new kind: made again.
          tray?.destroy();
          tray = null;
          createTray("host");
          log("a tray came up: the tray icon is there now");
        })();
      }, ms);
    }
  }

  if (!windows) {
    // Electron stops the app gracefully on the first SIGTERM, SIGINT or SIGHUP,
    // then lets the same signal kill it outright — and the server with it,
    // mid-save (Ctrl+C pressed twice, a supervisor that asks again). Taken over
    // here, once Electron has set its own: every signal asks for the same quit,
    // which is bounded anyway (QUIT_WAIT_MS).
    for (const signal of /** @type {NodeJS.Signals[]} */ (["SIGTERM", "SIGINT", "SIGHUP"])) process.on(signal, () => void quitAll());
  }

  if (windows) {
    watchSessionEnd();
  } else {
    // The system shutting down: saved and stopped while it waits.
    powerMonitor.on("shutdown", function onShutdown() {
      // Electron hands over an event (its types say nothing) whose
      // preventDefault holds the shutdown back until the app has quit.
      const event = /** @type {{ preventDefault?: () => void } | undefined} */ (arguments[0]);
      event?.preventDefault?.();
      log("the system is shutting down");
      void quitAll();
    });
  }
  // Electron also ends without before-quit — when the display or the session
  // bus goes away, as at some Linux logouts. A last word to the server, then,
  // so it saves on its way out.
  app.on("quit", () => {
    if (quitting) return;
    try {
      server?.postMessage("quit");
    } catch {
      // Gone already.
    }
  });
  keepAutostartCurrent();

  // With no tray to rely on, a sign-in start opens the window minimized rather than not at all.
  if (!hidden) showWindow();
  else if (!trayShown()) showWindow({ minimized: true });

  let chosen;
  try {
    chosen = await choosePort();
  } catch (err) {
    await fatal("Controller Lite could not find a port to use", String(err instanceof Error ? err.message : err));
    return;
  }
  if (chosen === null) {
    await quitAll();
    return;
  }
  port = chosen;
  origin = `http://${HOST}:${port}`;
  saveState({ port });
  await loadSeal();
  startServer();
  if (!(await waitForServer())) {
    if (server) await fatal("Controller Lite's server did not start", `It gave no answer within a minute. The log may say why:\n${logFile}`);
    return;
  }
  ready = true;
  log(`ready on ${origin}`);
  updateTray();
  if (win && !win.isDestroyed()) void win.loadURL(home());
  noteSandbox();

  setTimeout(() => void checkForUpdates(false), 60_000);
  setInterval(() => void checkForUpdates(false), DAY_MS);
}

if (!app.requestSingleInstanceLock()) {
  // Another copy is running: it has been told (second-instance), and this one goes.
  app.quit();
} else if (process.argv.includes("--quit")) {
  // Asked to quit, with nothing running to quit.
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    if (argv.includes("--quit")) void quitAll();
    else if (!argv.includes("--hidden")) showWindow();
  });
  // Closing the last window keeps the app — and the agents' switches — running
  // in the tray (or, with no tray, in the background, once asked; see showWindow).
  app.on("window-all-closed", () => {});
  app.on("before-quit", (e) => {
    if (quitting) return;
    e.preventDefault();
    void quitAll();
  });
  void app.whenReady().then(start);
}
