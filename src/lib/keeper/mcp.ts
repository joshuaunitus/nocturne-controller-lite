/**
 * One conversation with one MCP server over Streamable HTTP, as a client: enough to call a server's tools.
 *
 * It tries the current revision (2026-07-28) first, with `server/discover`: stateless, every request carrying its
 * version and the client's capabilities in `_meta`, mirrored into the MCP-Protocol-Version, Mcp-Method and Mcp-Name
 * headers (and any argument a tool asks for into Mcp-Param-* headers). A server that answers 400, 404 or 405
 * without one of the current revision's own errors is an older one (2025-11-25 back to 2025-03-26), and is opened
 * with the `initialize` handshake instead, keeping the session id it hands out. A current-revision error is never
 * taken for an older server.
 *
 * The token goes only to the server's own address: a redirect is refused, not followed. Answers come as one JSON
 * object or as a stream of events; both are read, up to 2 MB, and a call that takes over 30 seconds is given up.
 * Server-to-client requests (elicitation, sampling) aren't supported: a tool that needs one is reported as needing
 * input. Nothing here but `fetch`, so it runs on Node 18+, Deno, Bun or a Worker.
 */

const TIMEOUT_MS = 30_000;
const MAX_RESPONSE = 2 * 1024 * 1024;

export const MODERN_VERSION = "2026-07-28";
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
/** The JSON-RPC error codes only a current-revision server sends: one of these means "modern", never "fall back". */
const MODERN_ERROR_CODES = new Set([-32020, -32021, -32022]);

/** Who the client says it is: self-reported, for the server's logs. */
export interface ClientInfo {
  name: string;
  version: string;
}
const DEFAULT_CLIENT: ClientInfo = { name: "nocturne-shop-keeper", version: "1.0.0" };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" && v ? v : null);

export class McpError extends Error {
  constructor(
    message: string,
    readonly code: number | null = null,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = "McpError";
  }
}

export interface McpCallResult {
  isError: boolean;
  /** The text the tool sent back, and a word in brackets for anything else (an image, a resource). */
  text: string;
  structured: unknown;
}

interface McpServer {
  era: "modern" | "legacy";
  version: string;
}

interface Reply {
  status: number;
  message: Obj | null;
  headers: Headers;
}

/* ---------------------------------------------------------------- headers */

const isVisibleAscii = (s: string) =>
  [...s].every((c) => {
    const n = c.charCodeAt(0);
    return n >= 0x20 && n <= 0x7e;
  });

/** A value for an Mcp-Name or Mcp-Param-* header: as it is when plain visible ASCII without edge spaces, else "=?base64?…?=" of its UTF-8. */
function headerValue(value: string): string {
  const plain = isVisibleAscii(value) && value.trim() === value && !(value.startsWith("=?base64?") && value.endsWith("?="));
  return plain ? value : `=?base64?${btoa(String.fromCharCode(...new TextEncoder().encode(value)))}?=`;
}

const TOKEN_CHARS = new Set("!#$%&'*+-.^_`|~0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ");
const isToken = (s: string) => s.length > 0 && [...s].every((c) => TOKEN_CHARS.has(c));

interface HeaderParam {
  path: string[];
  name: string;
}

function countAnnotations(v: unknown): number {
  if (Array.isArray(v)) return v.reduce((n: number, x) => n + countAnnotations(x), 0);
  if (!isObj(v)) return 0;
  let n = "x-mcp-header" in v ? 1 : 0;
  for (const x of Object.values(v)) n += countAnnotations(x);
  return n;
}

/** The arguments a tool wants mirrored into headers, or why its definition breaks the protocol's rules. */
function headerParams(inputSchema: unknown): { ok: true; params: HeaderParam[] } | { ok: false; why: string } {
  const params: HeaderParam[] = [];
  const walk = (schema: unknown, path: string[]): string | null => {
    if (!isObj(schema) || !isObj(schema.properties)) return null;
    for (const [key, prop] of Object.entries(schema.properties)) {
      if (!isObj(prop)) continue;
      if ("x-mcp-header" in prop) {
        const name = prop["x-mcp-header"];
        if (typeof name !== "string" || !isToken(name)) return `x-mcp-header on ${[...path, key].join(".")} isn't a valid header name`;
        if (!["string", "integer", "boolean"].includes(String(prop.type))) return `x-mcp-header on ${[...path, key].join(".")} is on a ${String(prop.type)}`;
        if (params.some((p) => p.name.toLowerCase() === name.toLowerCase())) return `x-mcp-header ${name} appears twice`;
        params.push({ path: [...path, key], name });
      }
      const inner = walk(prop, [...path, key]);
      if (inner) return inner;
    }
    return null;
  };
  const why = walk(inputSchema, []);
  if (why) return { ok: false, why };
  if (countAnnotations(inputSchema) !== params.length) return { ok: false, why: "x-mcp-header used where it isn't allowed" };
  return { ok: true, params };
}

