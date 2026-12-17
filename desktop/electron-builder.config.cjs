// @ts-check
"use strict";

/**
 * How the installers are made: the Windows one (`npm run dist` here, or
 * `npm run desktop:dist` from the project folder, which builds and stages the
 * server first), and the Linux .deb and AppImage, which must be made on Linux
 * — the release pipeline makes them in a container (scripts/release/).
 *
 * - The app itself is small: main.cjs, the server wrapper, the loading page
 *   and the icons. The wrapper is unpacked from the archive so the utility
 *   process loads it from disk.
 * - The server (desktop/.stage/server, from scripts/desktop-prepare.mjs) is
 *   copied in after packing, by scripts/after-pack.cjs, into
 *   resources\server — not through extraResources, whose file filters can
 *   drop node_modules and .next. The hook counts the files against the stage.
 * - Fuses lock the binary down: it cannot be run as plain Node, ignores
 *   NODE_OPTIONS and refuses an inspector, and loads its app only from its
 *   own archive. (A utility process is none of those, so the server runs.)
 * - The installer is per-user — no administrator prompt — and one click:
 *   it installs, adds Start-menu and desktop shortcuts, and starts the app.
 *   Uninstalling keeps the data folder (keys, switches, logs); installer.nsh
 *   removes the Start-at-sign-in entry.
 * - Unsigned for now: Windows' SmartScreen asks once, "More info → Run anyway".
 * - Linux: a .deb (installs into /opt with a launcher and icons, and keeps
 *   Chromium's sandbox, Ubuntu 24.04's restrictions included: an AppArmor
 *   profile, and a setuid helper where users cannot use namespaces — see
 *   build/linux/after-install.sh) and an AppImage for other systems (one file,
 *   no install; on Ubuntu 24.04 and later its launcher turns the sandbox off).
 *   desktopName in package.json names the launcher, and Electron names the
 *   window the same, so the two are matched up.
 *
 * What the app is called, and what keeps it apart from any other build on the
 * same computer, comes from identity.json. It is written over package.json in
 * the packed app too (extraMetadata), so a fork changes the one file.
 */
const ID = require("./identity.json");

/**
 * The official app was Midnight City Controller Lite until 0.1.8. Its data folder
 * and its program on Windows keep that name, so an update finds people's keys,
 * and their pinned icons and start-at-sign-in still lead somewhere. A build by
 * anyone else must not share them.
 */
const OFFICIAL = { appId: "directory.midnightcity.controllerlite", diskName: "Midnight City Controller Lite" };
if ((ID.appId === OFFICIAL.appId) !== (ID.diskName === OFFICIAL.diskName)) {
  throw new Error("desktop/identity.json: change appId and diskName together, or your build would share the official app's data (README, \"Making it your own\").");
}

/** @type {import("electron-builder").Configuration} */
module.exports = {
  appId: ID.appId,
  productName: ID.product,
  extraMetadata: {
    name: `${ID.packageName}-desktop`,
    productName: ID.product,
    author: ID.product,
    homepage: ID.downloadPage,
    desktopName: `${ID.appId}.desktop`,
  },
  // build/ holds what only the installer uses (installer.nsh); assets/ is
  // what the running app reads (icons), so it is packed in.
  directories: { output: "dist", buildResources: "build" },
  files: ["main.cjs", "identity.json", "helpers.cjs", "seal.cjs", "server-entry.cjs", "loading.html", "assets/**", "package.json"],
  asarUnpack: ["server-entry.cjs"],
  afterPack: "./scripts/after-pack.cjs",
  electronLanguages: ["en-US"],
  npmRebuild: false,
  nodeGypRebuild: false,
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    onlyLoadAppFromAsar: true,
    enableCookieEncryption: true,
    grantFileProtocolExtraPrivileges: false,
  },
  win: {
    target: [{ target: "nsis", arch: ["x64"] }],
    icon: "assets/icon.png",
    executableName: ID.diskName,
  },
  nsis: {
    oneClick: true,
    perMachine: false,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: ID.product,
    runAfterFinish: true,
    deleteAppDataOnUninstall: false,
    include: "build/installer.nsh",
    artifactName: `${ID.filePrefix}-Setup-\${version}.\${ext}`,
  },
  linux: {
    target: [
      { target: "deb", arch: ["x64"] },
      { target: "AppImage", arch: ["x64"] },
    ],
    // The program's name on disk and on the command line, and the icons' and launcher's.
    executableName: ID.packageName,
    // 16 to 512 px, one file a size (scripts/make-icons.cjs).
    icon: "build/icons",
    category: "Game",
    synopsis: "Run your Midnight City agents from your own computer",
    description: "Controller Lite in a window of its own: your agents' switches, map and wallet, with a tray icon so they keep working when the window is closed.",
    // A package needs a maintainer address, and it is public: the project's, never a person's own.
    maintainer: ID.maintainer,
    vendor: ID.product,
    // The launcher is named for desktopName (package.json), as the window is: they are matched up.
    syncDesktopName: true,
    // No spaces, and every name carries the version: a published file is never replaced.
    artifactName: `${ID.filePrefix}-\${version}-\${arch}.\${ext}`,
  },
  deb: {
    packageName: ID.packageName,
    packageCategory: "games",
    // electron-builder's own list, which a list here replaces whole, and what
    // Electron 45 also links: ALSA (named libasound2t64 since Ubuntu 24.04) and GBM.
    depends: [
      "libgtk-3-0",
      "libnotify4",
      "libnss3",
      "libxss1",
      "libxtst6",
      "xdg-utils",
      "libatspi2.0-0",
      "libuuid1",
      "libsecret-1-0",
      "libasound2t64 | libasound2",
      "libgbm1",
    ],
    // libappindicator: Electron's tray does not use it.
    recommends: [],
    // electron-builder's script, with the sandbox test run as an ordinary user (see the file).
    afterInstall: "build/linux/after-install.sh",
    // And its counterpart, which also takes away the link left for 0.1.8 and earlier.
    afterRemove: "build/linux/after-remove.sh",
  },
  toolsets: {
    // The static AppImage runtime: no libfuse2 needed on the user's system.
    appimage: "1.0.3",
  },
};
