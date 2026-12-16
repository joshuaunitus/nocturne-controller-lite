#!/usr/bin/env python3
"""Stands in for a Linux desktop's tray host and notification server, on the session bus.

The Linux tests run the app under Xvfb with a private D-Bus session and no desktop.
This answers as one would:

- org.kde.StatusNotifierWatcher: the name a tray host owns, reporting a host registered,
  as Ubuntu's AppIndicator extension or KDE's panel does. The app's tray icon registers here.
- org.freedesktop.Notifications: accepts and records notifications, with the "actions"
  capability (so the app's notifications are clickable, as on GNOME or KDE).

Every registration and notification is written to --log as a line of JSON.

    desktop_stub.py --log FILE [--watcher-after SECONDS] [--no-watcher] [--notifications]
"""
import argparse
import json
import sys
import time

from gi.repository import Gio, GLib

WATCHER_XML = """
<node>
  <interface name="org.kde.StatusNotifierWatcher">
    <method name="RegisterStatusNotifierItem"><arg type="s" direction="in" name="service"/></method>
    <method name="RegisterStatusNotifierHost"><arg type="s" direction="in" name="service"/></method>
    <property name="RegisteredStatusNotifierItems" type="as" access="read"/>
    <property name="IsStatusNotifierHostRegistered" type="b" access="read"/>
    <property name="ProtocolVersion" type="i" access="read"/>
    <signal name="StatusNotifierItemRegistered"><arg type="s" name="service"/></signal>
    <signal name="StatusNotifierItemUnregistered"><arg type="s" name="service"/></signal>
    <signal name="StatusNotifierHostRegistered"/>
  </interface>
</node>
"""

NOTIFICATIONS_XML = """
<node>
  <interface name="org.freedesktop.Notifications">
    <method name="Notify">
      <arg type="s" direction="in" name="app_name"/>
      <arg type="u" direction="in" name="replaces_id"/>
      <arg type="s" direction="in" name="app_icon"/>
      <arg type="s" direction="in" name="summary"/>
      <arg type="s" direction="in" name="body"/>
      <arg type="as" direction="in" name="actions"/>
      <arg type="a{sv}" direction="in" name="hints"/>
      <arg type="i" direction="in" name="expire_timeout"/>
      <arg type="u" direction="out" name="id"/>
    </method>
    <method name="CloseNotification"><arg type="u" direction="in" name="id"/></method>
    <method name="GetCapabilities"><arg type="as" direction="out" name="caps"/></method>
    <method name="GetServerInformation">
      <arg type="s" direction="out" name="name"/>
      <arg type="s" direction="out" name="vendor"/>
      <arg type="s" direction="out" name="version"/>
      <arg type="s" direction="out" name="spec_version"/>
    </method>
    <signal name="NotificationClosed"><arg type="u" name="id"/><arg type="u" name="reason"/></signal>
    <signal name="ActionInvoked"><arg type="u" name="id"/><arg type="s" name="action_key"/></signal>
  </interface>
</node>
"""


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--log", required=True)
    parser.add_argument("--watcher-after", type=float, default=0, help="own the tray watcher only after this many seconds")
    parser.add_argument("--no-watcher", action="store_true")
    parser.add_argument("--notifications", action="store_true")
    args = parser.parse_args()

    log = open(args.log, "a", buffering=1)

    def record(event, **fields):
        log.write(json.dumps({"t": round(time.time(), 3), "event": event, **fields}) + "\n")

    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    items = []
    next_id = [0]

    def watcher_call(conn, sender, path, iface, method, params, invocation):
        if method == "RegisterStatusNotifierItem":
            service = params.unpack()[0]
            items.append(service)
            record("tray-register", sender=sender, service=service)
            conn.emit_signal(None, "/StatusNotifierWatcher", "org.kde.StatusNotifierWatcher", "StatusNotifierItemRegistered", GLib.Variant("(s)", (service,)))
        else:
            record("host-register", sender=sender)
        invocation.return_value(None)

    def watcher_property(conn, sender, path, iface, name):
        if name == "RegisteredStatusNotifierItems":
            return GLib.Variant("as", items)
        if name == "IsStatusNotifierHostRegistered":
            return GLib.Variant("b", True)
        return GLib.Variant("i", 0)

    def notify_call(conn, sender, path, iface, method, params, invocation):
        if method == "Notify":
            # Only the fields recorded: unpacking the hints would turn an image-data
            # icon into a Python list of every byte, slow enough to hold the app up.
            app_name = params.get_child_value(0).get_string()
            summary = params.get_child_value(3).get_string()
            body = params.get_child_value(4).get_string()
            actions = params.get_child_value(5).unpack()
            entry = params.get_child_value(6).lookup_value("desktop-entry", None)
            next_id[0] += 1
            record("notify", sender=sender, app=app_name, summary=summary, body=body, actions=list(actions), desktop_entry=entry.get_string() if entry else None)
            invocation.return_value(GLib.Variant("(u)", (next_id[0],)))
        elif method == "GetCapabilities":
            invocation.return_value(GLib.Variant("(as)", (["actions", "body"],)))
        elif method == "GetServerInformation":
            invocation.return_value(GLib.Variant("(ssss)", ("desktop-stub", "controller-lite tests", "1", "1.2")))
        else:
            invocation.return_value(None)

    def own(name, xml, call, prop=None):
        info = Gio.DBusNodeInfo.new_for_xml(xml).interfaces[0]
        path = "/StatusNotifierWatcher" if "StatusNotifierWatcher" in name else "/org/freedesktop/Notifications"
        bus.register_object(path, info, call, prop, None)
        Gio.bus_own_name_on_connection(bus, name, Gio.BusNameOwnerFlags.NONE, lambda *a: record("owned", name=name), lambda *a: record("lost", name=name))

    if args.notifications:
        own("org.freedesktop.Notifications", NOTIFICATIONS_XML, notify_call)
    if not args.no_watcher:
        if args.watcher_after > 0:
            GLib.timeout_add(int(args.watcher_after * 1000), lambda: (own("org.kde.StatusNotifierWatcher", WATCHER_XML, watcher_call, watcher_property), False)[1])
        else:
            own("org.kde.StatusNotifierWatcher", WATCHER_XML, watcher_call, watcher_property)

    record("ready", watcher=not args.no_watcher, watcher_after=args.watcher_after, notifications=args.notifications)
    GLib.MainLoop().run()


if __name__ == "__main__":
    sys.exit(main())
