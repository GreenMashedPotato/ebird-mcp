import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { EbirdClient } from "./ebird-client.js";
/** Register the 25 read-only tools corresponding to the documented eBird API 2.0 endpoints. */
export declare function registerTools(server: McpServer, client: EbirdClient): void;
