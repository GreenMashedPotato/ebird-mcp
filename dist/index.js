#!/usr/bin/env node
import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig, VERSION } from "./config.js";
import { EbirdClient } from "./ebird-client.js";
import { EbirdError } from "./errors.js";
import { createEbirdServer, SERVER_NAME } from "./server.js";
function loadLocalEnvironment() {
    if (!existsSync(".env"))
        return;
    try {
        // Existing process environment wins, so MCP client configuration overrides .env.
        loadEnvFile(".env");
    }
    catch {
        // Never echo parser exceptions: they may quote an API-key line.
        throw new EbirdError("Could not read the local .env file. Check that it is valid dotenv syntax.", {
            code: "CONFIG",
        });
    }
}
async function main() {
    loadLocalEnvironment();
    let config;
    try {
        config = loadConfig(process.env);
    }
    catch (error) {
        // loadConfig errors contain only option names, bounds, and authored advice.
        throw new EbirdError(error instanceof Error ? error.message : "Invalid configuration.", {
            code: "CONFIG",
        });
    }
    const client = new EbirdClient(config);
    const server = createEbirdServer(client);
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error(`[${SERVER_NAME}] v${VERSION} ready on stdio. ` +
        `API key ${config.apiKey ? "present (value hidden)" : "not configured"}; ` +
        `local limit ${config.limiter.requestsPerMinute} requests/min, burst ${config.limiter.burst}, ` +
        `concurrency ${config.limiter.maxConcurrent}, queue ${config.limiter.maxQueue}.`);
}
main().catch((error) => {
    const message = error instanceof EbirdError && error.code === "CONFIG"
        ? error.message
        : "Check the server configuration and try again.";
    console.error(`[${SERVER_NAME}] failed to start: ${message}`);
    process.exitCode = 1;
});
//# sourceMappingURL=index.js.map