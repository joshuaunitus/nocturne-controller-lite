// @ts-check
"use strict";

/**
 * Draws the app's icons from the logo's mark (src/components/mark.json): a
 * moon and an N on an off-white tile.
 *
 * - desktop/assets: icon.ico for the Windows app, its window and its
 *   installer, with a drawing for each size from 16 to 256 px; icon.png, at
 *   1024 px, for the window on Linux and for notifications; and 16 and 32 px
 *   for the tray.
 * - desktop/build/icons: the sizes Linux desktops look up (the hicolor
 *   theme's 16 to 512 px; Ubuntu 22.04 and 24.04 have no folder for 1024),
 *   which the .deb installs and the AppImage carries.
 *
 * Run with Electron, which draws the SVG offscreen: `npm run icons` here. The
 * files are kept in the repository; run it again only to change them.
 * `-- --out=<folder>` draws them there instead, to look at first.
 */

const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const MARK = require("../../src/components/mark.json");

app.commandLine.appendSwitch("force-device-scale-factor", "1");
app.disableHardwareAcceleration();
// Each icon's window is closed before the next opens; without this, the
// first close would end the app (Electron's default with no windows left).
app.on("window-all-closed", () => {});

const elsewhere = process.argv.find((a) => a.startsWith("--out="))?.slice("--out=".length);
const root = elsewhere ? path.resolve(elsewhere) : path.join(__dirname, "..");
const out = path.join(root, "assets");
const linuxIcons = path.join(root, "build", "icons");
/** The hicolor sizes electron-builder installs for Linux, from a folder of NxN.png files. */
const LINUX_SIZES = [16, 24, 32, 48, 64, 128, 256, 512];
/** What Windows asks an .ico for, from a title bar to a large desktop icon. */
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

const TILE = "#eceef1";
const MOON = "#d48a00";
const ROUTE = "#13171c";

/** The icon at one size. The smaller it is, the more of the tile the mark fills; under 44 px it has a heavier N, and no stations. */
const svg = (/** @type {number} */ size) => {
  const mark = size < 44 ? MARK.small : MARK.full;
  const fit = size < 20 ? 0.94 : size < 44 ? 0.86 : size < 90 ? 0.78 : 0.74;
  const edge = (100 - 100 * fit) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
  <rect width="100" height="100" rx="22.5" fill="${TILE}"/>
  <g transform="translate(${edge} ${edge}) scale(${fit})"><path fill="${MOON}" d="${mark.moon}"/><path fill="${ROUTE}" d="${mark.route}"/></g>
</svg>`;
};

/**
 * One icon, as a PNG. A window is never smaller than 256 px (Chromium will not
 * load a page into a 32 px one), so small icons are drawn at 256 — with their
 * own, heavier mark — and scaled down.
 * @param {number} size
 */
async function draw(size) {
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
  w.destroy();
  return image.resize({ width: size, height: size, quality: "best" }).toPNG();
}

/** An .ico holding these PNGs: a 6-byte head, 16 bytes on each picture, then the pictures. */
function ico(/** @type {{ size: number, png: Buffer }[]} */ pictures) {
  const head = Buffer.alloc(6 + 16 * pictures.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pictures.length, 4);
  let at = head.length;
  pictures.forEach(({ size, png }, i) => {
    const o = 6 + 16 * i;
    head[o] = head[o + 1] = size % 256; // 256 is written as 0
    head.writeUInt16LE(1, o + 4);
    head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(png.length, o + 8);
    head.writeUInt32LE(at, o + 12);
    at += png.length;
  });
  return Buffer.concat([head, ...pictures.map((p) => p.png)]);
}

function save(/** @type {string} */ file, /** @type {Buffer} */ data) {
  fs.writeFileSync(file, data);
  console.log(`${path.relative(root, file)}: ${data.length} bytes`);
}

void app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  fs.mkdirSync(linuxIcons, { recursive: true });
  /** @type {Map<number, Buffer>} */
  const drawn = new Map();
  for (const size of [...LINUX_SIZES, 1024]) drawn.set(size, await draw(size));
  const png = (/** @type {number} */ size) => /** @type {Buffer} */ (drawn.get(size));
  save(path.join(out, "icon.png"), png(1024));
  save(path.join(out, "icon.ico"), ico(ICO_SIZES.map((size) => ({ size, png: png(size) }))));
  save(path.join(out, "tray-32.png"), png(32));
  save(path.join(out, "tray-16.png"), png(16));
  for (const size of LINUX_SIZES) save(path.join(linuxIcons, `${size}x${size}.png`), png(size));
  app.quit();
});
