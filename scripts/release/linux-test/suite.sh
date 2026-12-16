#!/bin/bash
# Controller Lite's Linux tests, run inside throwaway containers by
# scripts/release/linux-tests.mjs. Each check prints one line:
#
#   RESULT<TAB>name<TAB>ok|fail|info<TAB>detail
#
# Phases (the host runs them in this order, cutting the container's network
# after the installs, so nothing a test starts can reach the game):
#   deb-install <deb>          as root: install it with apt, look at what it put where
#   deb-reinstall <deb>        as root: install it again over itself
#   libs-for-appimage          as root: the libraries a desktop has, for an AppImage on a bare image
#   first-start <deb|appimage> [file]
#                              as root, running the app as "tester": the very first start, before
#                              any test tool is installed, so none can hide a missing library
#   behaviour <deb|appimage> [file]
#                              as tester: the app under Xvfb with a window manager, a private
#                              D-Bus session and a stand-in tray host and notification server
#                              (desktop_stub.py)
#   sandbox                    as tester: one start with Chromium's sandbox on
#   deb-remove                 as root: apt remove, and what it leaves
#
# Sourced instead of run, it only defines its helpers (for trying one by hand).
set -u

T="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# As desktop/identity.json has them.
PRODUCT="Nocturne Controller Lite"
DISK_NAME="Midnight City Controller Lite"
EXE=midnight-city-controller-lite
OPT="/opt/$PRODUCT"
APP_ID=directory.midnightcity.controllerlite
ACK_VERSION="2099-01-01T00:00:00Z"

result() { printf 'RESULT\t%s\t%s\t%s\n' "$1" "$2" "$(printf '%s' "${3:-}" | tr '\n\t' '  ' | cut -c1-400)"; }
pass() { result "$1" ok "${2:-}"; }
fail() { result "$1" fail "${2:-}"; }
info() { result "$1" info "${2:-}"; }
# check NAME DETAIL COMMAND...: ok if the command succeeds.
check() { local name=$1 detail=$2; shift 2; if "$@"; then pass "$name" "$detail"; else fail "$name" "$detail"; fi; }
# wait_for SECONDS COMMAND...: until the command succeeds. Give it a function or
# a command to run each time — never "$(…)", which would be worked out once.
wait_for() { local secs=$1 i; shift; for ((i = 0; i < secs * 10; i++)); do "$@" && return 0; sleep 0.1; done; return 1; }

# ---------- HTTP with nothing but bash (the first start has no curl) ----------
http_status_body() { # port path -> "status\nbody"
  local port=$1 path=$2 response
  exec 3<>"/dev/tcp/127.0.0.1/$port" 2>/dev/null || return 1
  printf 'GET %s HTTP/1.0\r\nHost: 127.0.0.1:%s\r\nConnection: close\r\n\r\n' "$path" "$port" >&3
  response=$(timeout 15 cat <&3)
  exec 3<&- 3>&-
  printf '%s\n' "$(printf '%s' "$response" | head -1 | cut -d' ' -f2)"
  printf '%s' "$response" | sed '1,/^\r*$/d'
}
health() { http_status_body "$1" /api/health 2>/dev/null | grep -q '"ok":true'; }
wait_health() { local port=$1 secs=${2:-90} i; for ((i = 0; i < secs * 2; i++)); do health "$port" && return 0; sleep 0.5; done; return 1; }
status_of() { http_status_body "$1" "$2" 2>/dev/null | head -1; }
wait_gone() { local pid=$1 secs=${2:-15} i; for ((i = 0; i < secs * 10; i++)); do kill -0 "$pid" 2>/dev/null || return 0; sleep 0.1; done; return 1; }
mode_of() { stat -c %a "$1" 2>/dev/null || echo missing; }

# ============================== root phases ==============================

deb_install() {
  local deb=$1
  export DEBIAN_FRONTEND=noninteractive
  if ! apt-get update -qq >/tmp/apt-update.log 2>&1; then fail "apt update" "$(tail -3 /tmp/apt-update.log)"; return; fi
  if apt-get install -y -qq "$deb" >/tmp/apt-install.log 2>&1; then
    pass "apt installs the .deb, dependencies and all"
  else
    fail "apt installs the .deb, dependencies and all" "$(tail -6 /tmp/apt-install.log)"
    return
  fi
  check "the program is in /opt" "" test -x "$OPT/$EXE"
  check "/usr/bin/$EXE leads to it" "$(readlink -f /usr/bin/$EXE)" test "$(readlink -f /usr/bin/$EXE)" = "$OPT/$EXE"
  check "the launcher is installed" "" test -f "/usr/share/applications/$APP_ID.desktop"
  check "the icons are installed" "" test -f "/usr/share/icons/hicolor/256x256/apps/$EXE.png" -a -f "/usr/share/icons/hicolor/48x48/apps/$EXE.png"
  local missing
  missing=$(ldd "$OPT/$EXE" 2>&1 | grep 'not found' | tr -s ' \t' ' ' | tr '\n' ';')
  check "every library the program links is installed" "$missing" test -z "$missing"
  info "chrome-sandbox after install" "$(stat -c '%a %U' "$OPT/chrome-sandbox")"
  if [ -e "/etc/apparmor.d/$EXE" ]; then info "AppArmor profile" "installed"; else info "AppArmor profile" "not installed (no AppArmor here)"; fi
  id tester >/dev/null 2>&1 || useradd -m -s /bin/bash tester
}

