import { isAbsolute, join } from "node:path";

/**
 * Where this server keeps everything of its own: the keys, the password hash,
 * the switches, the craft queues, the saved leases and every log. One folder,
 * named here once, so it can be moved.
 *
 * `MCITY_DATA_DIR`, when set, is that folder. The desktop app sets it to a
 * folder in the user's profile, because the standalone server it runs changes
 * into its own install folder at start, and the next update replaces that
 * folder whole. It must be an absolute path: a relative one would be read
 * against whichever folder the server happened to start in. Unset, it is
 * `.data` beside the app, as it always was — `npm run dev`, `npm start` and
 * the Docker image (which mounts its volume there) are unchanged.
 *
 * No "server-only" here: the sign-in gate (proxy.ts) reads auth.ts, which
 * reads this.
 */
function resolveDataDir(): string {
  const named = process.env.MCITY_DATA_DIR?.trim();
  if (!named) return join(process.cwd(), ".data");
  if (!isAbsolute(named)) {
    throw new Error(`MCITY_DATA_DIR must be an absolute path, not "${named}".`);
  }
  return named;
}

export const DATA_DIR = resolveDataDir();

/** A file or folder inside the data folder. */
export function dataPath(...parts: string[]): string {
  return join(DATA_DIR, ...parts);
}
