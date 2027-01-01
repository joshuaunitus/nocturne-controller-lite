// Builds the package: dist/ emptied, src/lib/keeper compiled by Lite's own TypeScript (tsconfig.json here), then
// each relative import given its ".js". The source imports "./core" with no extension, as Lite's bundler resolves
// it; Node's ES modules need "./core.js". TypeScript's rewriteRelativeImportExtensions would want "./core.ts" in the
// source, and it leaves that ".ts" in the declarations.
//
//   npm run keeper:build     (from the top of the repository)
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(PKG, "dist");

/** TypeScript's command, from the nearest node_modules up from here, as npm finds it. */
function tscPath() {
  for (let dir = PKG; ; dir = dirname(dir)) {
    const tsc = join(dir, "node_modules", "typescript", "bin", "tsc");
    if (existsSync(tsc)) return tsc;
    if (dirname(dir) === dir) throw new Error("TypeScript isn't installed: run npm install at the top of the repository.");
  }
}

rmSync(DIST, { recursive: true, force: true });
const built = spawnSync(process.execPath, [tscPath(), "-p", PKG], { stdio: "inherit" });
if (built.status !== 0) process.exit(built.status ?? 1);

// "./core" becomes "./core.js", in the modules and in their declarations.
const RELATIVE = /(\bfrom\s*["'])(\.\.?\/[^"']+)(["'])/g;
for (const file of readdirSync(DIST)) {
  const path = join(DIST, file);
  const text = readFileSync(path, "utf8");
  const next = text.replace(RELATIVE, (whole, before, spec, after) => (/\.js$/.test(spec) ? whole : `${before}${spec}.js${after}`));
  if (next !== text) writeFileSync(path, next);
}