deb_reinstall() {
  local deb=$1
  export DEBIAN_FRONTEND=noninteractive
  if apt-get install -y -qq --reinstall "$deb" >/tmp/apt-reinstall.log 2>&1; then pass "installs again over itself"; else fail "installs again over itself" "$(tail -4 /tmp/apt-reinstall.log)"; fi
  check "still in place after that" "" test -x "$OPT/$EXE" -a -f "/usr/share/applications/$APP_ID.desktop"
  check "/usr/bin link survives it" "" test "$(readlink -f /usr/bin/$EXE)" = "$OPT/$EXE"
}

libs_for_appimage() {
  # What a desktop has anyway, which an AppImage takes from the system.
  local rc
  if command -v apt-get >/dev/null; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq >/dev/null 2>&1
    apt-get install -y -qq libgtk-3-0t64 libnotify4 libnss3 libxss1 libxtst6 libatspi2.0-0t64 libuuid1 libsecret-1-0 libasound2t64 libgbm1 >/tmp/libs.log 2>&1 ||
      apt-get install -y -qq libgtk-3-0 libnotify4 libnss3 libxss1 libxtst6 libatspi2.0-0 libuuid1 libsecret-1-0 libasound2 libgbm1 >>/tmp/libs.log 2>&1
    rc=$?
  else
    dnf install -y -q gtk3 nss alsa-lib mesa-libgbm libXScrnSaver libXtst libnotify libsecret at-spi2-atk util-linux shadow-utils >/tmp/libs.log 2>&1
    rc=$?
  fi
  check "a desktop's libraries for the AppImage" "$(tail -2 /tmp/libs.log)" test "$rc" -eq 0
  id tester >/dev/null 2>&1 || useradd -m -s /bin/bash tester
}

deb_remove() {
  export DEBIAN_FRONTEND=noninteractive
  # A user's data folder, as the app leaves it, for the package's removal to leave alone.
  local data="/home/tester/.local/share/$DISK_NAME/data"
  runuser -u tester -- bash -c "umask 077 && mkdir -p '$data' && echo keep >'$data/keep-me'"
  if apt-get remove -y -qq "$EXE" >/tmp/apt-remove.log 2>&1; then pass "apt remove $EXE"; else fail "apt remove $EXE" "$(tail -4 /tmp/apt-remove.log)"; fi
  check "the program is gone" "" test ! -e "$OPT/$EXE"
  check "the /usr/bin link is gone" "" test ! -e "/usr/bin/$EXE"
  check "the launcher is gone" "" test ! -e "/usr/share/applications/$APP_ID.desktop"
  check "the AppArmor profile is gone" "" test ! -e "/etc/apparmor.d/$EXE"
  check "the user's data is kept" "$(ls -la "$data" 2>&1 | tail -2)" test -f "$data/keep-me"
}

# Runs the app as tester from root (the first start, before tools exist).
as_tester() { runuser -u tester -- env HOME=/home/tester XDG_RUNTIME_DIR=/tmp/xdg-tester PATH=/usr/local/bin:/usr/bin:/bin "$@"; }