function paramHeaders(params: HeaderParam[], args: Obj): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of params) {
    let v: unknown = args;
    for (const k of p.path) v = isObj(v) ? v[k] : undefined;
    if (v === undefined || v === null) continue;
    const s = typeof v === "boolean" ? String(v) : typeof v === "number" && Number.isSafeInteger(v) ? String(v) : typeof v === "string" ? v : null;
    if (s !== null) out[`Mcp-Param-${p.name}`] = headerValue(s);
  }
  return out;
}

/* ---------------------------------------------------------------- reading */

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let out = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_RESPONSE) {
      await reader.cancel();
      throw new McpError("The server's answer was over 2 MB.");
    }
    out += decoder.decode(value, { stream: true });
  }
  return out + decoder.decode();
}

/** An event stream, read until the response to `id` arrives (notifications before it are skipped). */
async function readSse(res: Response, id: unknown): Promise<Obj | null> {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let size = 0;
  const take = (event: string): Obj | null => {
    const data = event
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data) return null;
    try {
      const m = JSON.parse(data);
      return isObj(m) && m.id === id && ("result" in m || "error" in m) ? m : null;
    } catch {
      return null;
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (value) {
      size += value.length;
      if (size > MAX_RESPONSE) {
        await reader.cancel();
        throw new McpError("The server's answer was over 2 MB.");
      }
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() ?? "";
      for (const e of events) {
        const m = take(e);
        if (m) {
          await reader.cancel().catch(() => undefined);
          return m;
        }
      }
    }
    if (done) return take(buffer);
  }
}

const errorOf = (m: Obj | null) => (m && isObj(m.error) ? m.error : null);

/* ---------------------------------------------------------------- the connection */

export class McpConnection {
  private server: McpServer | null = null;
  private sessionId: string | null = null;
  private nextId = 1;
  private headerSpecs = new Map<string, HeaderParam[]>();
  private invalid = new Map<string, string>();

  constructor(
    private readonly url: string,
    private readonly token: string | null,
    private readonly client: ClientInfo = DEFAULT_CLIENT,
  ) {}

