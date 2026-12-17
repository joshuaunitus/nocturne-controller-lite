#!/bin/bash
# The .deb's post-install script (electron-builder.config.cjs, deb.afterInstall).
#
# electron-builder 26.18.0's own script (app-builder-lib/templates/linux/after-install.tpl)
# with two changes. The first is at "Up to 0.1.8" below. The second: whether Chromium can run its sandbox in a user namespace is
# tested as an unprivileged user — as the app will run — not as root. Run as
# root the test passes even where ordinary users may not make user namespaces,
# so chrome-sandbox was left without its setuid bit and the app stopped at
# start with "The SUID sandbox helper binary was found, but is not configured
# correctly" (electron-builder issue #10657). The test also maps a user, as
# Chromium's own check does: Ubuntu 24.04 lets an unconfined program create a
# user namespace but not set it up, which a bare `unshare --user` misses.
#
# electron-builder fills in the dollar-brace names below (executable,
# sanitizedProductName) and refuses any it does not know, so this script's own
# variables are written as plain $NAME.

if type update-alternatives >/dev/null 2>&1; then
    # Remove previous link if it doesn't use update-alternatives
    if [ -L '/usr/bin/${executable}' -a -e '/usr/bin/${executable}' -a "`readlink '/usr/bin/${executable}'`" != '/etc/alternatives/${executable}' ]; then
        rm -f '/usr/bin/${executable}'
    fi
    update-alternatives --install '/usr/bin/${executable}' '${executable}' '/opt/${sanitizedProductName}/${executable}' 100 || ln -sf '/opt/${sanitizedProductName}/${executable}' '/usr/bin/${executable}'
else
    ln -sf '/opt/${sanitizedProductName}/${executable}' '/usr/bin/${executable}'
fi

# Up to 0.1.8 the app lived in "/opt/Midnight City Controller Lite", and a user's start-at-sign-in entry names the
# program there until the app is next opened, which points it here. Until then that path goes on leading to it, or an
# update would leave nothing starting at the next sign-in, and nobody told. after-remove.sh takes the link away. Only
# for the official package, and only over one that old ($2, the version replaced).
FORMER_HOME='/opt/Midnight City Controller Lite'
if [ '${executable}' = 'midnight-city-controller-lite' ] && [ -n "$2" ] && dpkg --compare-versions "$2" le 0.1.8 && [ ! -e "$FORMER_HOME" ]; then
    ln -s '/opt/${sanitizedProductName}' "$FORMER_HOME" || true
fi

# Can an ordinary user make, and set up, a user namespace? Asked as "nobody".
userns_for_users() {
    [[ -L /proc/self/ns/user ]] || return 1
    if command -v setpriv >/dev/null 2>&1; then
        setpriv --reuid=65534 --regid=65534 --clear-groups unshare --user --map-root-user true >/dev/null 2>&1
    elif command -v runuser >/dev/null 2>&1; then
        runuser -u nobody -- unshare --user --map-root-user true >/dev/null 2>&1
    else
        # No way to ask: the setuid helper works either way.
        return 1
    fi
}

if userns_for_users; then
    chmod 0755 '/opt/${sanitizedProductName}/chrome-sandbox' || true
else
    # Use SUID chrome-sandbox only on systems where users can't run the namespace sandbox:
    chmod 4755 '/opt/${sanitizedProductName}/chrome-sandbox' || true
fi

if hash update-mime-database 2>/dev/null; then
    update-mime-database /usr/share/mime || true
fi

if hash update-desktop-database 2>/dev/null; then
    update-desktop-database /usr/share/applications || true
fi

# Install apparmor profile. (Ubuntu 24+)
# First check if the version of AppArmor running on the device supports our profile.
# This is in order to keep backwards compatibility with Ubuntu 22.04 which does not support abi/4.0.
# In that case, we just skip installing the profile since the app runs fine without it on 22.04.
#
# Those apparmor_parser flags are akin to performing a dry run of loading a profile.
# https://wiki.debian.org/AppArmor/HowToUse#Dumping_profiles
#
# Unfortunately, at the moment AppArmor doesn't have a good story for backwards compatibility.
# https://askubuntu.com/questions/1517272/writing-a-backwards-compatible-apparmor-profile
if apparmor_status --enabled > /dev/null 2>&1; then
  APPARMOR_PROFILE_SOURCE='/opt/${sanitizedProductName}/resources/apparmor-profile'
  APPARMOR_PROFILE_TARGET='/etc/apparmor.d/${executable}'
  if apparmor_parser --skip-kernel-load --debug "$APPARMOR_PROFILE_SOURCE" > /dev/null 2>&1; then
    cp -f "$APPARMOR_PROFILE_SOURCE" "$APPARMOR_PROFILE_TARGET"

    # Updating the current AppArmor profile is not possible and probably not meaningful in a chroot'ed environment.
    # Use cases are for example environments where images for clients are maintained.
    # There, AppArmor might correctly be installed, but live updating makes no sense.
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
      # Extra flags taken from dh_apparmor:
      # > By using '-W -T' we ensure that any abstraction updates are also pulled in.
      # https://wiki.debian.org/AppArmor/Contribute/FirstTimeProfileImport
      apparmor_parser --replace --write-cache --skip-read-cache "$APPARMOR_PROFILE_TARGET"
    fi
  else
    echo "Skipping the installation of the AppArmor profile as this version of AppArmor does not seem to support the bundled profile"
  fi
fi