first_start() {
  local kind=$1 file=${2:-}
  mkdir -p /tmp/xdg-tester && chown tester: /tmp/xdg-tester && chmod 700 /tmp/xdg-tester
  local -a app
  if [ "$kind" = deb ]; then
    app=(/usr/bin/$EXE)
  else
    install -o tester -m 0755 "$file" "/home/tester/$(basename "$file")"
    app=(env APPIMAGE_EXTRACT_AND_RUN=1 "/home/tester/$(basename "$file")")
  fi
  # No display at all: Chromium's headless platform. What fails to load fails here.
  as_tester "${app[@]}" --ozone-platform=headless --no-sandbox --disable-gpu >/tmp/first-start.log 2>&1 &
  local pid=$!
  if wait_health 3002 120; then
    pass "first start ($kind): serves on 3002"
  else
    fail "first start ($kind): serves on 3002" "$(grep -vE 'dbus|Gtk-WARNING|ERROR:bus' /tmp/first-start.log | tail -6)"
    kill "$pid" 2>/dev/null
    return
  fi
  check "first start ($kind): /agents answers" "$(status_of 3002 /agents)" test "$(status_of 3002 /agents)" = 200
  check "first start ($kind): the loading page loads" "$(grep -m1 'Failed to load URL' /tmp/first-start.log)" bash -c "! grep -q 'Failed to load URL' /tmp/first-start.log"
  as_tester "${app[@]}" --quit --ozone-platform=headless --no-sandbox --disable-gpu >>/tmp/first-start.log 2>&1
  if wait_gone "$pid" 25; then pass "first start ($kind): --quit stops it"; else fail "first start ($kind): --quit stops it"; kill -9 "$pid" 2>/dev/null; fi
  local base="/home/tester/.local/share/$DISK_NAME"
  local log="$base/data/logs/desktop.log"
  check "first start ($kind): the server stopped when asked" "$(grep -E 'exited|did not stop' "$log" | tail -2)" grep -q 'server exited (code 0)' "$log"
  check "first start ($kind): nothing written into the install folder" "$(grep -E 'EROFS|EACCES|prerender' "$log" | head -2)" bash -c "! grep -qE 'EROFS|EACCES|Failed to update prerender cache' '$log'"
  for p in "$base" "$base/app" "$base/data" "$base/data/logs"; do
    check "first start ($kind): $(basename "$p") folder is 0700" "$(mode_of "$p")" test "$(mode_of "$p")" = 700
  done
  check "first start ($kind): the log is 0600" "$(mode_of "$log")" test "$(mode_of "$log")" = 600
  check "first start ($kind): desktop.json is 0600" "$(mode_of "$base/app/desktop.json")" test "$(mode_of "$base/app/desktop.json")" = 600
  # Ready for the next phase from a clean slate.
  rm -rf "$base" /home/tester/.config/autostart
}

# ============================== tester phases ==============================

HOME_ROOT=/tmp/lite-homes
APP=()
set_app() {
  if [ "$1" = deb ]; then
    APP=(/usr/bin/$EXE)
  else
    mkdir -p "$HOME_ROOT"
    cp "$2" "$HOME_ROOT/app.AppImage"
    chmod +x "$HOME_ROOT/app.AppImage"
    APP=(env APPIMAGE_EXTRACT_AND_RUN=1 "$HOME_ROOT/app.AppImage")
  fi
}

XVFB=""; WM=""; BUSPID=""; STUB=""; APPPID=""; SIDE=""

