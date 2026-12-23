import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { VERSION } from "./config.js";
import type { EbirdClient } from "./ebird-client.js";
import { registerTools } from "./tools.js";

export const SERVER_NAME = "ebird-mcp";

const SERVER_INSTRUCTIONS =
  "Read-only access to eBird API 2.0 observations, hotspots, checklists, taxonomy, and regions. " +
  "Use ebird_taxonomy to resolve species codes and ebird_region_info/ebird_subregions to resolve region codes. " +
  "Every call shares a conservative client-side rate limit and eBird may throttle further. " +
  "Respect the eBird API Terms of Use: no bulk downloading or redistribution of personal data. " +
  "If a tool reports an API-key error, ask the operator to configure EBIRD_API_KEY; never ask for or accept a key in chat.";

export function createEbirdServer(client: EbirdClient): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );
  registerTools(server, client);
  return server;
}
