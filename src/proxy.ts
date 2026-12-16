import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { SESSION_COOKIE, isPasswordSet, passwordWaived, verifySession } from "@/lib/mcity/auth";

/**
 * The gate. Everything goes through here.
 *
 * `proxy.ts`, not `middleware.ts` — the middleware convention is deprecated in
 * Next 16 and renamed. It also defaults to the Node runtime now, which is why
 * scrypt and the filesystem are reachable from here at all.
 *
 * Two separate jobs, and they protect against different things:
 *
 * 1. A password, which only matters once this server is reachable from
 *    somewhere other than the machine running it.
 * 2. An origin check on anything that changes state, which matters even when
 *    it is not: any page on the internet can aim a cross-origin POST at
 *    localhost:3002, and with DNS rebinding it can read the answer too.
 *
 * Deliberately not the only line of defence. The mutating route handlers check
 * a session for themselves, because a gate is one matcher typo away from
 * covering less than it looks like it does.
 */

// The health check is open so a container runtime can ask it without a session;
// it answers "up" and nothing else.
const OPEN_PATHS = ["/login", "/api/auth", "/api/health"];

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const host = request.headers.get("host");

  // Same-origin or bust, for anything with a side effect. Checked before the
  // session, so a valid cookie cannot be spent by a page the operator merely
  // visited. A browser always sends Origin on a cross-origin write; curl sends
  // none at all, which is fine — it carries no ambient cookie to abuse.
  if (request.method !== "GET" && request.method !== "HEAD") {
    const origin = request.headers.get("origin");
    if (origin) {
      let originHost: string | null = null;
      try {
        originHost = new URL(origin).host;
      } catch {
        originHost = null;
      }
      if (originHost !== host) {
        return NextResponse.json(
          { error: "Cross-origin request refused." },
          { status: 403 },
        );
      }
    }
  }

  const authenticated = await verifySession(request.cookies.get(SESSION_COOKIE)?.value);
  const hasPassword = await isPasswordSet();

  if (OPEN_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    // Already in? Then the login page is just the way back to the board.
    if (pathname === "/login" && authenticated) {
      return NextResponse.redirect(new URL("/", request.url));
    }
    return NextResponse.next();
  }

  if (authenticated) return NextResponse.next();

  // No password and nobody else can reach us: the common case, and a login
  // screen would be a lock with no key. The banner in the layout asks. What
  // "nobody else can reach us" rests on is in passwordWaived.
  if (await passwordWaived(host)) return NextResponse.next();

  // Reached from somewhere else with no password set, this serves nothing.
  // Setting one is the only thing on offer, and it happens on the login page.
  const login = new URL("/login", request.url);
  if (!hasPassword) login.searchParams.set("setup", "1");
  else if (pathname !== "/") login.searchParams.set("from", pathname);

  // An API call gets a status it can act on rather than a page it cannot read.
  if (pathname.startsWith("/api/")) {
    return NextResponse.json(
      { error: hasPassword ? "Not signed in." : "Set a password first." },
      { status: 401 },
    );
  }
  return NextResponse.redirect(login);
}

export const config = {
  // Static assets carry nothing worth gating, and the game's sprite sheets are
  // requested by the dozen — leaving them out keeps the check off the hot path.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico|css|js|map|woff2?)$).*)",
  ],
};
