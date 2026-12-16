#!/usr/bin/env python3
"""Reads and works the app's tray icon over D-Bus, as a desktop's panel would.

    tray.py show SERVICE                 the item's properties and its menu, as JSON
    tray.py click SERVICE LABEL          clicks the menu item with that label
    tray.py activate SERVICE             a primary click on the icon itself

SERVICE is the bus name the item registered with (desktop_stub.py logs it).
"""
import json
import sys

from gi.repository import Gio, GLib

ITEM_PATH = "/StatusNotifierItem"
ITEM_IFACE = "org.kde.StatusNotifierItem"


def bus():
    return Gio.bus_get_sync(Gio.BusType.SESSION, None)


def call(service, path, iface, method, params, reply):
    return bus().call_sync(service, path, iface, method, params, GLib.VariantType.new(reply) if reply else None, Gio.DBusCallFlags.NONE, 5000, None)


def item_props(service):
    props = call(service, ITEM_PATH, "org.freedesktop.DBus.Properties", "GetAll", GLib.Variant("(s)", (ITEM_IFACE,)), "(a{sv})").unpack()[0]
    tooltip = props.get("ToolTip")
    return {
        "Id": props.get("Id"),
        "Title": props.get("Title"),
        "Status": props.get("Status"),
        "ItemIsMenu": props.get("ItemIsMenu"),
        "ToolTip": tooltip[2] if isinstance(tooltip, tuple) and len(tooltip) > 2 else tooltip,
        "Menu": props.get("Menu"),
    }


def menu_layout(service, menu_path):
    revision, layout = call(service, menu_path, "com.canonical.dbusmenu", "GetLayout", GLib.Variant("(iias)", (0, -1, [])), "(u(ia{sv}av))").unpack()

    def walk(node):
        item_id, props, children = node
        entry = {
            "id": item_id,
            "label": props.get("label"),
            "enabled": props.get("enabled", True),
            "visible": props.get("visible", True),
            "type": props.get("type"),
            "toggle": props.get("toggle-type"),
            "state": props.get("toggle-state"),
        }
        kids = [walk(c) for c in children]
        if kids:
            entry["children"] = kids
        return entry

    return walk(layout)


def flatten(node):
    yield node
    for child in node.get("children", []):
        yield from flatten(child)


def main():
    command, service = sys.argv[1], sys.argv[2]
    props = item_props(service)
    if command == "show":
        props["menu"] = menu_layout(service, props["Menu"]) if props.get("Menu") else None
        print(json.dumps(props))
    elif command == "click":
        label = sys.argv[3]
        layout = menu_layout(service, props["Menu"])
        matches = [n for n in flatten(layout) if n.get("label") == label]
        if not matches:
            print(json.dumps({"error": f"no menu item labelled {label}"}))
            return 1
        target = matches[0]
        call(service, props["Menu"], "com.canonical.dbusmenu", "Event", GLib.Variant("(isvu)", (target["id"], "clicked", GLib.Variant("i", 0), 0)), None)
        print(json.dumps({"clicked": label, "id": target["id"]}))
    elif command == "activate":
        call(service, ITEM_PATH, ITEM_IFACE, "Activate", GLib.Variant("(ii)", (0, 0)), None)
        print(json.dumps({"activated": True}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
