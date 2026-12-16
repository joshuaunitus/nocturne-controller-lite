import Link from "next/link";

/** A page that is not here: say so, and offer the way back. */
export default function NotFound() {
  return (
    <main className="mx-auto max-w-lg px-6 py-16">
      <h1 className="text-[32px] leading-[1]">Nothing here</h1>
      <p className="mt-2 text-[13px] text-ink-soft">
        That page does not exist — it may have moved. The tabs above lead everywhere there is.
      </p>
      <Link
        href="/"
        className="mt-6 inline-flex min-h-11 items-center rounded border border-rule px-4 sign text-[14px] hover:border-forest hover:text-forest-deep"
      >
        Home
      </Link>
    </main>
  );
}
