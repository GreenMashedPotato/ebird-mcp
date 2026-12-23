import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AnySchema, SchemaOutput } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { EbirdClient, QueryRecord, QueryValue } from "./ebird-client.js";
import { EbirdError, formatToolError } from "./errors.js";
import {
  backSchema,
  categorySchema,
  daySchema,
  detailSchema,
  hotspotSchema,
  identifierSchema,
  includeProvisionalSchema,
  latitudeSchema,
  localeSchema,
  longitudeSchema,
  observationLimitSchema,
  simpleChecklistLimitSchema,
  speciesCodeSchema,
  sppLocaleSchema,
  withCalendarDate,
} from "./schemas.js";

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

const regionCode = (description: string) => identifierSchema.describe(description);
const speciesCode = speciesCodeSchema;
const lat = latitudeSchema;
const lng = longitudeSchema;

function compact(values: Record<string, QueryValue>): QueryRecord {
  const result: QueryRecord = {};
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

interface ToolContext {
  signal: AbortSignal;
}

function addReadOnlyTool<Schema extends AnySchema>(
  server: McpServer,
  name: string,
  title: string,
  description: string,
  inputSchema: Schema,
  handler: (args: SchemaOutput<Schema>, context: ToolContext) => Promise<unknown>,
): void {
  // The SDK's generic overload inference does not preserve a generic schema's
  // output type here. Keep the public contract checked with this narrow cast;
  // runtime registration still goes through McpServer.registerTool unchanged.
  type RegisterTool = (
    toolName: string,
    config: {
      title: string;
      description: string;
      inputSchema: Schema;
      annotations: typeof READ_ONLY_ANNOTATIONS;
    },
    callback: (
      args: SchemaOutput<Schema>,
      extra: { signal: AbortSignal },
    ) => Promise<CallToolResult>,
  ) => unknown;

  const register = server.registerTool.bind(server) as unknown as RegisterTool;
  register(
    name,
    {
      title,
      description,
      inputSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args, extra) => {
      try {
        const data = await handler(args, { signal: extra.signal });
        return {
          content: [{ type: "text", text: JSON.stringify(data ?? null, null, 2) }],
        };
      } catch (error) {
        if (!(error instanceof EbirdError)) {
          console.error(
            `[ebird-mcp] ${name} failed unexpectedly (${error instanceof Error ? error.name : "UnknownError"}).`,
          );
        }
        return {
          isError: true,
          content: [{ type: "text", text: formatToolError(error) }],
        };
      }
    },
  );
}

/** Register the 25 read-only tools corresponding to the documented eBird API 2.0 endpoints. */
export function registerTools(server: McpServer, client: EbirdClient): void {
  // ── Observations ────────────────────────────────────────────────────────────

  addReadOnlyTool(
    server,
    "ebird_recent_observations",
    "Recent observations in a region",
    "Get recent bird observations (up to 30 days old) for an eBird country, state, county, or location. Returns the most recent observation per species. Use ebird_taxonomy to find species codes; use ebird_nearby_observations for a coordinate radius.",
    z.object({
      regionCode: regionCode("Country, subnational1, subnational2, or location code, such as US, US-NY, US-NY-053, or L99381."),
      back: backSchema,
      cat: categorySchema.optional(),
      hotspot: hotspotSchema,
      includeProvisional: includeProvisionalSchema,
      maxResults: observationLimitSchema(10_000, 100),
      sppLocale: sppLocaleSchema,
    }),
    async (args, { signal }) =>
      client.get(
        ["data", "obs", args.regionCode, "recent"],
        compact({
          back: args.back,
          cat: args.cat,
          hotspot: args.hotspot,
          includeProvisional: args.includeProvisional,
          maxResults: args.maxResults,
          sppLocale: args.sppLocale,
        }),
        { signal },
      ),
  );

  addReadOnlyTool(
    server,
    "ebird_recent_notable_observations",
    "Recent notable observations in a region",
    "Get recent notable/rare or otherwise unusual bird observations (up to 30 days old) in an eBird region or location. Notable status is determined by eBird reviewers.",
    z.object({
      regionCode: regionCode("Country, subnational1, subnational2, or location code, such as US-NY or L99381."),
      back: backSchema,
      detail: detailSchema,
      hotspot: hotspotSchema,
      maxResults: observationLimitSchema(10_000, 100),
      sppLocale: sppLocaleSchema,
    }),
    async (args, { signal }) =>
      client.get(
        ["data", "obs", args.regionCode, "recent", "notable"],
        compact({
          back: args.back,
          detail: args.detail,
          hotspot: args.hotspot,
          maxResults: args.maxResults,
          sppLocale: args.sppLocale,
        }),
        { signal },
      ),
  );

  addReadOnlyTool(
    server,
    "ebird_species_recent_observations",
    "Recent observations of a species in a region",
    "Get recent observations (up to 30 days old) of one species in an eBird region or location. Returns the most recent observation from each location. Find the species code with ebird_taxonomy first.",
    z.object({
      regionCode: regionCode("Country, subnational1, subnational2, or location code, such as US-NY or L99381."),
      speciesCode,
      back: backSchema,
      hotspot: hotspotSchema,
      includeProvisional: includeProvisionalSchema,
      maxResults: observationLimitSchema(10_000, 100),
      sppLocale: sppLocaleSchema,
    }),
    async (args, { signal }) =>
      client.get(
        ["data", "obs", args.regionCode, "recent", args.speciesCode],
        compact({
          back: args.back,
          hotspot: args.hotspot,
          includeProvisional: args.includeProvisional,
          maxResults: args.maxResults,
          sppLocale: args.sppLocale,
        }),
        { signal },
      ),
  );

  addReadOnlyTool(
    server,
    "ebird_nearby_observations",
    "Recent nearby observations",
    "Get recent bird observations within a radius of up to 50 km of a latitude/longitude. Returns the most recent observation per species.",
    z.object({
      lat,
      lng,
      back: backSchema,
      cat: categorySchema.optional(),
      dist: z.number().min(0).max(50).optional().describe("Search radius in kilometers, 0–50. eBird defaults to 25."),
      hotspot: hotspotSchema,
      includeProvisional: includeProvisionalSchema,
      maxResults: observationLimitSchema(10_000, 100),
      sort: z.enum(["date", "species"]).optional().describe("Sort by most recent date (default) or taxonomy."),
      sppLocale: sppLocaleSchema,
    }),
    async (args, { signal }) =>
      client.get(
        ["data", "obs", "geo", "recent"],
        compact({
          lat: args.lat,
          lng: args.lng,
          back: args.back,
          cat: args.cat,
          dist: args.dist,
          hotspot: args.hotspot,
          includeProvisional: args.includeProvisional,
          maxResults: args.maxResults,
          sort: args.sort,
          sppLocale: args.sppLocale,
        }),
        { signal },
      ),
  );

  addReadOnlyTool(
    server,
    "ebird_nearby_species_observations",
    "Recent nearby observations of a species",
    "Get recent observations of one species within a radius of up to 50 km of a latitude/longitude. Returns the most recent observation from each location.",
    z.object({
      speciesCode,
      lat,
      lng,
      back: backSchema,
      dist: z.number().min(0).max(50).optional().describe("Search radius in kilometers, 0–50. eBird defaults to 25."),
      hotspot: hotspotSchema,
      includeProvisional: includeProvisionalSchema,
      maxResults: observationLimitSchema(10_000, 100),
      sppLocale: sppLocaleSchema,
    }),
    async (args, { signal }) =>
      client.get(
        ["data", "obs", "geo", "recent", args.speciesCode],
        compact({
          lat: args.lat,
          lng: args.lng,
          back: args.back,
          dist: args.dist,
          hotspot: args.hotspot,
          includeProvisional: args.includeProvisional,
          maxResults: args.maxResults,
          sppLocale: args.sppLocale,
        }),
        { signal },
      ),
  );

  addReadOnlyTool(
    server,
    "ebird_nearest_species_observations",
    "Nearest recent observations of a species",
    "Find the nearest locations where one species has been seen recently, starting from a latitude/longitude. Optionally restrict the search to a radius of up to 50 km.",
    z.object({
      speciesCode,
      lat,
      lng,
      back: backSchema,
      hotspot: hotspotSchema,
      includeProvisional: includeProvisionalSchema,
      maxResults: observationLimitSchema(3_000, 100),
      sppLocale: sppLocaleSchema,
      dist: z.number().min(0).max(50).optional().describe("Optional maximum distance in kilometers, 0–50. By default eBird does not apply a distance filter."),
    }),
    async (args, { signal }) =>
      client.get(
        ["data", "nearest", "geo", "recent", args.speciesCode],
        compact({
          lat: args.lat,
          lng: args.lng,
          back: args.back,
          hotspot: args.hotspot,
          includeProvisional: args.includeProvisional,
          maxResults: args.maxResults,
          sppLocale: args.sppLocale,
          dist: args.dist,
        }),
        { signal },
      ),
  );

  addReadOnlyTool(
    server,
    "ebird_nearby_notable_observations",
    "Recent nearby notable observations",
    "Get recent notable/rare observations within a radius of up to 50 km of a latitude/longitude. Notable status is determined by eBird reviewers.",
    z.object({
      lat,
      lng,
      back: backSchema,
      detail: detailSchema,
      dist: z.number().min(0).max(50).optional().describe("Search radius in kilometers, 0–50. eBird defaults to 25."),
      hotspot: hotspotSchema,
      maxResults: observationLimitSchema(10_000, 100),
      sppLocale: sppLocaleSchema,
    }),
    async (args, { signal }) =>
      client.get(
        ["data", "obs", "geo", "recent", "notable"],
        compact({
          lat: args.lat,
          lng: args.lng,
          back: args.back,
          detail: args.detail,
          dist: args.dist,
          hotspot: args.hotspot,
          maxResults: args.maxResults,
          sppLocale: args.sppLocale,
        }),
        { signal },
      ),
  );

  addReadOnlyTool(
    server,
    "ebird_historic_observations",
    "Historic observations on a date",
    "Get taxa seen in an eBird region or location on a specific date. The rank parameter selects the latest observation of the day or the first one added. eBird may cache historic responses for 30 minutes.",
    withCalendarDate({
      regionCode: regionCode("Country, subnational1, subnational2, or location code, such as US-NY or L99381."),
      cat: categorySchema.optional(),
      detail: detailSchema,
      hotspot: hotspotSchema,
      includeProvisional: includeProvisionalSchema,
      maxResults: observationLimitSchema(10_000, 100),
      rank: z.enum(["mrec", "create"]).optional().describe("mrec = latest observation of the day (default); create = first added."),
      sppLocale: sppLocaleSchema,
    }),
    async (args, { signal }) =>
      client.get(
        ["data", "obs", args.regionCode, "historic", String(args.year), String(args.month), String(args.day)],
        compact({
          cat: args.cat,
          detail: args.detail,
          hotspot: args.hotspot,
          includeProvisional: args.includeProvisional,
          maxResults: args.maxResults,
          rank: args.rank,
          sppLocale: args.sppLocale,
        }),
        { signal },
      ),
  );

  // ── Products ────────────────────────────────────────────────────────────────

  addReadOnlyTool(
    server,
    "ebird_top_contributors",
    "Top 100 contributors for a date",
    "Get the top 100 eBird contributors for a country, subnational1 region, or location on a date, ranked by species count or complete-checklist count. eBird updates results every 15 minutes.",
    withCalendarDate({
      regionCode: regionCode("Country, subnational1, or location code, such as US-NY or L99381."),
      rankedBy: z.enum(["spp", "cl"]).optional().describe("Rank by species seen (spp, default) or complete checklists (cl)."),
      maxResults: z.number().int().min(1).max(100).default(100).describe("Maximum number of contributors, 1–100."),
    }),
    async (args, { signal }) =>
      client.get(
        ["product", "top100", args.regionCode, String(args.year), String(args.month), String(args.day)],
        compact({ rankedBy: args.rankedBy, maxResults: args.maxResults }),
        { signal },
      ),
  );

  addReadOnlyTool(
    server,
    "ebird_recent_checklists",
    "Recent checklists for a region",
    "Get information about the most recently submitted eBird checklists for a region. Viewing individual checklists is supported, but downloading them in bulk is not permitted.",
    z.object({
      regionCode: regionCode("Country, subnational1, subnational2, or location code, such as US-NY or US-NY-053."),
      maxResults: simpleChecklistLimitSchema,
    }),
    async (args, { signal }) =>
      client.get(["product", "lists", args.regionCode], compact({ maxResults: args.maxResults }), { signal }),
  );

  addReadOnlyTool(
    server,
    "ebird_checklists_on_date",
    "Checklists submitted on a date",
    "Get information about eBird checklists submitted on a specific date for a region or location, sorted by observation date or submission time.",
    withCalendarDate({
      regionCode: regionCode("Country, subnational1, subnational2, or location code, such as US-NY or US-NY-053."),
      sortKey: z.enum(["obs_dt", "creation_dt"]).optional().describe("Sort by observation date (default) or submission date."),
      maxResults: simpleChecklistLimitSchema,
    }),
    async (args, { signal }) =>
      client.get(
        ["product", "lists", args.regionCode, String(args.year), String(args.month), String(args.day)],
        compact({ sortKey: args.sortKey, maxResults: args.maxResults }),
        { signal },
      ),
  );

  addReadOnlyTool(
    server,
    "ebird_regional_stats",
    "Regional eBird statistics for a date",
    "Get the number of checklists submitted, species seen, and contributors on a specific date for a country or region. eBird updates these statistics every 15 minutes.",
    withCalendarDate({
      regionCode: regionCode("Country, subnational1, subnational2, or location code, such as US-NY or US-NY-053."),
    }),
    async (args, { signal }) =>
      client.get(
        ["product", "stats", args.regionCode, String(args.year), String(args.month), String(args.day)],
        {},
        { signal },
      ),
  );

  addReadOnlyTool(
    server,
    "ebird_region_species_list",
    "Species ever seen in a region",
    "Get the species codes ever recorded in an eBird region (a location, USFWS region, subnational2, subnational1, country, or custom region), in taxonomic order. Species taxa only; find names with ebird_taxonomy.",
    z.object({
      regionCode: regionCode("Any eBird location, region, or custom region code, such as US-NY, US-NY-053, or L99381."),
    }),
    async (args, { signal }) => client.get(["product", "spplist", args.regionCode], {}, { signal }),
  );

  addReadOnlyTool(
    server,
    "ebird_checklist_details",
    "View an eBird checklist",
    "Get the details and observations of one checklist by its subId. Use for occasional, individual lookups only; do not use this tool to download checklists in bulk. Bulk harvesting may result in an eBird ban.",
    z.object({
      subId: regionCode("Checklist identifier beginning with S, for example S29893687."),
    }),
    async (args, { signal }) =>
      client.get(["product", "checklist", "view", args.subId], {}, { signal }),
  );

  // ── Hotspots and geography ──────────────────────────────────────────────────

  addReadOnlyTool(
    server,
    "ebird_adjacent_regions",
    "Adjacent eBird regions",
    "Get the countries or regions that share a border with an eBird region. Subnational2 adjacency is supported only in the United States, New Zealand, and Mexico.",
    z.object({
      regionCode: regionCode("Country, subnational1, or subnational2 code, such as US-NY or US-NY-053."),
    }),
    async (args, { signal }) => client.get(["ref", "adjacent", args.regionCode], {}, { signal }),
  );

  addReadOnlyTool(
    server,
    "ebird_hotspots_in_region",
    "Birding hotspots in a region",
    "Get eBird birding hotspots in a country, state, county, or region, optionally only those visited during the last few days. Always returns JSON.",
    z.object({
      regionCode: regionCode("Country, subnational1, or subnational2 code, such as US-NY or US-NY-053."),
      back: backSchema.describe("Only include hotspots visited within this many days, 1–30."),
    }),
    async (args, { signal }) =>
      client.get(["ref", "hotspot", args.regionCode], compact({ back: args.back, fmt: "json" }), { signal }),
  );

  addReadOnlyTool(
    server,
    "ebird_nearby_hotspots",
    "Nearby birding hotspots",
    "Get eBird birding hotspots near a latitude/longitude. Always returns JSON. Set dist to widen or narrow the search radius.",
    z.object({
      lat,
      lng,
      back: backSchema.describe("Only include hotspots visited within this many days, 1–30."),
      dist: z.number().min(0).max(500).optional().describe("Search radius in kilometers, 0–500. eBird defaults to 25."),
    }),
    async (args, { signal }) =>
      client.get(
        ["ref", "hotspot", "geo"],
        compact({ lat: args.lat, lng: args.lng, back: args.back, dist: args.dist, fmt: "json" }),
        { signal },
      ),
  );

  addReadOnlyTool(
    server,
    "ebird_hotspot_info",
    "Birding hotspot details",
    "Get location and descriptive information for one eBird hotspot. This endpoint only works for valid public hotspots; private or invalid locations return HTTP 410.",
    z.object({
      locId: regionCode("Hotspot location code, such as L99381."),
    }),
    async (args, { signal }) =>
      client.get(["ref", "hotspot", "info", args.locId], {}, { signal }),
  );

  // ── Taxonomy and regions ────────────────────────────────────────────────────

  addReadOnlyTool(
    server,
    "ebird_taxonomy",
    "eBird taxonomy",
    "Get the eBird taxonomy: species codes, common and scientific names, categories, and family information. Filter by species codes, category, locale, or taxonomy version. Omit speciesCodes for the full taxonomy. Always returns JSON.",
    z.object({
      cat: categorySchema.optional(),
      locale: localeSchema.optional().describe("Language for common names. eBird defaults to en."),
      speciesCodes: z
        .array(speciesCodeSchema)
        .min(1)
        .max(200)
        .optional()
        .describe("Only return these species codes; e.g. ['barswa','cangoo']."),
      version: z
        .union([
          z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9_.-]+$/),
          z.number().finite(),
        ])
        .optional()
        .describe("A specific taxonomy version such as '2017.0' or '1.55'. See ebird_taxonomy_versions."),
    }),
    async (args, { signal }) =>
      client.get(
        ["ref", "taxonomy", "ebird"],
        compact({
          cat: args.cat,
          fmt: "json",
          locale: args.locale,
          species: args.speciesCodes?.join(","),
          version: args.version === undefined ? undefined : String(args.version),
        }),
        { signal },
      ),
  );

  addReadOnlyTool(
    server,
    "ebird_taxonomic_forms",
    "Taxonomic forms for a species",
    "Get the subspecies and other taxonomic forms recognised for one eBird species. The returned list includes the species code that was passed in.",
    z.object({ speciesCode }),
    async (args, { signal }) =>
      client.get(["ref", "taxon", "forms", args.speciesCode], {}, { signal }),
  );

  addReadOnlyTool(
    server,
    "ebird_taxa_locales",
    "Supported eBird locale codes",
    "List supported eBird locale codes and names for species common names, with the last time they were updated. Other fields in this endpoint are explicitly not finalised by eBird.",
    z.object({
      acceptLanguage: localeSchema
        .optional()
        .describe("Language for translated locale names via Accept-Language header. eBird defaults to en."),
    }),
    async (args, { signal }) =>
      client.get(["ref", "taxa-locales", "ebird"], {}, { signal, acceptLanguage: args.acceptLanguage ?? "en" }),
  );

  addReadOnlyTool(
    server,
    "ebird_taxonomy_versions",
    "Available eBird taxonomy versions",
    "List all available eBird taxonomy versions and indicate which one is the latest.",
    z.object({}),
    async (_args, { signal }) => client.get(["ref", "taxonomy", "versions"], {}, { signal }),
  );

  addReadOnlyTool(
    server,
    "ebird_taxonomic_groups",
    "eBird species groups",
    "Get species groups such as terns or finches, in either eBird taxonomic order or Merlin's grouping order.",
    z.object({
      speciesGrouping: z.enum(["merlin", "ebird"]).describe("Order to use: 'merlin' puts similar birds together; 'ebird' follows taxonomy."),
      groupNameLocale: localeSchema.optional().describe("Locale for group names, for example en, es, or zh. eBird defaults to en."),
    }),
    async (args, { signal }) =>
      client.get(
        ["ref", "sppgroup", args.speciesGrouping],
        compact({ groupNameLocale: args.groupNameLocale }),
        { signal },
      ),
  );

  addReadOnlyTool(
    server,
    "ebird_region_info",
    "eBird region information",
    "Get the display name and geographic bounds covered by an eBird major region, country, state, county, or location code.",
    z.object({
      regionCode: regionCode("eBird region or location code, such as US-NY-053 or L99381."),
      regionNameFormat: z
        .enum(["detailed", "detailednoqual", "full", "namequal", "nameonly", "revdetailed"])
        .optional()
        .describe("How to format the region name. eBird defaults to full."),
      delim: z.string().max(16).optional().describe("Characters used to separate name elements. eBird defaults to ', '."),
    }),
    async (args, { signal }) =>
      client.get(
        ["ref", "region", "info", args.regionCode],
        compact({ regionNameFormat: args.regionNameFormat, delim: args.delim }),
        { signal },
      ),
  );

  addReadOnlyTool(
    server,
    "ebird_subregions",
    "Subregions of an eBird region",
    "List the eBird subregions of a given type inside a parent region. Use parentRegionCode 'world' with regionType 'country' to list countries. Always returns JSON.",
    z.object({
      regionType: z.enum(["country", "subnational1", "subnational2"]).describe("Type of subregion to list."),
      parentRegionCode: regionCode("Parent country or subnational1 code, or 'world' when listing country regions."),
    }),
    async (args, { signal }) =>
      client.get(
        ["ref", "region", "list", args.regionType, args.parentRegionCode],
        compact({ fmt: "json" }),
        { signal },
      ),
  );
}
