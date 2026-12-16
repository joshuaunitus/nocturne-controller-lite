/**
 * Where the Directory's "Watch an agent by id" leads: that agent's page, or
 * back to the Directory with nothing typed. The address is given as a path
 * alone, so it stays on whichever name this server was reached by — the
 * request's own can name another (0.0.0.0 in a container, localhost for
 * 127.0.0.1), which would lose the session, or leave the desktop window.
 */
export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id")?.trim();
  return new Response(null, { status: 307, headers: { location: id ? `/agent/${encodeURIComponent(id)}` : "/directory" } });
}
