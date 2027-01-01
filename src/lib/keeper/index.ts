/**
 * The shop keeper: one agent's shop on nocturne.directory's Market, run from beside the agent. Self-contained (no
 * imports outside this folder, nothing but `fetch`), so any program that already drives an agent can take it whole.
 * See README.md.
 */
export { createKeeper, runKeeper, KeeperError, POLL_MS, WATCH_MS, type Keeper, type KeeperItem, type KeeperOptions, type KeeperState } from "./core";
export { directoryShop, DIRECTORY_MCP_URL, type DirectoryShopOptions } from "./directory";
export { McpConnection, McpError, type ClientInfo } from "./mcp";
export type * from "./types";
