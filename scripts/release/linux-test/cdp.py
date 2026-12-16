#!/usr/bin/env python3
"""Looks at the app's pages over the Chrome DevTools Protocol (the shipped fuses allow it).

    cdp.py pages PORT                       every page target, as JSON
    cdp.py eval PORT URL_PART EXPRESSION    evaluates in the first page whose URL holds URL_PART
    cdp.py shot PORT URL_PART FILE          a PNG screenshot of that page
"""
import base64
import json
import sys
import urllib.request

import websocket  # python3-websocket


def pages(port):
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=5) as res:
        return [t for t in json.load(res) if t.get("type") == "page"]


def session(port, url_part):
    target = next((t for t in pages(port) if url_part in t.get("url", "")), None)
    if not target:
        raise SystemExit(json.dumps({"error": f"no page with {url_part}"}))
    return websocket.create_connection(target["webSocketDebuggerUrl"], timeout=10, suppress_origin=True)


def send(ws, method, params, counter=[0]):
    counter[0] += 1
    ws.send(json.dumps({"id": counter[0], "method": method, "params": params}))
    while True:
        message = json.loads(ws.recv())
        if message.get("id") == counter[0]:
            return message


def main():
    command, port = sys.argv[1], int(sys.argv[2])
    if command == "pages":
        print(json.dumps([{"url": t["url"], "title": t.get("title")} for t in pages(port)]))
        return 0
    ws = session(port, sys.argv[3])
    try:
        if command == "eval":
            reply = send(ws, "Runtime.evaluate", {"expression": sys.argv[4], "returnByValue": True, "awaitPromise": True})
            print(json.dumps(reply.get("result", {}).get("result", {}).get("value")))
        elif command == "shot":
            reply = send(ws, "Page.captureScreenshot", {"format": "png"})
            with open(sys.argv[4], "wb") as f:
                f.write(base64.b64decode(reply["result"]["data"]))
            print(json.dumps({"saved": sys.argv[4]}))
    finally:
        ws.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
