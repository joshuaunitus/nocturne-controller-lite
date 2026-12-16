import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // A self-contained server.js with only the files it needs, for the Docker
  // image. `npm run build && npm start` is unaffected.
  output: "standalone",
  // The operator's state — keys, sessions, switches, logs — is read from .data
  // while the server runs and is never part of a build. The trace followed
  // every process.cwd()/.data path, and a local build copied the whole folder,
  // keys included, into .next/standalone.
  outputFileTracingExcludes: {
    "/*": [".data/**/*"],
  },
  experimental: {
    // Next caches fetched data, and by default also writes that cache into
    // the server's own folder (.next/cache/fetch-cache). The desktop app's
    // server folder is its install folder — read-only on Linux, a mounted
    // AppImage or root's /opt for the .deb, and not somewhere the Windows app
    // should write either. Held in memory it serves a long-running server just
    // as well; pages built ahead are still read from disk.
    isrFlushToDisk: false,
  },
};

export default nextConfig;