new_home() {
  mkdir -p "$HOME_ROOT"
  HOME=$(mktemp -d "$HOME_ROOT/h.XXXX")
  chmod 755 "$HOME"
  export HOME
  export XDG_RUNTIME_DIR="$HOME/.run"
  mkdir -m 700 "$XDG_RUNTIME_DIR"
  unset XDG_CONFIG_HOME XDG_DATA_HOME XDG_CURRENT_DESKTOP
}
base_dir() { echo "$HOME/.local/share/$DISK_NAME"; }
data_dir() { echo "$(base_dir)/data"; }
start_x() {
  Xvfb :99 -screen 0 1440x900x24 -nolisten tcp >/dev/null 2>&1 &
  XVFB=$!
  export DISPLAY=:99
  local i; for ((i = 0; i < 50; i++)); do [ -e /tmp/.X11-unix/X99 ] && break; sleep 0.1; done
  openbox >/dev/null 2>&1 &
  WM=$!
  sleep 0.5
}
start_bus() {
  # A session bus without service activation (session-bus.conf says why).
  dbus-daemon --config-file="$T/session-bus.conf" --fork --address="unix:path=$XDG_RUNTIME_DIR/bus" --print-pid=3 3>"$HOME/bus.pid" >/dev/null
  export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
  BUSPID=$(cat "$HOME/bus.pid")
}
start_stub() { python3 "$T/desktop_stub.py" --log "$HOME/stub.log" "$@" >"$HOME/stub.out" 2>&1 & STUB=$!; wait_for 5 test -s "$HOME/stub.log"; }
start_app() { "${APP[@]}" --no-sandbox --disable-gpu --remote-debugging-port=9222 "$@" >"$HOME/app.out" 2>&1 & APPPID=$!; }
# The app's own main process: for the .deb the program started, for the
# AppImage the one its launcher started (APPPID is the AppImage runtime then).
main_pid() {
  local p
  for p in $(pgrep -u "$(id -u)" -f -- "$EXE" 2>/dev/null); do
    tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null | grep -q -- '--type=' && continue
    echo "$p"
    return
  done
}
stop_all() {
  local m; m=$(main_pid)
  [ -n "$APPPID" ] && kill "$APPPID" 2>/dev/null
  [ -n "$m" ] && kill "$m" 2>/dev/null
  [ -n "$m" ] && wait_gone "$m" 10
  pkill -9 -u "$(id -u)" -f "$EXE" 2>/dev/null
  # The AppImage's runtime, by its own path only (this script's arguments may name an AppImage too).
  pkill -9 -u "$(id -u)" -f "^$HOME_ROOT/app\.AppImage" 2>/dev/null
  local p
  for p in "$SIDE" "$STUB" "$BUSPID" "$WM" "$XVFB"; do [ -n "$p" ] && kill "$p" 2>/dev/null; done
  wait 2>/dev/null
  XVFB=""; WM=""; BUSPID=""; STUB=""; APPPID=""; SIDE=""
  rm -f /tmp/.X11-unix/X99 /tmp/.X99-lock
  sleep 0.5
}
seed_history() {
  # As the app makes its folders: for this user alone.
  (umask 077 && mkdir -p "$(data_dir)/history" &&
    printf '{"game":{"latest":{"version":"%s","updateUrl":null,"bundleUrl":null},"seenAtMs":1}}' "$ACK_VERSION" >"$(data_dir)/history/skill-version.json")
}
acknowledge() { curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -d "{\"acknowledge\":\"$ACK_VERSION\"}" "http://127.0.0.1:${1:-3002}/api/roster"; }
saved() { grep -q "\"acknowledged\":\"$ACK_VERSION\"" "$(data_dir)/history/skill-version.json" 2>/dev/null; }
stub_has() { grep -q "$1" "$HOME/stub.log" 2>/dev/null; }
wait_stub() { local pattern=$1 secs=${2:-10} i; for ((i = 0; i < secs * 10; i++)); do stub_has "$pattern" && return 0; sleep 0.1; done; return 1; }
tray_service() { grep '"event": "tray-register"' "$HOME/stub.log" | tail -1 | python3 -c 'import json, sys; print(json.loads(sys.stdin.read())["sender"])' 2>/dev/null; }
# The app's windows: the main one (not a dialog), any dialog, and whether any is on screen.
main_window() { local w; for w in $(xdotool search --class "$APP_ID" 2>/dev/null); do xprop -id "$w" _NET_WM_WINDOW_TYPE 2>/dev/null | grep -q NORMAL && { echo "$w"; return; }; done; }
dialog_window() { local w; for w in $(xdotool search --name "^$PRODUCT\$" 2>/dev/null); do xprop -id "$w" _NET_WM_WINDOW_TYPE 2>/dev/null | grep -q DIALOG && { echo "$w"; return; }; done; }
has_main_window() { [ -n "$(main_window)" ]; }
has_dialog() { [ -n "$(dialog_window)" ]; }
no_dialog() { ! has_dialog; }
window_on_screen() { [ -n "$(xdotool search --onlyvisible --class "$APP_ID" 2>/dev/null)" ]; }
no_window_on_screen() { ! window_on_screen; }
main_minimized() { local w; w=$(main_window); [ -n "$w" ] && xprop -id "$w" WM_STATE 2>/dev/null | grep -q Iconic; }
# Closed the way a person closes it: through the window manager.
close_window() { local w; w=$(main_window); [ -n "$w" ] && wmctrl -i -c "$w"; }
pages_show_agents() { python3 "$T/cdp.py" pages 9222 2>/dev/null | grep -q '127.0.0.1:3002/agents'; }
tray_menu() { python3 "$T/tray.py" show "$(tray_service)" 2>/dev/null; }
tray_menu_ready() { tray_menu | grep -q '"menu"'; }
server_procs() { pgrep -u "$(id -u)" -f -- 'utility-sub-type=node' 2>/dev/null; }
no_server_procs() { [ -z "$(server_procs)" ]; }
autostart_file() { echo "$HOME/.config/autostart/$APP_ID.desktop"; }
has_autostart() { [ -f "$(autostart_file)" ]; }
no_autostart() { [ ! -f "$(autostart_file)" ]; }
main_gone() { [ -z "$(main_pid)" ]; }