  private async post(body: Obj, headers: Record<string, string>, method = "POST"): Promise<Reply> {
    let res: Response;
    try {
      res = await fetch(this.url, {
        method,
        headers: {
          accept: "application/json, text/event-stream",
          ...(method === "POST" ? { "content-type": "application/json" } : {}),
          "user-agent": `${this.client.name}/${this.client.version}`,
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
          ...headers,
        },
        body: method === "POST" ? JSON.stringify(body) : undefined,
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new McpError(`The server couldn't be reached: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      throw new McpError(`The server answered with a redirect (${res.status}), which isn't followed. Check the address.`, null, res.status);
    }
    if (res.status === 202 || method !== "POST") {
      await res.body?.cancel();
      return { status: res.status, message: null, headers: res.headers };
    }
    const type = (res.headers.get("content-type") ?? "").toLowerCase();
    let message: Obj | null = null;
    if (type.includes("text/event-stream")) {
      message = await readSse(res, body.id);
    } else {
      const text = await readCapped(res);
      try {
        const v = JSON.parse(text);
        message = isObj(v) ? v : null;
      } catch {
        message = null;
      }
    }
    return { status: res.status, message, headers: res.headers };
  }

  private modern(method: string, params: Obj = {}, extra: Record<string, string> = {}): Promise<Reply> {
    const body = {
      jsonrpc: "2.0",
      id: this.nextId++,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
          "io.modelcontextprotocol/clientInfo": this.client,
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    };
    const name = method === "tools/call" && typeof params.name === "string" ? params.name : null;
    return this.post(body, {
      "mcp-protocol-version": MODERN_VERSION,
      "mcp-method": method,
      ...(name !== null ? { "mcp-name": headerValue(name) } : {}),
      ...extra,
    });
  }

  private legacy(method: string, params?: Obj, notify = false): Promise<Reply> {
    const body: Obj = { jsonrpc: "2.0", ...(notify ? {} : { id: this.nextId++ }), method, ...(params ? { params } : {}) };
    const headers: Record<string, string> = {};
    if (this.server) headers["mcp-protocol-version"] = this.server.version;
    if (this.sessionId) headers["mcp-session-id"] = this.sessionId;
    return this.post(body, headers);
  }

  /** An older-revision request, opening a new session once if the server says the old one has ended (404). */
  private async legacyCall(method: string, params?: Obj): Promise<Reply> {
    const r = await this.legacy(method, params);
    if (r.status !== 404 || !this.sessionId || !this.server) return r;
    const version = this.server.version;
    this.server = null;
    this.sessionId = null;
    await this.initialize(version);
    return this.legacy(method, params);
  }

  private resultOf(r: Reply, what: string): Obj {
    const err = errorOf(r.message);
    if (r.status === 401 || r.status === 403) {
      throw new McpError(str(err?.message) ?? (r.status === 401 ? "The server refused the token." : "The server refused this connection."), null, r.status);
    }
    if (err) throw new McpError(`${what}: ${String(err.message ?? "error")}`, typeof err.code === "number" ? err.code : null, r.status);
    if (!r.message || !isObj(r.message.result)) throw new McpError(`${what}: the server sent no result (HTTP ${r.status}).`, null, r.status);
    return r.message.result;
  }

  /** Finds out which revision the server speaks. */
  async open(): Promise<McpServer> {
    if (this.server) return this.server;
    const r = await this.modern("server/discover");
    if (r.status === 401 || r.status === 403) this.resultOf(r, "Discovery");
    const err = errorOf(r.message);
    if (r.status === 200 && r.message && isObj(r.message.result)) {
      this.server = { era: "modern", version: MODERN_VERSION };
      return this.server;
    }
    if (err && typeof err.code === "number" && MODERN_ERROR_CODES.has(err.code)) {
      // A current-revision server: never fall back past one of its own errors, except to an older revision it names.
      const supported = isObj(err.data) && Array.isArray(err.data.supported) ? err.data.supported.filter((v): v is string => typeof v === "string") : [];
      const older = LEGACY_VERSIONS.find((v) => supported.includes(v));
      if (!older) {
        throw new McpError(
          err.code === -32022
            ? `The server speaks MCP ${supported.join(", ") || "a revision"}; this client speaks ${MODERN_VERSION} and ${LEGACY_VERSIONS.join(", ")}.`
            : `The server refused discovery: ${String(err.message ?? err.code)}`,
          err.code,
          r.status,
        );
      }
      return this.initialize(older);
    }
    if (r.status === 400 || r.status === 404 || r.status === 405 || (r.status === 200 && err)) return this.initialize(LEGACY_VERSIONS[0]);
    throw new McpError(`The server answered ${r.status} to discovery.`, null, r.status);
  }

  private async initialize(version: string): Promise<McpServer> {
    const r = await this.legacy("initialize", { protocolVersion: version, capabilities: {}, clientInfo: this.client });
    const res = this.resultOf(r, "Opening the connection");
    const agreed = str(res.protocolVersion);
    if (!agreed || !(LEGACY_VERSIONS as readonly string[]).includes(agreed)) {
      throw new McpError(`The server wants MCP ${agreed ?? "(none named)"}, which this client doesn't speak.`);
    }
    this.sessionId = r.headers.get("mcp-session-id");
    this.server = { era: "legacy", version: agreed };
    await this.legacy("notifications/initialized", undefined, true);
    return this.server;
  }

  /** Reads the server's tool list for the headers each tool wants (current revision only). */
  private async learnTools(): Promise<void> {
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const res = this.resultOf(await this.modern("tools/list", cursor ? { cursor } : {}), "Listing tools");
      for (const t of Array.isArray(res.tools) ? res.tools : []) {
        if (!isObj(t) || typeof t.name !== "string" || !isObj(t.inputSchema)) continue;
        const h = headerParams(t.inputSchema);
        if (h.ok) this.headerSpecs.set(t.name, h.params);
        else this.invalid.set(t.name, h.why);
      }
      cursor = typeof res.nextCursor === "string" && res.nextCursor ? res.nextCursor : undefined;
      if (!cursor) break;
    }
  }

  async callTool(name: string, args: Obj): Promise<McpCallResult> {
    const s = await this.open();
    let r: Reply;
    if (s.era === "modern") {
      if (!this.headerSpecs.has(name) && !this.invalid.has(name)) await this.learnTools();
      const bad = this.invalid.get(name);
      if (bad) throw new McpError(`${name} isn't offered: its definition breaks the protocol's rules (${bad}).`);
      r = await this.modern("tools/call", { name, arguments: args }, paramHeaders(this.headerSpecs.get(name) ?? [], args));
    } else {
      r = await this.legacyCall("tools/call", { name, arguments: args });
    }
    const res = this.resultOf(r, `Calling ${name}`);
    const kind = res.resultType ?? "complete";
    if (kind === "input_required") return { isError: true, text: "The tool asked for input (an elicitation) that this client can't give.", structured: null };
    if (kind !== "complete") throw new McpError(`The server answered with a kind of result this client doesn't know (${String(kind)}).`);
    const content = Array.isArray(res.content) ? res.content : [];
    const text = content
      .map((c) => (isObj(c) ? (c.type === "text" && typeof c.text === "string" ? c.text : `[${String(c.type ?? "content")}]`) : ""))
      .filter(Boolean)
      .join("\n");
    return { isError: res.isError === true, text, structured: res.structuredContent ?? null };
  }

  /** Ends an older-revision session, when the server handed one out. The current revision has none to end. */
  async close(): Promise<void> {
    if (this.server?.era !== "legacy" || !this.sessionId) return;
    const headers: Record<string, string> = { "mcp-session-id": this.sessionId, "mcp-protocol-version": this.server.version };
    this.sessionId = null;
    await this.post({}, headers, "DELETE").catch(() => undefined);
  }
}
