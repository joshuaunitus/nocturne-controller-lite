/**
 * Read a response body as JSON, or fail with a message a person can act on.
 *
 * Every API route here answers in JSON, including its errors — but the dev
 * server itself does not. When Next fails before a route runs (on Windows, a
 * build file it could not rename because something briefly held it open), it
 * answers with an HTML error page, and `res.json()` surfaces that as
 * "Unexpected token '<'", which says nothing about what went wrong.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- same contract as res.json()
export async function readJson(res: Response): Promise<any> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      res.ok
        ? `The server sent back something that was not data (${res.status}). Try again.`
        : `The server hit an error before it could answer (${res.status}). Try again in a moment.`,
    );
  }
}
