import "server-only";

import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { chmod, mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { shared } from "./shared";

/**
 * A file under `.data` written whole or not at all: to a temporary beside it,
 * then renamed over it, so a crash mid-write cannot leave half a file behind.
 * Readable by this user only from the moment it exists (0600, in folders made
 * 0700) — the save at exit too, which used to leave history files readable by
 * everyone on Linux. A no-op on Windows, which has no mode bits to set.
 *
 * One write to a file at a time, in the order asked. Each keeper used to
 * write its own, with a temporary named for the process alone, so two at once
 * — a craft added on the page while another agent's craft loop noted its
 * progress — wrote the same temporary; the first rename took it and the
 * second found nothing there ("ENOENT … rename craft-queue.json.44384.tmp"),
 * and the craft just added was left marked running with nothing sending its
 * orders. Every temporary has a name of its own as well, so a write from code
 * loaded before this one — an engine loop, until the server restarts — cannot
 * take another's.
 *
 * Windows refuses a rename now and then while something else has the file
 * open for a moment — the search indexer, a virus scan — so a refusal is tried
 * again a few times before it counts.
 */
const writes = shared("write-atomic", () => ({ seq: 0, last: new Map<string, Promise<void>>() }));

const BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);
const TRIES = 6;

async function renameOver(from: string, to: string): Promise<void> {
  for (let n = 1; ; n++) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      if (n >= TRIES || !BUSY.has((err as NodeJS.ErrnoException).code ?? "")) throw err;
      await new Promise((r) => setTimeout(r, 40 * 2 ** n));
    }
  }
}

/** Owner-only, as far as the file system has modes at all. */
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

async function writeNow(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: DIR_MODE });
  const tmp = `${file}.${process.pid}.${++writes.seq}.tmp`;
  try {
    await writeFile(tmp, text, { encoding: "utf8", mode: FILE_MODE });
    // The mode above applies only when the file is new, which a temporary
    // always is; this covers a file system that ignored it.
    await chmod(tmp, FILE_MODE).catch(() => undefined);
    await renameOver(tmp, file);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }
}

/**
 * Waits — no longer than `ms` — for the writes already under way: a key just
 * added, a switch just turned. A stop on purpose (the desktop app's Quit, a
 * signal; see instrumentation.ts and desktop/server-entry.cjs) asks for this
 * before process.exit, which would otherwise cut a write off between its
 * temporary and its rename: the old file stays whole, but the change is lost.
 */
export async function settleWrites(ms: number): Promise<void> {
  const pending = [...writes.last.values()];
  if (!pending.length) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.all(pending), new Promise<void>((done) => (timer = setTimeout(done, ms)))]);
  clearTimeout(timer);
}

// The desktop app's server wrapper hears "quit" from outside Next's modules,
// so this is left where it can reach it once any write has loaded this module.
(globalThis as Record<string, unknown>).__mcityLiteSettleWrites = settleWrites;

export function writeAtomic(file: string, text: string): Promise<void> {
  const run = (writes.last.get(file) ?? Promise.resolve()).then(() => writeNow(file, text));
  // The next write waits for this one however it ends; a failure is its caller's.
  const settled = run.catch(() => undefined);
  writes.last.set(file, settled);
  void settled.then(() => {
    if (writes.last.get(file) === settled) writes.last.delete(file);
  });
  return run;
}

/**
 * The same, at once, for the moment the server stops: an exit handler cannot
 * wait for a promise. Not queued behind the writes above — at exit nothing
 * else runs — and tried once, with no time left to try again.
 */
export function writeAtomicSync(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: DIR_MODE });
  const tmp = `${file}.${process.pid}.${++writes.seq}.tmp`;
  try {
    writeFileSync(tmp, text, { encoding: "utf8", mode: FILE_MODE });
    renameSync(tmp, file);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // Never made, or already gone.
    }
    throw err;
  }
}
