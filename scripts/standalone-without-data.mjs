// Runs after `next build` (npm's postbuild). The standalone server is never to carry this machine's .data.
//
// Turbopack traces every process.cwd()/.data path the server reads, and the standalone output copies what is
// traced. next.config.ts keeps .data out of every route's trace, but the instrumentation hook's trace (it starts
// the engine, which reads everything) takes no excludes under Turbopack, so the whole folder was still copied in:
// the API keys and password hash with it. A standalone server is meant to start from an empty or
// mounted .data (the Docker image mounts a volume there), never from a copy of this one.
import { existsSync, rmSync } from "node:fs";

const copy = ".next/standalone/.data";
if (existsSync(copy)) {
  rmSync(copy, { recursive: true, force: true });
  console.log(`Removed ${copy}: the standalone server starts from its own .data, not a copy of this one.`);
}
