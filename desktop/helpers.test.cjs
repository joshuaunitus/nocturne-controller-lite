// @ts-check
"use strict";

// Tests for helpers.cjs, with Node's own runner: `npm test` in the project.
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  newer,
  platformKey,
  latestFor,
  titleBarOnScreen,
  execArg,
  autostartEntry,
  autostartOn,
  autostartProgram,
  autostartRetarget,
  autostartStarts,
} = require("./helpers.cjs");

test("newer compares x.y.z numerically", () => {
  assert.equal(newer("0.1.2", "0.1.1"), true);
  assert.equal(newer("0.1.10", "0.1.9"), true);
  assert.equal(newer("0.2.0", "0.1.99"), true);
  assert.equal(newer("1.0.0", "0.9.9"), true);
  assert.equal(newer("0.1.1", "0.1.1"), false);
  assert.equal(newer("0.1.0", "0.1.1"), false);
});

test("platformKey names systems as the manifest does", () => {
  assert.equal(platformKey("win32", "x64"), "windows-x64");
  assert.equal(platformKey("linux", "x64"), "linux-x64");
  assert.equal(platformKey("darwin", "arm64"), "macos-arm64");
});

const v1 = { version: "0.1.1", file: "Midnight-City-Controller-Lite-Setup-0.1.1.exe", size: 1, sha256: "a".repeat(64), releasedAt: "2026-11-27T20:45:29.209Z" };
const v2 = {
  ...v1,
  version: "0.1.3",
  manifest: 2,
  platforms: {
    "windows-x64": { version: "0.1.3", releasedAt: "x", files: [] },
    "linux-x64": { version: "0.1.2", releasedAt: "x", files: [] },
  },
};

test("latestFor: Windows reads the top level of an old manifest", () => {
  assert.equal(latestFor(v1, "windows-x64"), "0.1.1");
});

test("latestFor: another system never takes the Windows release as its own", () => {
  assert.equal(latestFor(v1, "linux-x64"), null);
});

test("latestFor: each system reads its own entry", () => {
  assert.equal(latestFor(v2, "windows-x64"), "0.1.3");
  assert.equal(latestFor(v2, "linux-x64"), "0.1.2");
  assert.equal(latestFor(v2, "linux-arm64"), null);
});

test("latestFor: Windows falls back to the top level when its entry is missing", () => {
  const { "windows-x64": _gone, ...rest } = v2.platforms;
  assert.equal(latestFor({ ...v2, platforms: rest }, "windows-x64"), "0.1.3");
});

test("latestFor ignores anything that is not a plain version", () => {
  assert.equal(latestFor({ ...v1, version: "0.1.2-beta.1" }, "windows-x64"), null);
  assert.equal(latestFor({ platforms: { "linux-x64": { version: 12 } } }, "linux-x64"), null);
  assert.equal(latestFor(null, "windows-x64"), null);
  assert.equal(latestFor("0.1.1", "windows-x64"), null);
  assert.equal(latestFor({ platforms: "nonsense", version: "0.1.4" }, "windows-x64"), "0.1.4");
});

test("titleBarOnScreen keeps windows that are still reachable", () => {
  const screenA = [{ x: 0, y: 0, width: 1920, height: 1040 }];
  assert.equal(titleBarOnScreen({ x: 100, y: 100, width: 1320, height: 880 }, screenA), true);
  // Snapped or maximised: a few pixels outside the work area.
  assert.equal(titleBarOnScreen({ x: -8, y: -7, width: 1936, height: 1056 }, screenA), true);
  // On a second display that has gone.
  assert.equal(titleBarOnScreen({ x: 2200, y: 100, width: 1320, height: 880 }, screenA), false);
  // Title bar above the top of the screen.
  assert.equal(titleBarOnScreen({ x: 100, y: -400, width: 1320, height: 880 }, screenA), false);
  // Only a sliver of the title bar showing.
  assert.equal(titleBarOnScreen({ x: 1900, y: 100, width: 1320, height: 880 }, screenA), false);
  // On a display to the left, at negative coordinates.
  assert.equal(titleBarOnScreen({ x: -1500, y: 50, width: 1320, height: 880 }, [...screenA, { x: -1920, y: 0, width: 1920, height: 1040 }]), true);
});

test("execArg leaves plain paths alone", () => {
  assert.equal(execArg("/usr/bin/midnight-city-controller-lite"), "/usr/bin/midnight-city-controller-lite");
});

test("execArg quotes paths with spaces", () => {
  assert.equal(execArg("/opt/Midnight City Controller Lite/midnight-city-controller-lite"), '"/opt/Midnight City Controller Lite/midnight-city-controller-lite"');
});

test("execArg escapes what the desktop-entry rules reserve", () => {
  // Inside quotes ", `, $ and \ take a backslash; then every backslash is doubled once more.
  assert.equal(execArg('/home/a b/x"y'), String.raw`"/home/a b/x\\"y"`);
  assert.equal(execArg("/home/a$b"), String.raw`"/home/a\\$b"`);
  assert.equal(execArg("/home/a`b"), '"/home/a\\\\`b"');
  assert.equal(execArg(String.raw`/home/a\b`), String.raw`"/home/a\\\\b"`);
  // % starts a field code, so it is doubled; on its own it needs no quotes.
  assert.equal(execArg("/home/100%/app"), "/home/100%%/app");
  assert.equal(execArg("/home/100% sure/app"), '"/home/100%% sure/app"');
});

