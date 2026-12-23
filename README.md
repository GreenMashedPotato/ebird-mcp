# eBird MCP

A read-only [Model Context Protocol](https://modelcontextprotocol.io) server for the
[eBird API 2.0](https://documenter.getpostman.com/view/664302/S1ENwy59). It exposes
the documented observation, checklist, hotspot, taxonomy, and region endpoints to
MCP-capable assistants, with conservative client-side throttling so one assistant
cannot flood eBird with requests.

- **25 tools, all read-only GET operations.** No eBird writes exist in API 2.0 and none are invented here.
- **Process-wide rate limiting.** Token bucket, concurrency cap, bounded queue, shared cooldown, and retry handling for 429/5xx.
- **Secrets stay out of prompts, URLs, and logs.** The key is read from `EBIRD_API_KEY` and sent only in the `x-ebirdapitoken` header.
- **Privacy guard included.** `npm run privacy:check` scans pending content and new commits for stray emails, secrets, local user paths, and unsafe Git identity.
- **MIT licensed.** See [License](#license) and [LICENSE](LICENSE).

See [docs/PLAN.md](docs/PLAN.md) for the API audit, design rationale, scope boundaries, and release gates.

## Requirements

- Node.js **20.19 or newer** (developed and tested on Node 26).
- An eBird API key for the data endpoints. Learn [how to get one](#how-to-get-an-ebird-api-key).
- An MCP client that can launch a local stdio server.

No real key is needed to build, run the test suite, or call the public taxonomy
reference endpoint. Keep the checked-in placeholder as a placeholder.

## How to get an eBird API key

Request your own key through eBird's official key request page:
**[https://ebird.org/api/keygen](https://ebird.org/api/keygen)**.

1. Open the [eBird API key request page](https://ebird.org/api/keygen). The page
   requires an eBird sign-in; create a free eBird account first if you do not have one.
2. Complete the API key request form shown after signing in and follow eBird's
   instructions. The key is tied to your eBird account.
3. Put the key in your local, ignored `.env` file in place of
   `your_ebird_api_key_here`, or pass it through the `EBIRD_API_KEY` environment
   variable in your MCP client's `env` configuration. The local setup and client
   examples below use an intentional dummy placeholder only.
4. Review the [eBird API Terms of Use](https://www.birds.cornell.edu/home/ebird-api-terms-of-use/)
   before making requests. Keep the key private: never commit it, put it in a tool
   argument, or paste it into an issue, log, or chat.

Without a key, public reference calls such as a subset of `ebird_taxonomy` can still
work. Observation and other protected endpoints require a valid key and will return
an authentication error until one is configured. This project does not supply,
share, or generate eBird API keys.

## Local setup

```bash
git clone https://github.com/GreenMashedPotato/ebird-mcp.git
cd ebird-mcp
npm ci
cp .env.example .env      # Windows: copy .env.example .env if needed
npm run build
npm start
```

The repository deliberately ignores `.env` and every other `.env.*` file except
`.env.example`. The local `.env` created for this workspace currently contains only
the dummy placeholder:

```dotenv
EBIRD_API_KEY=your_ebird_api_key_here
```

The placeholder is intentionally **not** a working credential. Protected tools will
return a clear auth error until you put your own key in `.env` or the MCP client's
`env` block. Never paste a real key into tracked files, issues, logs, or chat.

`npm start` runs the compiled server at `dist/index.js` over stdio. `npm run dev`
runs `src/index.ts` through `tsx`. When the server is launched as a subprocess, its
working directory determines which `.env` is loaded; variables already present in
the process environment take precedence over `.env`.

### MCP client configuration

Use an absolute path to the built entry point. This example is generic; adapt the
configuration shape to your MCP client:

```json
{
  "mcpServers": {
    "ebird": {
      "command": "node",
      "args": ["/absolute/path/to/ebird-mcp/dist/index.js"],
      "env": {
        "EBIRD_API_KEY": "your_ebird_api_key_here"
      }
    }
  }
}
```

To keep the key out of a client configuration file, omit the `env` block and set
`EBIRD_API_KEY` only in the environment used to launch the client, or use your
client's secret-management facility. The value shown above is a placeholder, not a
credential. If you install this package globally with `npm link` or a local install,
the `ebird-mcp` binary is another entry point to the same built server.

### Claude Code

Claude Code can launch this server directly from GitHub with `npx`. The package is
not published to the npm registry yet, so use the GitHub archive URL shown here:

```json
{
  "mcpServers": {
    "ebird": {
      "command": "npx",
      "args": ["-y", "https://github.com/GreenMashedPotato/ebird-mcp/archive/refs/heads/main.tar.gz"],
      "env": {
        "EBIRD_API_KEY": "${EBIRD_API_KEY}"
      }
    }
  }
}
```

Add that entry to Claude Code's user/local MCP configuration or to a project
`.mcp.json`, then start Claude Code with `EBIRD_API_KEY` set in its environment.
Claude Code expands `${EBIRD_API_KEY}` from the environment, so the real key does
not need to be stored in the configuration file. Confirm the connection with
`claude mcp list` or `/mcp`; you should see the 25 `mcp__ebird__…` tools. On the
first run, `npx` downloads the GitHub archive and the runtime dependencies, so
Node.js 20.19 or newer, npm, and network access are required. The compiled
`dist/` runtime is committed so it can start without a build step; after changing
server source, run `npm run build` and commit the refreshed output.

Pass the key only through the `env` block or a variable reference as above.
This server does not implement the `--api-key` command-line option used by some
other eBird MCP packages; command-line arguments can be visible in process lists.
`ebird-mcp-server` is a different package from this one's `ebird-mcp` name.

## Tools

All tool inputs are validated with Zod and mapped to the documented eBird API paths
and query names. Dates must be real calendar dates. Region, species, and location
codes are checked and URL-encoded before use. The multi-location `r` filter is
intentionally not exposed in this release because its path interaction is ambiguous
in the upstream docs; make one primary region/location call at a time.

### Observations

| Tool | eBird endpoint / purpose |
| --- | --- |
| `ebird_recent_observations` | Recent observations in a region or location. |
| `ebird_recent_notable_observations` | Recent notable observations in a region or location. |
| `ebird_species_recent_observations` | Recent observations of one species in a region or location. |
| `ebird_nearby_observations` | Recent observations within a coordinate radius of up to 50 km. |
| `ebird_nearby_species_observations` | Recent nearby observations of one species. |
| `ebird_nearest_species_observations` | Nearest recent locations for one species. |
| `ebird_nearby_notable_observations` | Recent notable observations near a coordinate. |
| `ebird_historic_observations` | Taxa observed on a calendar date, using `mrec` or `create` rank. |

### Products / checklists

| Tool | Purpose |
| --- | --- |
| `ebird_top_contributors` | Top 100 contributors for a region on a date. |
| `ebird_recent_checklists` | Most recently submitted checklists for a region. |
| `ebird_checklists_on_date` | Checklists submitted on a date, sorted by observation or creation time. |
| `ebird_regional_stats` | Checklist, species, and contributor totals for a region on a date. |
| `ebird_region_species_list` | Species codes ever recorded in a region, in taxonomic order. |
| `ebird_checklist_details` | Details and observations for **one** checklist. Individual lookups only; no bulk harvesting. |

### Hotspots and geography

| Tool | Purpose |
| --- | --- |
| `ebird_adjacent_regions` | Regions sharing a border with a country/state/county. |
| `ebird_hotspots_in_region` | Hotspots in a region, optionally visited recently. |
| `ebird_nearby_hotspots` | Hotspots near a coordinate (documented `dist` range 0–500 km). |
| `ebird_hotspot_info` | Details for one public hotspot; private/invalid IDs return HTTP 410. |

### Taxonomy and regions

| Tool | Purpose |
| --- | --- |
| `ebird_taxonomy` | Species codes, names, categories, and families. Omit `speciesCodes` for the full taxonomy. |
| `ebird_taxonomic_forms` | Subspecies/forms recognised for a species. |
| `ebird_taxa_locales` | Supported locale codes and names. |
| `ebird_taxonomy_versions` | Available taxonomy versions and which is latest. |
| `ebird_taxonomic_groups` | Species groups in eBird or Merlin order. |
| `ebird_region_info` | Region display name and geographic bounds. |
| `ebird_subregions` | Subregions inside a parent region; use `parentRegionCode: "world"` with `regionType: "country"` for countries. |

The schema exposed by each tool is the source of truth for its parameters. Observation
tools default `maxResults` to **100** for bounded MCP responses while accepting the
documented ranges (up to 10,000 for most observation endpoints; 3,000 for nearest
observations). The server always asks for JSON on endpoints whose eBird default is
CSV.

## Rate limiting and upstream protection

The default policy is intentionally conservative because eBird does not publish a
numeric client quota and can terminate API access for abusive use.

| Setting | Default | Allowed range | Effect |
| --- | ---: | ---: | --- |
| `EBIRD_REQUESTS_PER_MINUTE` | 30 | 1–600 | Rate at which the shared token bucket refills. |
| `EBIRD_BURST` | 3 | 1–100 | Maximum immediate burst credit. |
| `EBIRD_MAX_CONCURRENCY` | 2 | 1–32 | Max upstream requests in flight at once. |
| `EBIRD_MAX_QUEUE` | 50 | 1–1000 | Max callers waiting for a permit; overflow fails fast. |
| `EBIRD_REQUEST_TIMEOUT_MS` | 15000 | 1000–120000 | Per-attempt timeout. |
| `EBIRD_MAX_RETRIES` | 2 | 0–5 | Retries for 429, transient 5xx, network errors, and timeouts. |
| `EBIRD_MAX_RETRY_DELAY_MS` | 30000 | 100–300000 | Safety cap for calculated backoff and server Retry-After waits. |

How it behaves:

- All tools in a server process share **one** limiter. A burst of 3 is allowed by
  default, then calls are paced at roughly one every two seconds.
- A 429 pauses every caller, not just the caller that received it, and resets burst
  credit. `Retry-After` is honoured whether it is delay-seconds or an HTTP date.
- If eBird asks for a wait longer than `EBIRD_MAX_RETRY_DELAY_MS`, the server does
  not retry early. It returns a safe error and keeps the cooldown.
- There is no response cache: eBird marks probed responses `no-store`, so repeated
  questions remain subject to rate limiting rather than hiding load from the shared
  limiter. Identical calls are not batched either.
- Limits are **per process**. Multiple MCP clients or server processes each have
  their own bucket. A shared hosted deployment would need an external shared quota
  and multi-tenant authentication; that is out of scope.
- The limiter protects against accidental spam and retry storms. It does not grant
  permission to exceed eBird's terms or server-side limits. Lower the defaults if
  you are unsure, and do not keep raising them to get around a 429.

## Privacy and secret hygiene

- `EBIRD_API_KEY` is optional at startup. It is read from the environment (or local
  ignored `.env`), kept in private memory, and sent only as `x-ebirdapitoken` to
  `EBIRD_API_BASE_URL`. It is never a tool input, a URL query value, a log line, or
  error text.
- Upstream error detail is bounded and sanitised; any accidental echo of the
  configured key is replaced with `[redacted]`.
- Redirects are not followed, and credentials/cookies are omitted from requests, so
  a redirect cannot forward the API key to another host. The base URL must be HTTPS
  except for loopback test servers and cannot contain credentials, a query, or a
  fragment.
- `.env` is ignored by `.gitignore`. Only the harmless `.env.example` is tracked.
  `node_modules/`, coverage, logs, and editor/OS clutter are ignored too. The
  compiled `dist/` runtime is intentionally tracked for the Claude Code `npx`
  archive setup; it contains no keys or local configuration.
- Tests use synthetic keys, synthetic coordinates, and local mock HTTP servers only.
- New commits made in this checkout use the repo-local identity:

  ```bash
  git config --local user.name 'GreenMashedPotato'
  git config --local user.email '16973040+GreenMashedPotato@users.noreply.github.com'
  ```

  That GitHub noreply address is the only email identity configured for project
  commits. Do not replace it with a personal address. The pre-existing upstream
  initial commit is preserved history; the implementation commits are descendants.

Run the privacy gate before every commit:

```bash
npm run privacy:check
```

It checks effective Git identity, `.env` ignore rules, tracked sensitive filenames,
embedded credentials in HTTP(S) remotes, pending tracked/staged/untracked content,
and every commit after the upstream base (`origin/main` by default). It reports only
a rule and location when it finds something, never the suspected value. It is a
guardrail, not a substitute for reviewing `git diff --cached` and your outgoing log.

## Verification

```bash
npm ci
npm run typecheck
npm test                 # unit, client, MCP protocol, limiter, and stdio tests
npm run build
npm run privacy:check
npm pack --dry-run       # inspect the published file list; no real publish
```

The test suite uses a local mock eBird HTTP server for all 25 tool routes. It covers
the auth header, absence of keys from URLs/logs/errors, retry and cooldown rules,
queue bounds, shared limiting across tools, input validation, and a real stdio MCP
client/server round trip. `scripts/live-smoke.mjs` is an optional single-request
check of the public taxonomy endpoint and is not part of the normal test suite.

No real eBird API key is required for these checks. Do not add protected live tests
that need a committed or hardcoded key.

## Scope and responsible use

This server is a read-only convenience client. It is not affiliated with or endorsed
by the Cornell Lab of Ornithology or eBird. Before use, read the
[eBird API Terms of Use](https://www.birds.cornell.edu/home/ebird-api-terms-of-use/)
and the [eBird data-use guidance](https://support.ebird.org/en/support/solutions/articles/48001078113).
You are responsible for permitted use, attribution, and any commercial-use
requirements; this project grants no data rights. In particular, do not use it for
bulk checklist harvesting or redistribution of personal information. eBird may
restrict or revoke API access for abuse.

Not included in this baseline: response caching, persistent storage, OAuth, write
operations (none exist in eBird API 2.0), a hosted HTTP transport, per-user quotas,
the ambiguous multi-location `r` filter, and automatic retry of client-side
validation/auth errors.

## License

This project is released under the [MIT License](LICENSE).

Copyright (c) 2026 GreenMashedPotato

The MIT License permits use, copying, modification, merging, publication,
distribution, sublicensing, and sale of copies of the software, provided the
copyright notice and permission notice are included in all copies or substantial
portions. The software is provided “as is”, without warranty of any kind. The full,
binding terms are in [LICENSE](LICENSE); the eBird API and its data remain subject
to eBird's own terms.
