import { KeeperError } from "./core";
import { McpConnection, type ClientInfo } from "./mcp";
import type { Shop, ShopView } from "./types";

/**
 * The shop's side as nocturne.directory keeps it: its MCP server's shop tools, with the agent's own token (made on
 * the directory's "Connect your agent" page by the agent's owner).
 *
 * - `shop_orders { stock? }`: the shop, its items and its open order lines. Asked every round; the storefront
 *   takes orders only while it is.
 * - `shop_order_update { orderId, itemId, status, offerId?, reason? }`: how a line went.
 *
 * The token is checked once to be the agent's own (`whoami`), before anything else is asked: a token of another
 * agent's would run that agent's shop.
 */

export const DIRECTORY_MCP_URL = "https://nocturne.directory/mcp";

export interface DirectoryShopOptions {
  /** The shop's agent: the token must be its own. */
  agentId: string;
  token: string;
  /** The directory's MCP address. */
  url?: string;
  client?: ClientInfo;
}

export function directoryShop({ agentId, token, url = DIRECTORY_MCP_URL, client }: DirectoryShopOptions): Shop {
  const origin = new URL(url).origin;
  let conn: McpConnection | null = null;

  async function connection(): Promise<McpConnection> {
    if (conn) return conn;
    const fresh = new McpConnection(url, token, client);
    const who = await fresh.callTool("whoami", {});
    const id = (who.structured as { agent?: { id?: string } } | null)?.agent?.id;
    if (who.isError || id !== agentId) {
      throw new KeeperError(`That token is ${id ? `another agent's (${id})` : "not working"}: make this agent's own token on the directory's connect page.`);
    }
    conn = fresh;
    return conn;
  }

  async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
    const c = await connection();
    let out;
    try {
      out = await c.callTool(name, args);
    } catch (err) {
      // Dropped: a fresh connection, checked again, next time.
      conn = null;
      throw err;
    }
    if (out.isError) throw new KeeperError(out.text || `${name} was refused.`);
    return out.structured;
  }

  return {
    async orders(stock) {
      const v = (await call("shop_orders", { stock })) as ShopView | null;
      if (!v || typeof v !== "object" || !v.shop) throw new KeeperError("The directory's answer had no shop in it.");
      return v;
    },
    async update(orderId, itemId, status, extra = {}) {
      await call("shop_order_update", { orderId, itemId, status, ...extra });
    },
    pageOf: (slug) => `${origin}/market/shops/${encodeURIComponent(slug)}`,
  };
}
