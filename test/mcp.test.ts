import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { AppConfig } from "../src/config.js";
import { EbirdClient, type EbirdClientDependencies } from "../src/ebird-client.js";
import { createEbirdServer } from "../src/server.js";
import { sendJson, startMockEbird, type MockEbirdServer } from "./helpers.js";

const SYNTHETIC_KEY = "synthetic-ebird-key-for-tests";

interface Harness {
  mock: MockEbirdServer;
  mcp: Client;
  provider: EbirdClient;
  close(): Promise<void>;
}

function makeConfig(apiBaseUrl: string, overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    apiKey: SYNTHETIC_KEY,
    apiBaseUrl,
    limiter: { requestsPerMinute: 600, burst: 20, maxConcurrent: 4, maxQueue: 50 },
    requestTimeoutMs: 2_000,
    maxRetries: 0,
    maxRetryDelayMs: 5_000,
    ...overrides,
  };
}

async function startHarness(overrides: Partial<AppConfig> = {}, dependencies: EbirdClientDependencies = {}): Promise<Harness> {
  const mock = await startMockEbird();
  const provider = new EbirdClient(makeConfig(mock.apiBaseUrl, overrides), dependencies);
  const server = createEbirdServer(provider);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const mcp = new Client({ name: "ebird-mcp-tests", version: "0.0.0" });
  await mcp.connect(clientTransport);
  return {
    mock,
    mcp,
    provider,
    async close() {
      await mcp.close();
      await server.close();
      await mock.close();
    },
  };
}

function textOf(result: CallToolResult): string {
  for (const item of result.content) {
    if (item.type === "text") return item.text;
  }
  throw new Error("tool result did not contain text");
}

