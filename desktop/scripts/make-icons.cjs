// @ts-check
"use strict";

/**
 * Draws the app's icons: the NC disc from the top bar — amber, with dark
 * condensed letters.
 *
 * - desktop/assets: 1024 px for the app and the Windows installer
 *   (electron-builder makes the .ico from it), and 16 and 32 px for the tray.
 * - desktop/build/icons: the sizes Linux desktops look up (the hicolor
 *   theme's 16 to 512 px; Ubuntu 22.04 and 24.04 have no folder for 1024),
 *   which the .deb installs and the AppImage carries.
 *
 * Run with Electron, which draws the SVG offscreen: `npm run icons` here, on
 * Windows, whose Bahnschrift the letters are set in. The PNGs are kept in the
 * repository; run it again only to change them.
 */

const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

app.commandLine.appendSwitch("force-device-scale-factor", "1");
app.disableHardwareAcceleration();
// Each icon's window is closed before the next opens; without this, the
// first close would end the app (Electron's default with no windows left).
app.on("window-all-closed", () => {});

const out = path.join(__dirname, "..", "assets");
const linuxIcons = path.join(__dirname, "..", "build", "icons");
/** The hicolor sizes electron-builder installs for Linux, from a folder of NxN.png files. */
const LINUX_SIZES = [16, 24, 32, 48, 64, 128, 256, 512];

/** The disc at one size. Small sizes get heavier letters, so they still read. */
const svg = (/** @type {number} */ size) => {
  const small = size <= 32;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
  <circle cx="50" cy="50" r="${small ? 50 : 47}" fill="#f2b134"/>
  <text x="50" y="${small ? 53 : 52}" text-anchor="middle" dominant-baseline="middle"
    font-family="Bahnschrift, 'Arial Narrow', Arial, sans-serif" font-weight="700" font-stretch="condensed"
    font-size="${small ? 58 : 48}" letter-spacing="${small ? -2 : 0}" fill="#0f1216">NC</text>
</svg>`;
};

/**
 * One icon. A window is never smaller than 256 px (Chromium will not load a
 * page into a 32 px one), so small icons are drawn at 256 — with their own,
 * heavier lettering — and scaled down.
 * @param {number} size @param {string} file a path, or a name in desktop/assets
 */
async function draw(size, file) {
  const canvas = Math.max(size, 256);
  const w = new BrowserWindow({
    width: canvas,
    height: canvas,
    useContentSize: true,
    show: false,
    frame: false,
    transparent: true,
    webPreferences: { offscreen: true },
  });
  const page = `<!doctype html><html><body style="margin:0;background:transparent;overflow:hidden">${svg(size).replace(
    `width="${size}" height="${size}"`,
    `width="${canvas}" height="${canvas}"`,
  )}</body></html>`;
  await w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
  await new Promise((r) => setTimeout(r, 400));
  const image = await w.webContents.capturePage({ x: 0, y: 0, width: canvas, height: canvas });
  const png = image.resize({ width: size, height: size, quality: "best" }).toPNG();
  const target = path.isAbsolute(file) ? file : path.join(out, file);
  fs.writeFileSync(target, png);
  console.log(`${path.relative(path.join(__dirname, ".."), target)}: ${size}×${size}, ${png.length} bytes`);
  w.destroy();
}

void app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  fs.mkdirSync(linuxIcons, { recursive: true });
  // `-- --linux`: only the Linux set, leaving the shipped Windows and tray icons as they are.
  if (!process.argv.includes("--linux")) {
    await draw(1024, "icon.png");
    await draw(32, "tray-32.png");
    await draw(16, "tray-16.png");
  }
  for (const size of LINUX_SIZES) await draw(size, path.join(linuxIcons, `${size}x${size}.png`));
  app.quit();
});
