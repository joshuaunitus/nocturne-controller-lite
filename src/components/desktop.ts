"use client";

import { useEffect, useState } from "react";

/**
 * Whether this page is showing in the desktop app's own window rather than a
 * web browser. That window is Electron, which names itself in its user agent.
 *
 * It matters where a page needs something only a browser has — a wallet
 * extension, say — and can offer to open itself there instead: links that
 * open a new window leave the desktop app for the default browser.
 *
 * Known only once the page is up (false on the server and on the first
 * render), so the server's HTML and the browser's first render agree.
 */
export function useInDesktopApp(): boolean {
  const [inApp, setInApp] = useState(false);
  useEffect(() => {
    setInApp(/\bElectron\//.test(navigator.userAgent));
  }, []);
  return inApp;
}
