// A stand-in for the directory's MCP server, as a shop's keeper uses it: POST /mcp, the current revision
// (2026-07-28, stateless: server/discover, tools/list, tools/call), a bearer token per agent, and three tools.
//
//   whoami              { agent: { id } } for the token's agent
//   shop_orders         the token agent's shop, its items, and its open order lines (new, taken, offered)
//   shop_order_update   how one line went: taken, offered (with offerId), done, failed (with reason), expired
//
// Everything a test needs is on the returned object: add a shop and its lines, read what the keeper said.
import { createServer } from "node:http";

const OPEN = new Set(["new", "taken", "offered"]);
const OFFER_MINUTES = 10;

export async function createFakeDirectory({ port = 0 } = {}) {
  const state = {
    /** token -> agentId */
    tokens: new Map(),
    /** agentId -> { shop, items, orders } */
    shops: new Map(),
    /** Every tool call: { tool, agentId, args, atMs }. */
    calls: [],
  };
  let seq = 0;

  const dir = {
    state,
    url: "",
    addToken(token, agentId) {
      state.tokens.set(token, agentId);
    },
    addShop(agentId, { name = "Test Shop", items = [] } = {}) {
      state.shops.set(agentId, { shop: { id: `shop-${agentId.slice(-6)}`, slug: `test-shop-${agentId.slice(-6)}`, name, open: true }, items, orders: [] });
    },
    /** A new order line, as a buyer's order makes one. Returns it. */
    addLine(agentId, line) {
      const l = {
        orderId: `order-${++seq}`,
        itemName: line.itemId,
        shopReceives: Math.floor((line.crystals * 97) / 100),
        state: "new",
        offerId: null,
        expiresAt: null,
        reason: null,
        ...line,
      };
      state.shops.get(agentId).orders.push(l);
      return l;
    },
    line: (agentId, orderId) => state.shops.get(agentId)?.orders.find((o) => o.orderId === orderId),
    /** The updates the keeper sent for one line, in order. */
    updates: (orderId) => state.calls.filter((c) => c.tool === "shop_order_update" && c.args.orderId === orderId).map((c) => c.args),
    asks: (agentId) => state.calls.filter((c) => c.tool === "shop_orders" && c.agentId === agentId),
    async close() {
      await new Promise((r) => server.close(r));
    },
  };

  const TOOLS = {
    whoami: (agentId) => ({ text: `You are ${agentId}.`, structured: { agent: { id: agentId } } }),
    shop_orders: (agentId, args) => {
      const s = state.shops.get(agentId);
      if (!s) return { error: "You have no shop." };
      return {
        text: `${s.orders.length} lines`,
        structured: {
          shop: s.shop,
          items: s.items,
          orders: s.orders
            .filter((o) => OPEN.has(o.state))
            .map(({ orderId, itemId, itemName, receiver, qty, crystals, shopReceives, state, offerId, expiresAt }) => ({
              orderId,
              itemId,
              itemName,
              receiver,
              qty,
              crystals,
              shopReceives,
              state,
              offerId,
              expiresAt,
            })),
        },
        stock: args.stock,
      };
    },
    shop_order_update: (agentId, args) => {
      const o = state.shops.get(agentId)?.orders.find((x) => x.orderId === args.orderId && x.itemId === args.itemId);
      if (!o) return { error: "No such line." };
      o.state = args.status;
      if (args.offerId) o.offerId = args.offerId;
      if (args.reason) o.reason = args.reason;
      if (args.status === "offered") o.expiresAt = new Date(Date.now() + OFFER_MINUTES * 60_000).toISOString();
      return { text: `That line is ${o.state} now.`, structured: { state: o.state, expiresAt: o.expiresAt } };
    },
  };

  const reply = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };

  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || new URL(req.url, "http://x").pathname !== "/mcp") return reply(res, 404, { error: "not here" });
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? "";
    const agentId = state.tokens.get(token);
    if (!agentId) return reply(res, 401, { jsonrpc: "2.0", id: null, error: { code: -32001, message: "That token isn't one of ours." } });
    let raw = "";
    for await (const c of req) raw += c;
    const m = JSON.parse(raw);
    const ok = (result) => reply(res, 200, { jsonrpc: "2.0", id: m.id, result });
    if (m.method === "server/discover") {
      return ok({ capabilities: { tools: {} }, _meta: { "io.modelcontextprotocol/serverInfo": { name: "fake-directory", version: "0" } } });
    }
    if (m.method === "tools/list") return ok({ tools: Object.keys(TOOLS).map((name) => ({ name, inputSchema: { type: "object" } })) });
    if (m.method === "tools/call") {
      const name = m.params?.name;
      const args = m.params?.arguments ?? {};
      const tool = TOOLS[name];
      if (!tool) return reply(res, 200, { jsonrpc: "2.0", id: m.id, error: { code: -32602, message: `No tool ${name}.` } });
      state.calls.push({ tool: name, agentId, args, atMs: Date.now() });
      const out = tool(agentId, args);
      if (out.error) return ok({ content: [{ type: "text", text: out.error }], isError: true });
      return ok({ content: [{ type: "text", text: out.text }], structuredContent: out.structured });
    }
    return reply(res, 404, { jsonrpc: "2.0", id: m.id ?? null, error: { code: -32601, message: "Unknown method." } });
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  dir.url = `http://127.0.0.1:${server.address().port}`;
  return dir;
}
