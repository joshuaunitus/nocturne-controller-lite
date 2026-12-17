# Releasing (maintainer only)

How the official installers are made and published. None of this is needed to
build, run or change Controller Lite: see the main README for that.

These scripts expect things that are not in this repository:

- the download site's project, beside this one at `../directory` (or wherever
  `LITE_DOWNLOADS_SITE` says), with its wrangler signed in to the account that
  holds the download bucket;
- a folder for finished releases, `../controller-lite-releases` (or
  `LITE_RELEASE_ROOT`);
- Docker Desktop, and Windows for the Windows installer.

No key or password for any of them is kept here, and none may be added. Without
them the scripts stop and say what is missing.

Every version — the Windows installer, the Linux .deb and AppImage — is built
from one commit, checked, and published together, by the scripts in
`scripts/release/` (Node's own modules only). Builds go to
`../controller-lite-releases/<version>/`, beside the project, never inside it.
Docker Desktop must be running.

```bash
npm run release:bump -- 0.1.2 --notes "What changed"   # version in all six places, CHANGELOG.md, checks, a "Release 0.1.2" commit
npm run release:build                                  # Linux in the container, then Windows here, from a git archive of HEAD
npm run release:check                                  # every gate below; writes CHECKS.json and latest.json
npm run release:publish -- --confirm 0.1.2             # uploads, then the manifest; tags v0.1.2
npm run release:rollback -- 0.1.1 --confirm            # puts an earlier manifest back up
```

- **One server for every system.** Next builds the server once, in the pinned
  builder image (`scripts/release/images.json`), from a `git archive` of the
  commit — so no `.env`, `.data`, uncommitted change or old installer can get
  in — and both installers carry that same server, checked by a hash of its
  content after every move.
- **The packaging tools** (`desktop/package.json`) never ship: the app carries
  none of electron-builder's packages. Its `overrides` swap old copies that
  electron-builder 26 still asks for (`tar`, `minimatch`, `semver`) for ones
  with their security fixes. Drop them when a stable electron-builder 27 is
  out. After changing any of it, run `npm run release:build -- --test` and the
  checks on what it makes.
- **`release:check`** stops a release on any failed gate:
  - names and sizes: each file under 250 MiB, and at most 25% larger than the
    same kind of file now live;
  - contents: the version inside every package, the same server in all of
    them, no programs, links, env files, data files or secrets;
  - packages: the .deb's fields, owners, modes, launcher, icons and install
    scripts, the AppImage's launcher, the fuses of every binary;
  - the server, started as the app starts it, on this PC's Node and on
    Electron's own;
  - the packed Windows app on a scratch profile (skipped while a copy answers
    on 3002);
  - Linux, in throwaway containers with no network while the app runs:
    installs, first starts, removal and a reinstall on Ubuntu 24.04 and 22.04,
    Debian 12 and 13 and Fedora 44, then the whole behaviour of the app under
    Xvfb on Ubuntu 24.04 — the tray (a stand-in tray host), no tray, start at
    sign-in, quitting and signals with history saved, file modes, ports, the
    sandbox;
  - the manifest, merged into the live one and checked by the download
    site's own rules (`../directory/src/lib/downloads-manifest.ts`).
- **Publishing** needs the owner's yes each time (`--confirm`). It refuses a
  build without a passing check, a site that cannot serve a file's kind yet,
  and a name already published (browsers keep an installer for a year). It
  first keeps the manifest it will replace, both as the site serves it and as
  the bucket holds it. Each file is uploaded with the download site's own
  wrangler and read back through the site — size, ETag equal to its MD5, a
  ranged request — and the manifest goes up last, so the page never points at
  a file that is not there.
- **A publish cut short** (a network error, a closed terminal) carries on when
  run again: what was read back whole is kept, an upload never read back is
  read back, anything else goes up again. If the live manifest changed in
  between (a rollback, a site update), it says what changed, and
  `--remerge` merges the release into the manifest live now, checked by the
  same rules again — never over a release at or above this one, and never
  dropping a system the first merge had. Before the manifest goes up, it must
  keep every system the bucket's own copy lists.
- **The live manifest must answer.** A release is published, so a 404 from the
  site means it cannot read or check its manifest, never "nothing there":
  bump, build, check and publish stop on one rather than drop the other
  system's release.
- **A release's own gates.** `release:check` and `release:publish` run from
  the checkout, so they refuse to run while `scripts/release/` differs from
  the release commit; the notes come from that commit too.
- **The manifest** (`controller-lite/latest.json`) keeps its top level as the
  Windows release, which installed 0.1.x apps read, and lists every system
  under `platforms`; each app reads its own entry.
- **Rolling back** to a version puts back the manifest that was live while it
  was the newest release — the one it published, or else the bucket's copy a
  later release kept (a Linux-only release counts: its version shows under
  `platforms`) — after checking its files are still served, and keeps the one
  it replaces. Apps that already updated stay updated: a fix ships as a newer
  version.
- A `--test` build (`npm run release:build -- --test`) builds the working tree
  as it is, into `../controller-lite-releases/test/`, for trying changes to the
  pipeline; it is never published.
