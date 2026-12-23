#!/usr/bin/env node
/**
 * Optional one-request live smoke test against the public eBird taxonomy
 * endpoint. It intentionally supplies no API key and never reads .env for a
 * credential: the child process gets an explicitly empty EBIRD_API_KEY.
 * Run `npm run build` first and only use this when a single public request is
 * acceptable under the eBird API terms.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entryPoint = path.join(repoRoot, "dist", "index.js");
if (!existsSync(entryPoint)) {
  console.error("Live smoke failed: run `npm run build` first.");
  process.exitCode = 1;
} else {
  await run();
}

async function run() {
  let stderrText = "";
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entryPoint],
    cwd: repoRoot,
    env: {
      ...getDefaultEnvironment(),
      EBIRD_API_KEY: "",
      EBIRD_API_BASE_URL: "https://api.ebird.org/v2",
      EBIRD_REQUESTS_PER_MINUTE: "30",
      EBIRD_BURST: "1",
    },
    stderr: "pipe",
  });
  transport.stderr?.on("data", (chunk) => {
    stderrText += chunk.toString();
  });

  const client = new Client({ name: "ebird-mcp-live-smoke", version: "0.0.0" });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    if (tools.length !== 25) throw new Error(`expected 25 tools, received ${tools.length}`);

    const result = await client.callTool({
      name: "ebird_taxonomy",
      arguments: { speciesCodes: ["barswa"], locale: "en" },
    });
    if (result.isError) {
      throw new Error("taxonomy tool returned an MCP error");
    }
    const text = result.content.find((item) => item.type === "text")?.text;
    if (!text) throw new Error("taxonomy tool returned no text");
    const taxa = JSON.parse(text);
    if (!Array.isArray(taxa) || taxa[0]?.speciesCode !== "barswa") {
      throw new Error("taxonomy response did not include the expected species code");
    }
    console.log(
      "Live smoke passed: eBird public taxonomy returned Barn Swallow (barswa) through MCP stdio " +
        "with one unauthenticated request.",
    );
  } catch (error) {
    console.error(
      `Live smoke failed: ${error instanceof Error ? error.message : "unknown error"}. ` +
        "Check network access and eBird service availability; no API key was used.",
    );
    if (stderrText.trim() !== "") {
      // The server's normal diagnostic line never contains an API key.
      console.error(stderrText.trim().split(/\r?\n/)[0]);
    }
    process.exitCode = 1;
  } finally {
    try {
      await client.close();
    } finally {
      await transport.close().catch(() => {});
    }
  }
}