behaviour() {
  local kind=$1 file=${2:-}
  set_app "$kind" "$file"
  local tag="($kind)" m

  # 1. A desktop with a tray: the window, the tray, start at sign-in, the
  # first-close note, quitting from the tray with history saved, file modes.
  new_home; seed_history; start_x; start_bus; start_stub --notifications; start_app
  if wait_health 3002 120; then pass "starts under X with a tray host $tag"; else fail "starts under X with a tray host $tag" "$(tail -5 "$HOME/app.out")"; stop_all; return; fi
  check "the window shows /agents $tag" "$(python3 "$T/cdp.py" pages 9222 2>&1 | cut -c1-200)" wait_for 30 pages_show_agents
  check "the loading page loads $tag" "$(grep -m1 'Failed to load URL' "$HOME/app.out")" bash -c "! grep -q 'Failed to load URL' '$HOME/app.out'"
  wait_for 15 has_main_window
  check "its window's class matches the launcher $tag" "$(xprop -id "$(main_window)" WM_CLASS 2>&1)" bash -c "xprop -id '$(main_window)' WM_CLASS 2>/dev/null | grep -q '\"$APP_ID\"'"
  if wait_stub '"tray-register"' 15; then pass "the tray icon registers $tag"; else fail "the tray icon registers $tag" "$(tail -3 "$HOME/stub.log")"; fi
  wait_for 30 tray_menu_ready
  local menu; menu=$(tray_menu)
  check "the tray menu has its status, Open, Start when I sign in, Quit $tag" "$(printf '%s' "$menu" | cut -c1-300)" python3 -c '
import json, sys
m = json.loads(sys.argv[1])["menu"]
labels = [c.get("label") for c in m.get("children", [])]
need = ["Open Controller Lite", "Start when I sign in", "Quit Controller Lite"]
sys.exit(0 if all(n in labels for n in need) and labels[0].startswith("Controller Lite is") else 1)' "$menu"
  python3 "$T/tray.py" click "$(tray_service)" "Start when I sign in" >/dev/null 2>&1
  wait_for 10 has_autostart
  check "Start when I sign in writes the autostart entry $tag" "$(grep -E '^(Exec|TryExec)=' "$(autostart_file)" 2>&1 | tr '\n' ' ')" has_autostart
  if [ "$kind" = deb ]; then
    check "the entry starts the installed program, hidden $tag" "" grep -qx 'Exec="/opt/Nocturne Controller Lite/midnight-city-controller-lite" --hidden' "$(autostart_file)"
  else
    # Run unpacked here (no FUSE in a container), so started unpacked at sign-in too.
    check "the entry starts the AppImage file itself, hidden $tag" "$(grep '^Exec=' "$(autostart_file)")" grep -qx "Exec=$HOME_ROOT/app.AppImage --appimage-extract-and-run --hidden" "$(autostart_file)"
  fi
  check "the entry is a valid desktop file $tag" "$(desktop-file-validate "$(autostart_file)" 2>&1 | head -2)" desktop-file-validate "$(autostart_file)"
  menu=$(tray_menu)
  check "the menu shows it on $tag" "" python3 -c '
import json, sys
m = json.loads(sys.argv[1])["menu"]
item = [c for c in m.get("children", []) if c.get("label") == "Start when I sign in"][0]
sys.exit(0 if item.get("state") == 1 else 1)' "$menu"
  python3 "$T/tray.py" click "$(tray_service)" "Start when I sign in" >/dev/null 2>&1
  check "unticking removes it $tag" "" wait_for 10 no_autostart
  check "the lock is a socket in the data folder $tag" "$(ls -la "$(data_dir)" 2>&1 | grep -E 'sock|lock' | tr -s ' ')" test -S "$(data_dir)/server.sock"
  close_window
  # The X window goes only once the main thread is free; the app hides it before the first-close note.
  check "the window leaves the screen at once $tag" "" wait_for 3 no_window_on_screen
  if wait_stub 'Still running in the tray' 15; then pass "closing the window notes the tray $tag"; else fail "closing the window notes the tray $tag" "$(tail -2 "$HOME/stub.log")"; fi
  check "and the app keeps running $tag" "" health 3002
  python3 "$T/tray.py" activate "$(tray_service)" >/dev/null 2>&1
  check "the tray icon brings the window back $tag" "" wait_for 20 window_on_screen
  check "a key change is accepted $tag" "" test "$(acknowledge)" = 200
  m=$(main_pid)
  python3 "$T/tray.py" click "$(tray_service)" "Quit Controller Lite" >/dev/null 2>&1
  if wait_gone "$m" 15; then pass "Quit in the tray quits $tag"; else fail "Quit in the tray quits $tag"; fi
  check "pending history was saved on the way out $tag" "" saved
  check "no server is left running $tag" "$(server_procs)" wait_for 5 no_server_procs
  check "the server stopped when asked $tag" "$(grep -E 'exited|did not stop' "$(data_dir)/logs/desktop.log" | tail -1)" grep -q 'server exited (code 0)' "$(data_dir)/logs/desktop.log"
  local p
  for p in "$(base_dir)" "$(base_dir)/app" "$(data_dir)" "$(data_dir)/logs" "$(data_dir)/history"; do
    check "$(basename "$p") folder is 0700 $tag" "$(mode_of "$p")" test "$(mode_of "$p")" = 700
  done
  for p in "$(data_dir)/logs/desktop.log" "$(data_dir)/history/skill-version.json" "$(base_dir)/app/desktop.json"; do
    check "$(basename "$p") is 0600 $tag" "$(mode_of "$p")" test "$(mode_of "$p")" = 600
  done
  check "the lock's socket is gone once it has quit $tag" "" test ! -e "$(data_dir)/server.sock"
  check "nothing written into the install folder $tag" "" bash -c "! grep -qE 'EROFS|EACCES|Failed to update prerender cache' '$(data_dir)/logs/desktop.log'"
  stop_all

  # 2. GNOME with no tray host (as Fedora ships it): no icon; closing asks;
  # starting it again brings it back; --quit quits.
  new_home; export XDG_CURRENT_DESKTOP=GNOME; start_x; start_bus; start_stub --no-watcher --notifications; start_app
  if wait_health 3002 120; then pass "starts with no tray host $tag"; else fail "starts with no tray host $tag" "$(tail -5 "$HOME/app.out")"; stop_all; return; fi
  check "makes no tray icon there $tag" "" bash -c "! grep -q tray-register '$HOME/stub.log'"
  wait_for 15 has_main_window
  close_window
  if wait_for 15 has_dialog; then pass "closing the window asks first $tag"; else fail "closing the window asks first $tag"; fi
  if has_dialog; then
    xdotool windowactivate --sync "$(dialog_window)" 2>/dev/null
    xdotool key --clearmodifiers Return
  fi
  check "Keep running closes the window $tag" "" wait_for 15 no_window_on_screen
  check "and keeps the app $tag" "" health 3002
  if wait_stub 'Still running in the background' 10; then pass "and says how to come back $tag"; else fail "and says how to come back $tag" "$(tail -2 "$HOME/stub.log")"; fi
  if [ -n "$(main_pid)" ]; then
    # A second copy hands over to the first and ends; bounded, in case it is the only one after all.
    timeout 30 "${APP[@]}" --no-sandbox --disable-gpu >/dev/null 2>&1
    check "starting it again brings the window back $tag" "" wait_for 30 window_on_screen
  else
    fail "starting it again brings the window back $tag" "the first copy is gone: $(tail -3 "$HOME/app.out")"
  fi
  m=$(main_pid)
  "${APP[@]}" --quit --no-sandbox --disable-gpu >/dev/null 2>&1
  if wait_gone "$m" 15; then pass "--quit quits $tag"; else fail "--quit quits $tag"; fi
  stop_all

  # 3. "Don't ask again" remembered as Quit: closing quits. Remembered as Keep
  # running: closing hides the window at once, and the app goes on.
  new_home; export XDG_CURRENT_DESKTOP=GNOME; (umask 077 && mkdir -p "$(base_dir)/app" && printf '{"closeAction":"quit","trayNoteShown":true}' >"$(base_dir)/app/desktop.json")
  start_x; start_bus; start_stub --no-watcher; start_app
  if wait_health 3002 120; then
    wait_for 15 has_main_window; m=$(main_pid); close_window
    if wait_gone "$m" 15; then pass "a remembered Quit closes the app with the window $tag"; else fail "a remembered Quit closes the app with the window $tag"; fi
  else fail "starts with a remembered Quit $tag" "$(tail -4 "$HOME/app.out")"; fi
  stop_all
  new_home; export XDG_CURRENT_DESKTOP=GNOME; (umask 077 && mkdir -p "$(base_dir)/app" && printf '{"closeAction":"background","trayNoteShown":true}' >"$(base_dir)/app/desktop.json")
  start_x; start_bus; start_stub --no-watcher; start_app
  if wait_health 3002 120; then
    wait_for 30 window_on_screen; close_window
    check "a remembered Keep running hides the window at once $tag" "" wait_for 3 no_window_on_screen
    check "without asking $tag" "" no_dialog
    check "and the app goes on $tag" "" health 3002
  else fail "starts with a remembered Keep running $tag" "$(tail -4 "$HOME/app.out")"; fi
  stop_all

  # 4. A sign-in start before the tray is up: minimized window, then the tray when it comes.
  new_home; export XDG_CURRENT_DESKTOP=GNOME; start_x; start_bus; start_stub --watcher-after 6 --notifications; start_app --hidden
  if wait_health 3002 120; then
    check "a sign-in start with no tray opens its window minimized $tag" "$(xprop -id "$(main_window)" WM_STATE 2>&1 | tr '\n' ' ')" wait_for 15 main_minimized
    if wait_stub '"tray-register"' 30; then pass "a tray that comes up later is picked up $tag"; else fail "a tray that comes up later is picked up $tag"; fi
  else fail "starts hidden $tag" "$(tail -4 "$HOME/app.out")"; fi
  stop_all

  # 4b. An X11 desktop whose panel shows the older kind of tray icon (XFCE,
  # LXDE…) with no StatusNotifier host: that icon is made, but as nothing can
  # tell whether it shows, the app acts as with no tray. A sign-in start opens
  # the window minimized, and closing it asks.
  new_home; export XDG_CURRENT_DESKTOP=XFCE; start_x; start_bus; start_stub --no-watcher --notifications; start_app --hidden
  if wait_health 3002 120; then
    check "on XFCE with no host it makes the older kind of tray icon $tag" "" grep -q 'older kind of tray icon' "$(data_dir)/logs/desktop.log"
    check "and a sign-in start still opens its window minimized $tag" "" wait_for 15 main_minimized
    close_window
    if wait_for 15 has_dialog; then pass "and closing the window still asks $tag"; else fail "and closing the window still asks $tag"; fi
    if has_dialog; then
      xdotool windowactivate --sync "$(dialog_window)" 2>/dev/null
      xdotool key --clearmodifiers Return
    fi
    check "Keep running there closes the window $tag" "" wait_for 15 no_window_on_screen
    check "and keeps the app $tag" "" health 3002
    if wait_stub 'tray icon if your panel shows one' 10; then pass "and says how to come back, tray or not $tag"; else fail "and says how to come back, tray or not $tag" "$(tail -2 "$HOME/stub.log")"; fi
  else fail "starts on XFCE with no tray host $tag" "$(tail -4 "$HOME/app.out")"; fi
  stop_all

  # 4c. The same, with the panel's host coming up later: the real icon replaces the older kind.
  new_home; export XDG_CURRENT_DESKTOP=XFCE; start_x; start_bus; start_stub --watcher-after 8 --notifications; start_app
  if wait_health 3002 120; then
    check "starts with the older kind of icon before the host is up $tag" "" grep -q 'older kind of tray icon' "$(data_dir)/logs/desktop.log"
    if wait_stub '"tray-register"' 40; then pass "and swaps it for the real one once the host is up $tag"; else fail "and swaps it for the real one once the host is up $tag" "$(grep -i tray "$(data_dir)/logs/desktop.log" | tail -2)"; fi
    wait_for 30 window_on_screen; close_window
    check "then closing the window does not ask $tag" "" wait_for 15 no_window_on_screen
  else fail "starts on XFCE before its tray host $tag" "$(tail -4 "$HOME/app.out")"; fi
  stop_all

  # 4d. A bare window manager, no desktop named: no icon at all.
  new_home; start_x; start_bus; start_stub --no-watcher; start_app
  if wait_health 3002 120; then
    check "a bare window manager gets no tray icon $tag" "$(grep -iE 'tray' "$(data_dir)/logs/desktop.log" | tail -1)" bash -c "grep -q 'shows no tray icons' '$(data_dir)/logs/desktop.log' && ! grep -q 'older kind' '$(data_dir)/logs/desktop.log'"
  else fail "starts under a bare window manager $tag" "$(tail -4 "$HOME/app.out")"; fi
  stop_all; unset XDG_CURRENT_DESKTOP

  # 5. Port 3002 taken by something else: the next one.
  new_home; start_x; start_bus; start_stub
  python3 -m http.server 3002 --bind 127.0.0.1 >/dev/null 2>&1 &
  SIDE=$!
  sleep 1; start_app
  if wait_health 3003 120; then pass "with 3002 taken it serves on 3003 $tag"; else fail "with 3002 taken it serves on 3003 $tag" "$(tail -4 "$HOME/app.out")"; fi
  check "and keeps 3003 for next time $tag" "$(cat "$(base_dir)/app/desktop.json" 2>&1)" grep -q '"port": 3003' "$(base_dir)/app/desktop.json"
  stop_all

  # 6. SIGTERM to the app: saved.
  new_home; seed_history; start_x; start_bus; start_stub; start_app
  if wait_health 3002 120 && [ "$(acknowledge)" = 200 ]; then
    m=$(main_pid); kill -TERM "$m"
    if wait_gone "$m" 15; then pass "SIGTERM stops it $tag"; else fail "SIGTERM stops it $tag"; fi
    check "SIGTERM: pending history saved $tag" "" saved
  else fail "SIGTERM test could not start $tag"; fi
  stop_all

  # 7. A session stop: SIGTERM to every process of the app at once — the
  # server included — as systemd stops a session's whole cgroup at logout.
  new_home; seed_history; start_x; start_bus; start_stub; start_app
  if wait_health 3002 120 && [ "$(acknowledge)" = 200 ]; then
    m=$(main_pid)
    pkill -TERM -u "$(id -u)" -f -- "$EXE"
    # The AppImage's runtime too — but each process once: for the .deb APPPID is
    # the app itself, and a second SIGTERM tells Electron to stop at once.
    [ -n "$APPPID" ] && [ "$APPPID" != "$m" ] && kill -TERM "$APPPID" 2>/dev/null
    if wait_gone "$m" 15; then pass "SIGTERM to all its processes stops it $tag"; else fail "SIGTERM to all its processes stops it $tag"; fi
    check "SIGTERM to all its processes: pending history saved $tag" "" saved
  else fail "session-stop test could not start $tag"; fi
  stop_all

  # 8, 9. The display, then the session bus, going away: measured, not required.
  local what
  for what in display bus; do
    new_home; seed_history; start_x; start_bus; start_stub; start_app
    if wait_health 3002 120 && [ "$(acknowledge)" = 200 ]; then
      m=$(main_pid)
      if [ $what = display ]; then kill "$WM" "$XVFB"; WM=""; XVFB=""; else kill "$BUSPID"; BUSPID=""; fi
      if wait_gone "$m" 20; then info "losing the $what ends it $tag" "yes"; else info "losing the $what ends it $tag" "no"; fi
      if saved; then info "losing the $what: history saved $tag" "yes"; else info "losing the $what: history saved $tag" "no (the last 15 s of history lost; keys and settings are written at once)"; fi
    fi
    stop_all
  done

  # 10. kill -9 of the app: the server goes with it.
  new_home; start_x; start_bus; start_stub; start_app
  if wait_health 3002 120; then
    kill -9 "$(main_pid)"
    check "after kill -9 the server goes too $tag" "$(server_procs)" wait_for 10 no_server_procs
  else fail "after kill -9 the server goes too $tag" "it did not start: $(tail -4 "$HOME/app.out")"; fi
  stop_all

  # 11. A data folder as 0.1.1 left it: its lock cleared, its modes tightened.
  new_home; mkdir -p -m 755 "$(base_dir)" "$(data_dir)/history"; chmod 755 "$(data_dir)"
  echo 4194000 >"$(data_dir)/server.lock"
  printf '{"game":{"latest":{"version":"%s","updateUrl":null,"bundleUrl":null},"seenAtMs":1}}' "$ACK_VERSION" >"$(data_dir)/history/skill-version.json"
  chmod 644 "$(data_dir)/history/skill-version.json"
  start_x; start_bus; start_stub; start_app
  if wait_health 3002 120; then
    pass "starts over a 0.1.1 data folder $tag"
    check "its old lock file is cleared $tag" "" test ! -e "$(data_dir)/server.lock"
    check "its folder is made 0700 $tag" "$(mode_of "$(data_dir)")" test "$(mode_of "$(data_dir)")" = 700
    acknowledge >/dev/null
    m=$(main_pid)
    "${APP[@]}" --quit --no-sandbox --disable-gpu >/dev/null 2>&1; wait_gone "$m" 15
    check "its history file is rewritten 0600 $tag" "$(mode_of "$(data_dir)/history/skill-version.json")" test "$(mode_of "$(data_dir)/history/skill-version.json")" = 600
  else fail "starts over a 0.1.1 data folder $tag" "$(tail -4 "$HOME/app.out")"; fi
  stop_all

  # 12. GNOME as Fedora ships it: GTK 4, no tray host.
  new_home; export XDG_CURRENT_DESKTOP=GNOME; start_x; start_bus; start_stub --no-watcher; start_app
  if wait_health 3002 120; then
    pass "runs on a GNOME with no tray (GTK 4) $tag"
    check "with its window up $tag" "" wait_for 15 window_on_screen
  else fail "runs on a GNOME with no tray (GTK 4) $tag" "$(tail -5 "$HOME/app.out")"; fi
  stop_all; unset XDG_CURRENT_DESKTOP

  # 13. The AppImage, run with the sandbox off by its launcher, says so once.
  if [ "$kind" = appimage ]; then
    new_home; start_x; start_bus; start_stub --notifications; start_app
    if wait_health 3002 120; then
      if wait_stub "without Chromium's sandbox" 15; then pass "says once that it runs without the sandbox $tag"; else fail "says once that it runs without the sandbox $tag" "$(tail -2 "$HOME/stub.log")"; fi
      m=$(main_pid)
      "${APP[@]}" --quit --no-sandbox >/dev/null 2>&1; wait_gone "$m" 15
      local before; before=$(grep -c "without Chromium's sandbox" "$HOME/stub.log")
      start_app
      if wait_health 3002 120; then
        sleep 3
        check "and not again $tag" "" test "$(grep -c "without Chromium's sandbox" "$HOME/stub.log")" = "$before"
      else fail "and not again $tag" "it did not start again: $(tail -4 "$HOME/app.out")"; fi
    else fail "says once that it runs without the sandbox $tag" "it did not start: $(tail -4 "$HOME/app.out")"; fi
    stop_all
  fi
}

