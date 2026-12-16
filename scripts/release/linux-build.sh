#!/bin/bash
# Builds Controller Lite's server stage and its Linux packages, inside the
# pinned builder image (scripts/release/images.json), for scripts/release/build.mjs.
#
# The source arrives as /tmp/source.tar, a `git archive` of one commit (or of
# a test snapshot) — no folder of the host is mounted, so nothing outside the
# archive (a .env, a .data folder, old installers) can reach a build. What is
# wanted afterwards is left in /work/out:
#
#   stage/            desktop/.stage as built here: the server, and stage-info.json
#   packages/         the .deb and the .AppImage
#   linux-facts.json  what the release checks read about them (see facts.mjs)
#
# Caches live in /root/.cache, a named volume, so a second build downloads
# almost nothing.
#
# LITE_STAGE_ONLY=1 (release:build --only windows) builds and stages the
# server and stops there: no Linux packages.
set -euo pipefail

# What is made here is owned by root and installed as it is: nothing in it
# writable by anyone else (git archive's files are 0644 already; tar as root
# would otherwise keep whatever modes an archive carries).
umask 022

export NEXT_TELEMETRY_DISABLED=1
export npm_config_cache=/root/.cache/npm
export npm_config_update_notifier=false
export ELECTRON_BUILDER_CACHE=/root/.cache/electron-builder

step() { printf '\n== %s\n' "$*"; }

mkdir -p /build/src /work/out/packages
tar --no-same-permissions -xf /tmp/source.tar -C /build/src
cd /build/src

step "Node $(node -v), npm $(npm -v), on $(. /etc/os-release && echo "$PRETTY_NAME")"
node -e 'const [a, b] = process.versions.node.split(".").map(Number); if (a < 22 || (a === 22 && b < 13)) { console.error("Controller Lite needs Node 22.13 or later; this image has " + process.version); process.exit(1); }'

step "Install (root)"
npm ci --no-audit --no-fund

step "Route types, then typecheck, lint and tests"
npx next typegen
npm run typecheck
npm run lint
npm test

step "Build and stage the server"
npm run build
node scripts/desktop-prepare.mjs
# What the build wrote (Turbopack's chunks among it) keeps the modes it was
# given, some group-writable; installed as root they must be root's alone.
chmod -R u=rwX,go=rX desktop/.stage

if [ "${LITE_STAGE_ONLY:-}" = 1 ]; then
  step "Collect (the stage only)"
  cp -a desktop/.stage /work/out/stage
  echo "done"
  exit 0
fi

# Only now the desktop app's own dependencies: the build's trace takes the
# whole project, and would have copied desktop/node_modules into the server.
step "Install (desktop)"
npm ci --prefix desktop --no-audit --no-fund

step "Package for Linux"
cd desktop
npx electron-builder --linux deb AppImage --x64 --publish never --config electron-builder.config.cjs
cd ..

step "Collect"
cp -a desktop/.stage /work/out/stage
version="$(node -p 'require("./desktop/package.json").version')"
prefix="$(node -p 'require("./desktop/identity.json").filePrefix')"
for f in "desktop/dist/$prefix-$version-amd64.deb" "desktop/dist/$prefix-$version-x86_64.AppImage"; do
  if [ ! -f "$f" ]; then
    echo "Expected $f, and it is not there. desktop/dist holds:" >&2
    ls -la desktop/dist >&2
    exit 1
  fi
  cp -a "$f" /work/out/packages/
done

step "Facts for the release checks"
node scripts/release/linux-facts.mjs "$version" desktop/dist /work/out/linux-facts.json
echo "done"
