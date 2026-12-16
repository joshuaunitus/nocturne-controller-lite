// The Linux tests of a release (release:check runs them): throwaway containers
// from the pinned test images (images.json), each given the release's packages
// and the test scripts with `docker cp` — no folder of this PC is mounted —
// cut off from the network once the installs are done, so nothing the app
// starts can reach the game, and removed afterwards.
//
// The scripts come from the release's own source archive, so a release is
// tested by the tests of its own commit. Each flow runs in its own container,
// all at once:
//
//   <distro> .deb     Ubuntu 24.04 and 22.04, Debian 12 and 13: install with apt,
//                     again over itself, first start with no display and no test
//                     tools, remove
//   <distro> AppImage Fedora 44 and Ubuntu 24.04: a desktop's libraries, first start
//   behaviour         Ubuntu 24.04: the full suite for both packages (suite.sh behaviour)
//   sandbox           Ubuntu 24.04, seccomp relaxed for this container alone: one start
//                     with Chromium's sandbox on
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { IMAGES, run } from "./common.mjs";

const TOOLS = [
  "xvfb", "xauth", "dbus", "python3", "python3-gi", "gir1.2-glib-2.0", "python3-websocket",
  "xdotool", "x11-utils", "procps", "curl", "libgtk-4-1", "desktop-file-utils", "libglib2.0-bin",
  // A window manager, so windows are closed, focused and minimized as on a desktop.
  "openbox", "wmctrl",
];

/**
 * How long a test phase may take before it counts as stuck. Installs download
 * packages (all the flows at once, on whatever link this PC has), so they get
 * long; the behaviour suite runs the app some twenty times; the rest is a
 * single start or a removal. Nothing else here is timed: an image pull or a
 * copy takes what it takes.
 */
const PHASE_LIMIT_MS = { "deb-install": 40 * 60_000, "libs-for-appimage": 40 * 60_000, behaviour: 30 * 60_000, other: 10 * 60_000 };
const TOOLS_LIMIT_MS = 40 * 60_000;

/**
 * docker, its output collected; never throws. Given `limitMs`, past it the
 * client is stopped and the result says `timedOut` (what it ran in the
 * container may go on: the flow then ends, and its container is removed).
 */
function docker(args, limitMs = 0) {
  return new Promise((done) => {
    const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let timedOut = false;
    const timer = limitMs
      ? setTimeout(() => {
          timedOut = true;
          err += `\nstopped: no end after ${Math.round(limitMs / 60_000)} minutes`;
          child.kill();
        }, limitMs)
      : null;
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      done({ code, out, err, timedOut });
    });
    child.on("error", (e) => {
      if (timer) clearTimeout(timer);
      done({ code: -1, out, err: String(e), timedOut });
    });
  });
}

/** RESULT lines from suite.sh, as gates. "info" lines pass, and say what they measured. */
function parse(text, prefix) {
  return text
    .split(/\r?\n/)
    .filter((l) => l.startsWith("RESULT\t"))
    .map((l) => {
      const [, name, status, detail = ""] = l.split("\t");
      return { gate: `${prefix}: ${name}`, ok: status !== "fail", detail: status === "info" ? `(measured) ${detail}` : detail };
    });
}

async function flow(label, image, { relaxSeccomp = false } = {}, body) {
  const name = `lite-test-${label.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${process.pid}`;
  const started = await docker([
    // --init reaps what the tests leave behind; Chromium needs more than Docker's 64 MB of /dev/shm.
    "run", "-d", "--init", "--name", name, "--shm-size=1g", "--hostname", "lite-test",
    ...(relaxSeccomp ? ["--security-opt", "seccomp=unconfined"] : []),
    image, "sleep", "infinity",
  ]);
  if (started.code !== 0) return [{ gate: `${label}: its container starts`, ok: false, detail: started.err.trim().slice(0, 300) }];
  /** @type {{ gate: string, ok: boolean, detail: string }[]} */
  const results = [];
  const ctx = {
    async cp(from, to) {
      const r = await docker(["cp", from, `${name}:${to}`]);
      if (r.code !== 0) throw new Error(`docker cp ${from}: ${r.err.trim()}`);
    },
    async sh(args, user, limitMs = 0) {
      const r = await docker(["exec", ...(user ? ["-u", user] : []), name, ...args], limitMs);
      if (r.timedOut) throw new Error(`${args.join(" ").slice(0, 80)}: ${r.err.trim().split("\n").pop()}`);
      return r;
    },
    async suite(phase, args = [], user) {
      const limit = PHASE_LIMIT_MS[phase] ?? PHASE_LIMIT_MS.other;
      const r = await docker(["exec", ...(user ? ["-u", user] : []), name, "bash", "/tmp/lite/t/suite.sh", phase, ...args], limit);
      results.push(...parse(r.out, label).filter((g) => !g.gate.endsWith(`phase ${phase} ran to the end`)));
      // Every phase ends with its own line: missing, or a failing exit, means it died part-way.
      const finished = r.out.includes(`RESULT\tphase ${phase} ran to the end\tok`);
      results.push({ gate: `${label}: ${phase} ran to the end`, ok: finished && r.code === 0, detail: finished && r.code === 0 ? "" : `exit ${r.code}: ${(r.err || r.out).trim().slice(-300)}` });
      // A phase stopped part-way may still be running in the container: nothing more runs beside it.
      if (r.timedOut) throw new Error(`${phase} was stopped after ${Math.round(limit / 60_000)} minutes; the flow's later phases did not run`);
    },
    async offline() {
      await docker(["network", "disconnect", "bridge", name]);
      // Proven, not assumed: no network left, and nothing reachable.
      const nets = await docker(["inspect", "-f", "{{len .NetworkSettings.Networks}}", name]);
      const probe = await docker(["exec", name, "bash", "-c", "timeout 5 bash -c 'exec 3<>/dev/tcp/1.1.1.1/443' 2>/dev/null && echo reachable || echo cut"]);
      const cut = nets.out.trim() === "0" && probe.out.trim() === "cut";
      results.push({ gate: `${label}: cut off from the network`, ok: cut, detail: cut ? "" : `networks ${nets.out.trim()}, probe ${probe.out.trim()}` });
      if (!cut) throw new Error("the container still has a network; no app was started");
    },
    note(gate, ok, detail = "") {
      results.push({ gate: `${label}: ${gate}`, ok, detail });
    },
  };
  try {
    await ctx.sh(["mkdir", "-p", "/tmp/lite"]);
    await body(ctx);
  } catch (err) {
    results.push({ gate: `${label}: ran to the end`, ok: false, detail: err instanceof Error ? err.message : String(err) });
  } finally {
    const removed = await docker(["rm", "-f", name], 2 * 60_000);
    if (removed.timedOut || removed.code !== 0) results.push({ gate: `${label}: its container is removed`, ok: false, detail: `${removed.err.trim().slice(-200)} (docker rm -f ${name} by hand)` });
  }
  return results;
}

