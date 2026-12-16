import Link from "next/link";
import { connection } from "next/server";

import { isPasswordSet } from "@/lib/mcity/auth";

/**
 * Shown only on an install with no password at all.
 *
 * Such an install is reachable from this machine and nowhere else — the gate
 * refuses every other host until a password exists — so this is a nudge rather
 * than a warning. What it is really for is the moment before someone publishes
 * the port, when the app is still the only thing that knows the difference.
 */
export async function NoPasswordBanner() {
  // Asked on every request, never at build time. Neither the environment nor
  // the password file is a request-time API, so the root layout's one page
  // that is not marked dynamic — the 404 page — was prerendered with whatever
  // the build saw: a build with an empty .data baked "No password set" into
  // every unknown address, for good, password or not. connection() keeps the
  // banner (and so that page) to the request.
  await connection();
  // A server told to require a password never runs without one — the gate
  // sends everything to the setup page — so "fine for now" would be untrue.
  if (process.env.MCITY_NETWORK_FACING === "1") return null;
  if (await isPasswordSet()) return null;

  return (
    <div className="border-b border-amber/40 bg-amber/10 px-4 py-2 text-[12px] sm:px-6">
      <span className="text-ink">No password set.</span>{" "}
      <span className="text-ink-soft">
        Fine while this is only reachable from this machine. Publish the port to a network and it
        will refuse to serve until you set one.
      </span>{" "}
      <Link href="/login" className="whitespace-nowrap text-forest-deep underline">
        Set a password
      </Link>
    </div>
  );
}
