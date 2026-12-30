import { LoginForm } from "@/components/LoginForm";
import { Logo } from "@/components/Logo";
import { ThemeToggle } from "@/components/ThemeToggle";
import { isPasswordSet } from "@/lib/mcity/auth";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;
  // The server decides this, not the query string: ?setup=1 on an install that
  // already has a password would otherwise offer to replace it.
  const setup = !(await isPasswordSet());
  // Where to go back to once signed in: one path, or home. A key given twice
  // arrives as a list, which is not one. Starting with "/" is only the first
  // test — "//elsewhere.example" passes it — and LoginForm makes the real one,
  // in the browser, with the parser the navigation itself uses.
  const from = typeof params.from === "string" && params.from.startsWith("/") ? params.from : "/";

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-5 py-10">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 aria-label="Nocturne Controller Lite">
            <Logo large />
          </h1>
          <p className="mt-2.5 text-[16px] text-ink-soft">
            {setup
              ? "This server can be reached from somewhere other than the machine running it, so it needs a password before it will serve anything."
              : "Sign in to control agents."}
          </p>
        </div>
        <ThemeToggle />
      </div>

      <div className="mt-6">
        <LoginForm setup={setup} from={from} />
      </div>

      {setup ? (
        <p className="mt-4 text-[11px] italic text-ink-soft">
          Whoever holds this password can act as every agent this server has a key for. There is
          one password and no recovery — to start over, delete <code>auth.json</code> from this app&rsquo;s data folder (the{" "}
          <code>.data</code> folder beside it, or <em>Open data folder</em> in the desktop app&rsquo;s App or tray menu).
        </p>
      ) : null}
    </main>
  );
}