/** @param {{ dir: string, version: string, names: { deb: string, appimage: string } }} release */
export async function linuxTests({ dir, names }) {
  // The test scripts, as committed in the release's source.
  const scripts = mkdtempSync(join(tmpdir(), "lite-linux-tests-"));
  run(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", join(dir, "source.tar"), "-C", scripts, "scripts/release/linux-test"]);
  const tests = join(scripts, "scripts", "release", "linux-test");
  const deb = join(dir, "linux", "packages", names.deb);
  const appimage = join(dir, "linux", "packages", names.appimage);
  const inDeb = `/tmp/lite/${names.deb}`;
  const inAppImage = `/tmp/lite/${names.appimage}`;

  const debFlow = (distro) =>
    flow(`${distro} .deb`, IMAGES[distro], {}, async (c) => {
      await c.cp(deb, inDeb);
      await c.cp(tests, "/tmp/lite/t");
      await c.suite("deb-install", [inDeb]);
      await c.suite("deb-reinstall", [inDeb]);
      await c.offline();
      await c.suite("first-start", ["deb"]);
      await c.suite("deb-remove");
    });

  const appImageFlow = (distro) =>
    flow(`${distro} AppImage`, IMAGES[distro], {}, async (c) => {
      await c.cp(appimage, inAppImage);
      await c.cp(tests, "/tmp/lite/t");
      await c.suite("libs-for-appimage");
      await c.offline();
      await c.suite("first-start", ["appimage", inAppImage]);
    });

  const behaviourFlow = flow("behaviour", IMAGES["ubuntu-24.04"], {}, async (c) => {
    await c.cp(deb, inDeb);
    await c.cp(appimage, inAppImage);
    await c.cp(tests, "/tmp/lite/t");
    await c.suite("deb-install", [inDeb]);
    const tools = await c.sh(["bash", "-c", `DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ${TOOLS.join(" ")} >/tmp/tools.log 2>&1; echo $?; tail -3 /tmp/tools.log`], undefined, TOOLS_LIMIT_MS);
    const [toolsCode, ...toolsLog] = tools.out.trim().split("\n");
    c.note("the test tools install", toolsCode === "0", toolsCode === "0" ? "" : `exit ${toolsCode}: ${toolsLog.join(" ")}`);
    await c.sh(["chmod", "-R", "a+rX", "/tmp/lite"]);
    await c.offline();
    await c.suite("behaviour", ["deb"], "tester");
    await c.suite("behaviour", ["appimage", inAppImage], "tester");
  });

  const sandboxFlow = flow("sandbox", IMAGES["ubuntu-24.04"], { relaxSeccomp: true }, async (c) => {
    await c.cp(deb, inDeb);
    await c.cp(tests, "/tmp/lite/t");
    await c.suite("deb-install", [inDeb]);
    const tools = await c.sh(["bash", "-c", "DEBIAN_FRONTEND=noninteractive apt-get install -y -qq xvfb dbus procps >/tmp/tools.log 2>&1; echo $?; tail -3 /tmp/tools.log"], undefined, TOOLS_LIMIT_MS);
    const [toolsCode, ...toolsLog] = tools.out.trim().split("\n");
    c.note("the test tools install", toolsCode === "0", toolsCode === "0" ? "" : `exit ${toolsCode}: ${toolsLog.join(" ")}`);
    await c.sh(["chmod", "-R", "a+rX", "/tmp/lite"]);
    await c.offline();
    await c.suite("sandbox", [], "tester");
  });

  try {
    const all = await Promise.all([
      ...["ubuntu-24.04", "ubuntu-22.04", "debian-12", "debian-13"].map(debFlow),
      ...["fedora-44", "ubuntu-24.04"].map(appImageFlow),
      behaviourFlow,
      sandboxFlow,
    ]);
    return all.flat();
  } finally {
    rmSync(scripts, { recursive: true, force: true });
  }
}