test("lists the complete 25-tool read-only surface with no credential inputs", async (t) => {
  const h = await startHarness();
  t.after(() => h.close());

  const { tools } = await h.mcp.listTools();
  assert.equal(tools.length, 25);
  assert.equal(new Set(tools.map((tool) => tool.name)).size, 25);

  const expected = [
    "ebird_recent_observations",
    "ebird_recent_notable_observations",
    "ebird_species_recent_observations",
    "ebird_nearby_observations",
    "ebird_nearby_species_observations",
    "ebird_nearest_species_observations",
    "ebird_nearby_notable_observations",
    "ebird_historic_observations",
    "ebird_top_contributors",
    "ebird_recent_checklists",
    "ebird_checklists_on_date",
    "ebird_regional_stats",
    "ebird_region_species_list",
    "ebird_checklist_details",
    "ebird_adjacent_regions",
    "ebird_hotspots_in_region",
    "ebird_nearby_hotspots",
    "ebird_hotspot_info",
    "ebird_taxonomy",
    "ebird_taxonomic_forms",
    "ebird_taxa_locales",
    "ebird_taxonomy_versions",
    "ebird_taxonomic_groups",
    "ebird_region_info",
    "ebird_subregions",
  ];
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [...expected].sort());

  for (const tool of tools) {
    assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} must be read-only`);
    assert.equal(tool.annotations?.destructiveHint, false, `${tool.name} must not be destructive`);
    assert.equal(tool.annotations?.openWorldHint, true, `${tool.name} is an external API tool`);
    assert.ok(tool.description && tool.description.length > 30, `${tool.name} needs useful guidance`);
    assert.equal(tool.inputSchema.type, "object");
    const propertyNames = Object.keys(tool.inputSchema.properties ?? {});
    for (const property of propertyNames) {
      assert.doesNotMatch(property, /api[_-]?key|secret|password|token/i, `${tool.name} exposes a credential field`);
    }
  }

  const historic = tools.find((tool) => tool.name === "ebird_historic_observations");
  assert.deepEqual([...(historic?.inputSchema.required ?? [])].sort(), ["day", "month", "regionCode", "year"]);
});

interface EndpointCase {
  name: string;
  args: Record<string, unknown>;
  path: string;
  query: Record<string, string>;
  acceptLanguage?: string;
}

const endpointCases: EndpointCase[] = [
  {
    name: "ebird_recent_observations",
    args: { regionCode: "US-NY", back: 7, cat: "species", hotspot: true, includeProvisional: true, maxResults: 5, sppLocale: "es" },
    path: "/v2/data/obs/US-NY/recent",
    query: { back: "7", cat: "species", hotspot: "true", includeProvisional: "true", maxResults: "5", sppLocale: "es" },
  },
  {
    name: "ebird_recent_notable_observations",
    args: { regionCode: "US-NY", back: 3, detail: "full", hotspot: true, maxResults: 4, sppLocale: "es" },
    path: "/v2/data/obs/US-NY/recent/notable",
    query: { back: "3", detail: "full", hotspot: "true", maxResults: "4", sppLocale: "es" },
  },
  {
    name: "ebird_species_recent_observations",
    args: { regionCode: "US-NY", speciesCode: "barswa", back: 2, hotspot: true, includeProvisional: true, maxResults: 6, sppLocale: "es" },
    path: "/v2/data/obs/US-NY/recent/barswa",
    query: { back: "2", hotspot: "true", includeProvisional: "true", maxResults: "6", sppLocale: "es" },
  },
  {
    name: "ebird_nearby_observations",
    args: { lat: 42.46, lng: -76.5, back: 4, cat: "species", dist: 12.5, hotspot: true, includeProvisional: true, maxResults: 7, sort: "species", sppLocale: "es" },
    path: "/v2/data/obs/geo/recent",
    query: { lat: "42.46", lng: "-76.5", back: "4", cat: "species", dist: "12.5", hotspot: "true", includeProvisional: "true", maxResults: "7", sort: "species", sppLocale: "es" },
  },
  {
    name: "ebird_nearby_species_observations",
    args: { speciesCode: "barswa", lat: 42.46, lng: -76.5, back: 4, dist: 15, hotspot: true, includeProvisional: true, maxResults: 8, sppLocale: "es" },
    path: "/v2/data/obs/geo/recent/barswa",
    query: { lat: "42.46", lng: "-76.5", back: "4", dist: "15", hotspot: "true", includeProvisional: "true", maxResults: "8", sppLocale: "es" },
  },
  {
    name: "ebird_nearest_species_observations",
    args: { speciesCode: "barswa", lat: 42.46, lng: -76.5, back: 4, hotspot: true, includeProvisional: true, maxResults: 9, sppLocale: "es", dist: 20 },
    path: "/v2/data/nearest/geo/recent/barswa",
    query: { lat: "42.46", lng: "-76.5", back: "4", hotspot: "true", includeProvisional: "true", maxResults: "9", sppLocale: "es", dist: "20" },
  },
  {
    name: "ebird_nearby_notable_observations",
    args: { lat: 42.46, lng: -76.5, back: 4, detail: "full", dist: 11, hotspot: true, maxResults: 10, sppLocale: "es" },
    path: "/v2/data/obs/geo/recent/notable",
    query: { lat: "42.46", lng: "-76.5", back: "4", detail: "full", dist: "11", hotspot: "true", maxResults: "10", sppLocale: "es" },
  },
  {
    name: "ebird_historic_observations",
    args: { regionCode: "US-NY", year: 2024, month: 2, day: 29, cat: "species", detail: "full", hotspot: true, includeProvisional: true, maxResults: 11, rank: "create", sppLocale: "es" },
    path: "/v2/data/obs/US-NY/historic/2024/2/29",
    query: { cat: "species", detail: "full", hotspot: "true", includeProvisional: "true", maxResults: "11", rank: "create", sppLocale: "es" },
  },
  {
    name: "ebird_top_contributors",
    args: { regionCode: "US-NY", year: 2024, month: 2, day: 29, rankedBy: "cl", maxResults: 12 },
    path: "/v2/product/top100/US-NY/2024/2/29",
    query: { rankedBy: "cl", maxResults: "12" },
  },
  {
    name: "ebird_recent_checklists",
    args: { regionCode: "US-NY", maxResults: 13 },
    path: "/v2/product/lists/US-NY",
    query: { maxResults: "13" },
  },
  {
    name: "ebird_checklists_on_date",
    args: { regionCode: "US-NY", year: 2024, month: 2, day: 29, sortKey: "creation_dt", maxResults: 14 },
    path: "/v2/product/lists/US-NY/2024/2/29",
    query: { sortKey: "creation_dt", maxResults: "14" },
  },
  {
    name: "ebird_regional_stats",
    args: { regionCode: "US-NY", year: 2024, month: 2, day: 29 },
    path: "/v2/product/stats/US-NY/2024/2/29",
    query: {},
  },
  {
    name: "ebird_region_species_list",
    args: { regionCode: "US-NY" },
    path: "/v2/product/spplist/US-NY",
    query: {},
  },
  {
    name: "ebird_checklist_details",
    args: { subId: "S12345678" },
    path: "/v2/product/checklist/view/S12345678",
    query: {},
  },
  {
    name: "ebird_adjacent_regions",
    args: { regionCode: "US-NY" },
    path: "/v2/ref/adjacent/US-NY",
    query: {},
  },
  {
    name: "ebird_hotspots_in_region",
    args: { regionCode: "US-NY", back: 5 },
    path: "/v2/ref/hotspot/US-NY",
    query: { back: "5", fmt: "json" },
  },
  {
    name: "ebird_nearby_hotspots",
    args: { lat: 42.46, lng: -76.5, back: 6, dist: 21 },
    path: "/v2/ref/hotspot/geo",
    query: { lat: "42.46", lng: "-76.5", back: "6", dist: "21", fmt: "json" },
  },
  {
    name: "ebird_hotspot_info",
    args: { locId: "L99381" },
    path: "/v2/ref/hotspot/info/L99381",
    query: {},
  },
  {
    name: "ebird_taxonomy",
    args: { cat: "species", locale: "es", speciesCodes: ["barswa", "cangoo"], version: "2017.0" },
    path: "/v2/ref/taxonomy/ebird",
    query: { cat: "species", fmt: "json", locale: "es", species: "barswa,cangoo", version: "2017.0" },
  },
  {
    name: "ebird_taxonomic_forms",
    args: { speciesCode: "barswa" },
    path: "/v2/ref/taxon/forms/barswa",
    query: {},
  },
  {
    name: "ebird_taxa_locales",
    args: { acceptLanguage: "es" },
    path: "/v2/ref/taxa-locales/ebird",
    query: {},
    acceptLanguage: "es",
  },
  {
    name: "ebird_taxonomy_versions",
    args: {},
    path: "/v2/ref/taxonomy/versions",
    query: {},
  },
  {
    name: "ebird_taxonomic_groups",
    args: { speciesGrouping: "merlin", groupNameLocale: "es" },
    path: "/v2/ref/sppgroup/merlin",
    query: { groupNameLocale: "es" },
  },
  {
    name: "ebird_region_info",
    args: { regionCode: "US-NY-053", regionNameFormat: "revdetailed", delim: " | " },
    path: "/v2/ref/region/info/US-NY-053",
    query: { regionNameFormat: "revdetailed", delim: " | " },
  },
  {
    name: "ebird_subregions",
    args: { regionType: "country", parentRegionCode: "world" },
    path: "/v2/ref/region/list/country/world",
    query: { fmt: "json" },
  },
];

test("all 25 tools map to the documented paths, query names, JSON format, and auth header", async (t) => {
  const h = await startHarness();
  t.after(() => h.close());

  for (const endpoint of endpointCases) {
    h.mock.requests.length = 0;
    h.mock.setHandler((_request, response) => sendJson(response, 200, []));

    const result = (await h.mcp.callTool({ name: endpoint.name, arguments: endpoint.args })) as CallToolResult;
    assert.notEqual(result.isError, true, `${endpoint.name} should succeed`);
    const text = textOf(result);
    assert.deepEqual(JSON.parse(text), [], `${endpoint.name} should pass through JSON data`);

    assert.equal(h.mock.requests.length, 1, `${endpoint.name} should make exactly one upstream request`);
    const request = h.mock.requests[0]!;
    assert.equal(request.method, "GET");
    assert.equal(request.path, endpoint.path, `${endpoint.name} path mismatch`);
    assert.deepEqual(Object.fromEntries(request.url.searchParams.entries()), endpoint.query, `${endpoint.name} query mismatch`);
    assert.equal(request.headers["x-ebirdapitoken"], SYNTHETIC_KEY);
    assert.equal(request.headers.accept, "application/json");
    assert.equal(request.url.href.includes(SYNTHETIC_KEY), false);
    if (endpoint.acceptLanguage === undefined) {
      // Node's built-in fetch may add its own wildcard Accept-Language header.
      // The server must not set a language for these calls.
      const language = request.headers["accept-language"];
      assert.ok(
        language === undefined || language === "*",
        `${endpoint.name} should not send an explicit language header (got ${String(language)})`,
      );
    } else {
      assert.equal(request.headers["accept-language"], endpoint.acceptLanguage);
    }
  }
});

test("observation defaults stay inside the eBird limit and bound MCP output to 100", async (t) => {
  const h = await startHarness();
  t.after(() => h.close());

  const result = (await h.mcp.callTool({
    name: "ebird_recent_observations",
    arguments: { regionCode: "US-NY" },
  })) as CallToolResult;
  assert.notEqual(result.isError, true);
  const request = h.mock.requests[0]!;
  assert.deepEqual(Object.fromEntries(request.url.searchParams.entries()), { maxResults: "100" });
});

test("tool errors are flagged, explain auth failures, and never echo the API key", async (t) => {
  const secretValue = "synthetic-sensitive-key-for-tests";
  const h = await startHarness({ apiKey: secretValue });
  t.after(() => h.close());

  h.mock.setHandler((_request, response) => {
    response.writeHead(403);
    response.end();
  });
  const authFailure = (await h.mcp.callTool({
    name: "ebird_recent_observations",
    arguments: { regionCode: "US-NY" },
  })) as CallToolResult;
  assert.equal(authFailure.isError, true);
  const authText = textOf(authFailure);
  assert.match(authText, /rejected the API credentials \(HTTP 403\)/);
  assert.match(authText, /EBIRD_API_KEY/);
  assert.equal(authText.includes(secretValue), false);
  assert.equal(h.mock.requests.length, 1);

  h.mock.requests.length = 0;
  h.mock.setHandler((_request, response) =>
    sendJson(response, 400, { message: `<b>bad region ${secretValue}</b>` }),
  );
  const badRequest = (await h.mcp.callTool({
    name: "ebird_recent_observations",
    arguments: { regionCode: "US-NY" },
  })) as CallToolResult;
  assert.equal(badRequest.isError, true);
  const detailText = textOf(badRequest);
  assert.match(detailText, /Upstream detail: bad region \[redacted\]/);
  assert.equal(detailText.includes(secretValue), false);
  assert.equal(detailText.includes("<b>"), false);
});

test("Zod validation rejects impossible dates, bad coordinates, and unsafe identifiers before fetch", async (t) => {
  const h = await startHarness();
  t.after(() => h.close());

  const cases: Array<{ name: string; arguments: Record<string, unknown>; expected: RegExp }> = [
    {
      name: "ebird_historic_observations",
      arguments: { regionCode: "US-NY", year: 2023, month: 2, day: 29 },
      expected: /real calendar date/,
    },
    {
      name: "ebird_nearby_observations",
      arguments: { lat: 91, lng: 0 },
      expected: /<=90/,
    },
    {
      name: "ebird_recent_observations",
      arguments: { regionCode: "../secret" },
      expected: /Use an eBird code/,
    },
    {
      name: "ebird_recent_observations",
      arguments: { regionCode: "US-NY", maxResults: 10001 },
      expected: /<=10000/,
    },
  ];

  for (const entry of cases) {
    const result = (await h.mcp.callTool({ name: entry.name, arguments: entry.arguments })) as CallToolResult;
    assert.equal(result.isError, true, `${entry.name} should reject invalid input`);
    assert.match(textOf(result), entry.expected);
  }
  assert.equal(h.mock.requests.length, 0, "invalid arguments must never reach eBird");
});

test("all tool calls share one client-side limiter in the server process", async (t) => {
  const h = await startHarness({
    limiter: { requestsPerMinute: 600, burst: 1, maxConcurrent: 1, maxQueue: 10 },
  });
  t.after(() => h.close());

  const first = (await h.mcp.callTool({
    name: "ebird_recent_observations",
    arguments: { regionCode: "US-NY" },
  })) as CallToolResult;
  assert.notEqual(first.isError, true);
  const second = (await h.mcp.callTool({
    name: "ebird_taxonomy",
    arguments: { speciesCodes: ["barswa"] },
  })) as CallToolResult;
  assert.notEqual(second.isError, true);

  assert.equal(h.mock.requests.length, 2);
  const gap = h.mock.requests[1]!.receivedAt - h.mock.requests[0]!.receivedAt;
  assert.ok(gap >= 70, `expected about one 100 ms token interval between different tools, got ${gap} ms`);
});

test("structured non-array data passes through unchanged", async (t) => {
  const h = await startHarness();
  t.after(() => h.close());
  const payload = {
    locId: "L99381",
    name: "Fixture Hotspot",
    latitude: 42.4613413,
    longitude: -76.5054578,
    countryCode: "US",
  };
  h.mock.setHandler((_request, response) => sendJson(response, 200, payload));

  const result = (await h.mcp.callTool({
    name: "ebird_hotspot_info",
    arguments: { locId: "L99381" },
  })) as CallToolResult;
  assert.notEqual(result.isError, true);
  assert.deepEqual(JSON.parse(textOf(result)), payload);
});
