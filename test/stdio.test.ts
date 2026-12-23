import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { sendJson, startMockEbird } from "./helpers.js";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

function textOf(result: CallToolResult): string {
  for (const item of result.content) {
    if (item.type === "text") return item.text;
  }
  throw new Error("tool result did not contain text");
}

test("the real stdio entry point starts, lists tools, calls a tool, and keeps the key out of stderr", async (t) => {
  const syntheticKey = "synthetic-stdio-key-for-tests";
  const mock = await startMockEbird();
  t.after(() => mock.close());

  let stderrText = "";
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", "src/index.ts"],
    cwd: repoRoot,
    env: {
      ...getDefaultEnvironment(),
      // Computed property: this is the runtime variable holding a synthetic
      // test value, not a hardcoded credential literal.
      ["EBIRD_API_KEY"]: syntheticKey,
      EBIRD_API_BASE_URL: mock.apiBaseUrl,
      EBIRD_REQUESTS_PER_MINUTE: "30",
      EBIRD_BURST: "1",
    },
    stderr: "pipe",
  });
  transport.stderr?.on("data", (chunk: Buffer | string) => {
    stderrText += chunk.toString();
  });

  const client = new Client({ name: "ebird-mcp-stdio-test", version: "0.0.0" });
  t.after(async () => {
    try {
      await client.close();
    } finally {
      await transport.close();
    }
  });
  await client.connect(transport);

  const { tools } = await client.listTools();
  assert.equal(tools.length, 25);
  assert.ok(tools.some((tool) => tool.name === "ebird_recent_observations"));

  mock.setHandler((_request, response) =>
    sendJson(response, 200, [{ speciesCode: "barswa", comName: "Barn Swallow" }]),
  );
  const result = (await client.callTool({
    name: "ebird_recent_observations",
    arguments: { regionCode: "US-NY", maxResults: 1 },
  })) as CallToolResult;
  assert.notEqual(result.isError, true);
  assert.deepEqual(JSON.parse(textOf(result)), [{ speciesCode: "barswa", comName: "Barn Swallow" }]);

  assert.equal(mock.requests.length, 1);
  const request = mock.requests[0]!;
  assert.equal(request.path, "/v2/data/obs/US-NY/recent");
  assert.equal(request.url.searchParams.get("maxResults"), "1");
  assert.equal(request.headers["x-ebirdapitoken"], syntheticKey);
  assert.equal(request.url.href.includes(syntheticKey), false);

  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  assert.match(stderrText, /\[ebird-mcp\] v0\.1\.0 ready on stdio/);
  assert.match(stderrText, /API key present \(value hidden\)/);
  assert.equal(stderrText.includes(syntheticKey), false, "the token must never appear in server logs");
});
