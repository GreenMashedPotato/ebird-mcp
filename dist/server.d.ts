import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { EbirdClient } from "./ebird-client.js";
export declare const SERVER_NAME = "ebird-mcp";
export declare function createEbirdServer(client: EbirdClient): McpServer;