test("autostartEntry writes a start-hidden entry that skips a removed program", () => {
  const text = autostartEntry({
    program: "/opt/Midnight City Controller Lite/midnight-city-controller-lite",
    name: "Midnight City Controller Lite",
    comment: "Keeps your agents' switches working from the moment you sign in",
    icon: "midnight-city-controller-lite",
  });
  const lines = text.split("\n");
  assert.equal(lines[0], "[Desktop Entry]");
  assert.ok(lines.includes("Type=Application"));
  assert.ok(lines.includes('Exec="/opt/Midnight City Controller Lite/midnight-city-controller-lite" --hidden'));
  assert.ok(lines.includes("TryExec=/opt/Midnight City Controller Lite/midnight-city-controller-lite"));
  assert.ok(text.endsWith("\n"));
  assert.equal(autostartOn(text), true);
  assert.equal(autostartProgram(text), "/opt/Midnight City Controller Lite/midnight-city-controller-lite");
});

test("autostartEntry carries an AppImage's extract-and-run ahead of --hidden", () => {
  const text = autostartEntry({ program: "/home/a/Lite.AppImage", args: ["--appimage-extract-and-run", "--hidden"], name: "n", comment: "c", icon: "i" });
  assert.ok(text.split("\n").includes("Exec=/home/a/Lite.AppImage --appimage-extract-and-run --hidden"));
  assert.equal(autostartProgram(text), "/home/a/Lite.AppImage");
});

test("autostartOn honours a desktop switching the entry off", () => {
  assert.equal(autostartOn("[Desktop Entry]\nHidden=true\n"), false);
  assert.equal(autostartOn("[Desktop Entry]\nX-GNOME-Autostart-enabled=false\n"), false);
  // MATE 1.24 and older keep their own switch.
  assert.equal(autostartOn("[Desktop Entry]\nExec=x --hidden\nHidden=false\nX-MATE-Autostart-enabled=false\n"), false);
  assert.equal(autostartOn("[Desktop Entry]\nExec=x --hidden\nX-MATE-Autostart-enabled=true\n"), true);
  assert.equal(autostartOn("[Desktop Entry]\r\nExec=x --hidden\r\n"), true);
  // Not a desktop entry at all: no session starts it.
  assert.equal(autostartOn("Exec=x --hidden\n"), false);
  // Another group's keys say nothing about the entry.
  assert.equal(autostartOn("[Desktop Entry]\nExec=x --hidden\n[Desktop Action off]\nHidden=true\n"), true);
});

test("autostartProgram reads back a path with a backslash", () => {
  const text = autostartEntry({ program: String.raw`/home/a\b/app`, name: "n", comment: "c", icon: "i" });
  assert.equal(autostartProgram(text), String.raw`/home/a\b/app`);
});

const moved = { program: "/home/a/Apps/Lite-0.1.3.AppImage", args: ["--hidden"] };

test("autostartStarts tells an entry for this program from one for another", () => {
  const text = autostartEntry({ program: "/home/a/Lite.AppImage", name: "n", comment: "c", icon: "i" });
  assert.equal(autostartStarts(text, { program: "/home/a/Lite.AppImage" }), true);
  assert.equal(autostartStarts(text, moved), false);
  assert.equal(autostartStarts(text, { program: "/home/a/Lite.AppImage", args: ["--appimage-extract-and-run", "--hidden"] }), false);
});

test("autostartRetarget changes only Exec and TryExec, keeping what the desktop or the user added", () => {
  const text = [
    "[Desktop Entry]",
    "Type=Application",
    "Name=My renamed Lite",
    'Exec="/opt/Old Place/midnight-city-controller-lite" --hidden',
    "TryExec=/opt/Old Place/midnight-city-controller-lite",
    "X-MATE-Autostart-Delay=20",
    "X-GNOME-Autostart-Delay=20",
    "",
    "[Desktop Action other]",
    "Exec=/usr/bin/something-else",
    "",
  ].join("\n");
  const next = autostartRetarget(text, moved);
  assert.ok(next);
  assert.equal(
    next,
    [
      "[Desktop Entry]",
      "Type=Application",
      "Name=My renamed Lite",
      "Exec=/home/a/Apps/Lite-0.1.3.AppImage --hidden",
      "TryExec=/home/a/Apps/Lite-0.1.3.AppImage",
      "X-MATE-Autostart-Delay=20",
      "X-GNOME-Autostart-Delay=20",
      "",
      "[Desktop Action other]",
      "Exec=/usr/bin/something-else",
      "",
    ].join("\n"),
  );
  assert.equal(autostartStarts(next, moved), true);
  assert.equal(autostartOn(next), true);
});

test("autostartRetarget adds Exec and TryExec when missing, and refuses what is not an entry", () => {
  const next = autostartRetarget("[Desktop Entry]\nName=n\n", moved);
  assert.equal(next, "[Desktop Entry]\nExec=/home/a/Apps/Lite-0.1.3.AppImage --hidden\nTryExec=/home/a/Apps/Lite-0.1.3.AppImage\nName=n\n");
  assert.equal(autostartRetarget("Name=n\n", moved), null);
});

test("autostartRetarget keeps a switched-off entry switched off", () => {
  const text = "[Desktop Entry]\nExec=/old --hidden\nTryExec=/old\nX-MATE-Autostart-enabled=false\n";
  const next = autostartRetarget(text, moved);
  assert.ok(next?.includes("X-MATE-Autostart-enabled=false"));
  assert.equal(next && autostartOn(next), false);
});
