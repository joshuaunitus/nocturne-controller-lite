import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Duplex } from "node:stream";
import { constants as zlib, inflateRawSync } from "node:zlib";

/**
 * A WebSocket client for the city's live feed: small, and only for reading it.
 *
 * Node's own WebSocket asks every server for compression. When the game began
 * to agree to it (October 2026: permessage-deflate, server_no_context_takeover),
 * Node handed back the first message and then an empty string for every one
 * after — the feed went quiet, and the Agents page sat on "Looking…" for every
 * agent. This one inflates each message itself. As the server starts every
 * message afresh, each inflates on its own, and the feed is about a quarter
 * of its old size on the wire.
 *
 * It reads text frames, joins fragments, answers pings and takes a close.
 * Nothing is sent but those replies.
 */

type Listener = (e: { data?: string; code?: number; reason?: string }) => void;
type EventName = "open" | "message" | "close" | "error";

/** What a deflate stream is cut off with; put back before inflating a message. */
const TAIL = Buffer.from([0x00, 0x00, 0xff, 0xff]);
/** How long the game has to answer the handshake. It answers in half a second when well. */
const HANDSHAKE_MS = 15_000;
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export class FeedSocket {
  private listeners = new Map<EventName, Set<Listener>>();
  private socket: Duplex | null = null;
  private closed = false;
  private buf: Buffer = Buffer.alloc(0);
  private parts: Buffer[] = [];
  private compressed = false;
  private inflate = false;

  constructor(url: string) {
    const u = new URL(url);
    const secure = u.protocol === "wss:";
    const key = randomBytes(16).toString("base64");
    const req = (secure ? httpsRequest : httpRequest)({
      host: u.hostname,
      port: u.port || (secure ? 443 : 80),
      path: u.pathname + u.search,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": key,
        // Asked to start every message afresh, so each inflates alone.
        "Sec-WebSocket-Extensions": "permessage-deflate; server_no_context_takeover; client_max_window_bits",
      },
    });
    // A handshake the game never answers ends here, not never: until 2026-12-10 one left the feed "connecting"
    // for good (see livefeed.ts, CONNECT_GIVE_UP_MS). Only the handshake: the socket's own wait is cleared on upgrade.
    req.setTimeout(HANDSHAKE_MS, () => {
      req.destroy();
      this.finish(1006, "no answer to the handshake");
    });
    req.on("upgrade", (res, socket, head) => {
      if ("setTimeout" in socket && typeof socket.setTimeout === "function") socket.setTimeout(0);
      const accept = createHash("sha1").update(key + GUID).digest("base64");
      if (res.headers["sec-websocket-accept"] !== accept) {
        socket.destroy();
        this.finish(1002, "the handshake did not check out");
        return;
      }
      const ext = String(res.headers["sec-websocket-extensions"] ?? "");
      if (/permessage-deflate/.test(ext) && !/server_no_context_takeover/.test(ext)) {
        socket.destroy();
        this.finish(1002, "compression that carries over between messages");
        return;
      }
      this.inflate = /permessage-deflate/.test(ext);
      this.socket = socket;
      socket.on("data", (d: Buffer) => this.read(d));
      socket.on("close", () => this.finish(1006, "connection closed"));
      socket.on("error", (err: Error) => {
        this.emit("error", { reason: err.message });
        this.finish(1006, err.message);
      });
      this.emit("open", {});
      if (head?.length) this.read(head);
    });
    req.on("response", (res) => {
      res.resume();
      this.finish(1002, `HTTP ${res.statusCode}`);
    });
    req.on("error", (err) => {
      this.emit("error", { reason: err.message });
      this.finish(1006, err.message);
    });
    req.end();
  }

  addEventListener(type: EventName, fn: Listener): void {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(fn);
    this.listeners.set(type, set);
  }

  close(): void {
    if (this.closed) return;
    this.send(0x8, Buffer.from([0x03, 0xe8])); // 1000, normal
    this.socket?.end();
    this.finish(1000, "closed");
  }

  private emit(type: EventName, e: Parameters<Listener>[0]): void {
    for (const fn of this.listeners.get(type) ?? []) {
      try {
        fn(e);
      } catch {
        // One listener failing is no reason to stop telling the others.
      }
    }
  }

  private finish(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.socket?.destroy();
    this.emit("close", { code, reason });
  }

  /** A control frame of ours: masked, as a client's must be, and always short. */
  private send(opcode: number, payload: Buffer): void {
    if (!this.socket || this.socket.destroyed || payload.length > 125) return;
    const mask = randomBytes(4);
    const masked = Buffer.alloc(payload.length);
    for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4];
    this.socket.write(Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | payload.length]), mask, masked]));
  }

  private read(d: Buffer): void {
    if (this.closed) return;
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    while (this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        len = Number(this.buf.readBigUInt64BE(2));
        off = 10;
      }
      const masked = (b1 & 0x80) !== 0;
      const maskAt = off;
      if (masked) off += 4;
      if (this.buf.length < off + len) return;
      const payload = Buffer.from(this.buf.subarray(off, off + len));
      // A server should never mask, but undo it if one does.
      if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= this.buf[maskAt + (i % 4)];
      this.buf = this.buf.subarray(off + len);
      this.frame(b0, payload);
      if (this.closed) return;
    }
  }

  private frame(b0: number, payload: Buffer): void {
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    if (opcode === 0x8) {
      this.send(0x8, payload.subarray(0, 2));
      this.finish(payload.length >= 2 ? payload.readUInt16BE(0) : 1005, payload.subarray(2).toString("utf8"));
      return;
    }
    if (opcode === 0x9) {
      this.send(0xa, payload);
      return;
    }
    if (opcode === 0xa) return;
    if (opcode === 0x1 || opcode === 0x2) {
      this.parts = [payload];
      this.compressed = (b0 & 0x40) !== 0;
    } else if (opcode === 0x0) {
      this.parts.push(payload);
    } else {
      return;
    }
    if (!fin) return;
    const whole = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts);
    this.parts = [];
    let text: string;
    try {
      // A message ends on a flush, not a final block: inflated to a finish, a big one — the whole world the game sends
      // when it cannot resume from where this connection asked, as after its deploy of 2026-12-10 — failed with
      // "unexpected end of file" every time, and the feed never came back. Small ones happened to get through.
      text = (
        this.compressed && this.inflate ? inflateRawSync(Buffer.concat([whole, TAIL]), { finishFlush: zlib.Z_SYNC_FLUSH }) : whole
      ).toString("utf8");
    } catch (err) {
      this.emit("error", { reason: err instanceof Error ? err.message : "a message would not inflate" });
      this.close();
      return;
    }
    this.emit("message", { data: text });
  }
}