sandbox() {
  set_app deb
  new_home; start_x; start_bus
  "${APP[@]}" --disable-gpu >"$HOME/app.out" 2>&1 &
  APPPID=$!
  if wait_health 3002 120; then pass "starts with Chromium's sandbox on"; else fail "starts with Chromium's sandbox on" "$(tail -5 "$HOME/app.out")"; stop_all; return; fi
  local renderer=""
  local i; for ((i = 0; i < 100; i++)); do renderer=$(pgrep -u "$(id -u)" -f -- '--type=renderer' | head -1); [ -n "$renderer" ] && break; sleep 0.1; done
  local mine theirs
  mine=$(readlink "/proc/$APPPID/ns/user"); theirs=$(readlink "/proc/$renderer/ns/user" 2>/dev/null)
  check "its pages run in a user namespace of their own" "app $mine, page $theirs" test -n "$theirs" -a "$mine" != "$theirs"
  info "chrome-sandbox here" "$(stat -c '%a %U' "$OPT/chrome-sandbox")"
  stop_all
}

# Sourced (to try a helper by hand), it only defines them.
[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0

phase=${1:-}
shift || true
case "$phase" in
  deb-install) deb_install "$@" ;;
  deb-reinstall) deb_reinstall "$@" ;;
  libs-for-appimage) libs_for_appimage ;;
  first-start) first_start "$@" ;;
  behaviour) behaviour "$@" ;;
  sandbox) sandbox ;;
  deb-remove) deb_remove ;;
  *) echo "unknown phase: $phase" >&2; exit 2 ;;
esac
# The host requires this line: a phase that died part-way never prints it.
printf 'RESULT\tphase %s ran to the end\tok\t\n' "$phase"
