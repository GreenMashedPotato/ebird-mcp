# eBird MCP — implementation plan

Status: baseline implemented and verified locally (not pushed). This document
records the API audit and the design decisions behind the server so future
changes can be reviewed against them.

## 1. What the API actually offers

Reviewed on 2026-12-23 against the official
[Postman documentation](https://documenter.getpostman.com/view/664302/S1ENwy59),
the embedded Postman collection (25 requests), and small unauthenticated probes
of the live service.

- Base URL: `https://api.ebird.org/v2`.
- Every documented operation is a read-only `GET`.
- Authentication uses the `x-ebirdapitoken` request header. The API also allows
  a `key` query parameter, but this server deliberately uses only the header so
  the key never enters a URL. Keys are tied to an eBird account.
- Some reference endpoints work without a key (for example a taxonomy lookup);
  data endpoints such as recent observations require an authorized key. A
  deliberately dummy key produced `403 Forbidden` with an empty body in a live
  probe. The server must therefore explain 401/403 rather than interpret the
  empty body as a JSON failure.
- Default responses are JSON, but several reference endpoints default to CSV
  when `fmt` is omitted. The server always requests JSON for those endpoints.
- The docs warn that uppercase-ID fields such as `locId` and `subId` are
  deprecated in favour of lowercase `Id` spellings. We do not depend on either
  spelling internally; upstream JSON is returned as eBird sent it.
- The exact server-side quota is not published. eBird documents HTTP 429 and
  notes that abusive use can result in API access being terminated. A
  client-side limiter is therefore required in addition to handling 429.
- Some endpoints expose an `r` multi-location filter whose interaction with the
  required `regionCode` path segment is ambiguously documented. The first
  release covers every endpoint but intentionally does not expose `r`; callers
  make one primary region/location per call. This is recorded as a scope
  boundary rather than guessed at.
- Use of eBird data is subject to the
  [eBird API Terms of Use](https://www.birds.cornell.edu/home/ebird-api-terms-of-use/).
  The README must point users there and call out non-commercial use,
  attribution, and the prohibition on bulk scraping. The MCP is a convenience
  client; it does not grant additional data rights.

## 2. Product scope

Build a local, read-only, stdio Model Context Protocol server in TypeScript. It
will be usable with any MCP-capable client through a standard
`command` + `args` + `env` configuration and will not require a hosted account
or an additional service.

Goals:

1. Expose the full documented eBird API 2.0 endpoint set, with clear tool names,
   descriptions, and validated inputs.
2. Make the safe path the default: JSON, bounded result sizes, one process-wide
   rate limiter, shared backoff, and timeouts.
3. Keep secrets local. API keys come from the environment only, never from tool
   arguments, command-line flags, logs, error text, or repository files.
4. Make privacy checks reproducible and make all new commits use only the
   GitHub noreply identity `16973040+GreenMashedPotato@users.noreply.github.com`.
5. Stay simple enough to audit: a small dependency surface and no database or
   background daemon.

Non-goals for this baseline: submitting eBird observations, checklists, or
media; offline exports; bulk download workflows; OAuth; a hosted multi-user
deployment with a shared quota; browser UI; analytics; response persistence.
The limiter is per server process, so a hosted deployment would need a shared
limiter in front of it.

## 3. Tool surface

Each endpoint gets one `ebird_*` tool. All tools are marked read-only,
non-destructive, and open-world. Results are returned as pretty-printed JSON in
MCP text content. Errors are returned with `isError: true` and a safe, actionable
message.

| Group | Tools | Notes |
| --- | --- | --- |
| Observations | `ebird_recent_observations`, `ebird_recent_notable_observations`, `ebird_species_recent_observations`, `ebird_nearby_observations`, `ebird_nearby_species_observations`, `ebird_nearest_species_observations`, `ebird_nearby_notable_observations`, `ebird_historic_observations` | Region/location observations and coordinate-based queries. |
| Products | `ebird_top_contributors`, `ebird_recent_checklists`, `ebird_checklists_on_date`, `ebird_regional_stats`, `ebird_region_species_list`, `ebird_checklist_details` | Checklists are for viewing only; no bulk harvesting. |
| Hotspots and geography | `ebird_adjacent_regions`, `ebird_hotspots_in_region`, `ebird_nearby_hotspots`, `ebird_hotspot_info` | Hotspot `fmt` is always JSON. |
| Taxonomy and regions | `ebird_taxonomy`, `ebird_taxonomic_forms`, `ebird_taxa_locales`, `ebird_taxonomy_versions`, `ebird_taxonomic_groups`, `ebird_region_info`, `ebird_subregions` | Taxonomy and region discovery. |

Input rules mirror the ranges in the official docs (for example `back` 1–30,
nearby `dist` 0–50, nearby-hotspot `dist` 0–500, `maxResults` 1–10000).
Observation tools default `maxResults` to 100 for predictable client context
use; callers can request the full documented range. Dates use real calendar
dates, not just independently valid integers. Path identifiers are checked
against a conservative identifier pattern and URL-encoded again at the client
boundary. Secrets never appear in tool schemas.

## 4. Request pipeline

`tools.ts` → `EbirdClient` → shared `TokenBucketLimiter` → `fetch`.

- **Token bucket:** default 30 requests/minute, burst 3. The bucket is shared by
  every tool call in the process and refills continuously.
- **Concurrency:** at most 2 upstream requests are active at once.
- **Bounded queue:** at most 50 calls may wait for a permit. Beyond that, the
  call fails fast instead of building an unbounded queue.
- **Cooldown:** a 429 (and any `Retry-After` on a retryable response) pauses all
  callers. The bucket is reset before resuming so a cooldown does not produce an
  immediate retry burst.
- **Retries:** only 429, 5xx, and transient network errors are retried, at most
  twice by default. Honour `Retry-After` (seconds or HTTP date); otherwise use
  exponential backoff with jitter. Refuse a retry when the server-requested
  delay exceeds the configured safety cap. Every attempt needs a fresh permit.
- **Timeouts and cancellation:** each attempt has a bounded timeout. Waiting for
  a permit and in-flight fetches observe MCP cancellation.
- **Validation:** validate tool arguments with Zod, require calendar-valid
  dates, serialize query parameters deterministically, and encode every path
  segment. No endpoint, host, URL, or arbitrary header is accepted from tools.
- **Errors:** map 400/401/403/404/410/429/5xx and network/timeout failures to
  concise messages. Never include headers, request objects, stack traces, the
  token, or raw HTML bodies in tool output. If upstream text is shown, redact
  the configured key defensively.

Configuration defaults are deliberately modest because eBird publishes no
numeric rate allowance. Operators can lower or raise them with environment
variables documented in the README, but raising them is their responsibility
under eBird's terms. No response cache is planned for the baseline: eBird sends
`no-store` on probed responses, and abusing caching would undermine the intent
of live data access. This can be revisited after checking the terms.

## 5. Privacy and secret handling

- Only `.env.example` is tracked; it contains an obvious non-working
  placeholder. A local `.env` (if created) contains a dummy value only and is
  ignored by `.env`, `.env.*`, and the negation of `.env.example`.
- `.gitignore` also excludes dependencies, coverage, logs, and OS files. The
  compiled `dist/` runtime is intentionally tracked so `npx` can launch directly
  from the GitHub archive without a consumer-side build step. `.git/info/exclude`
  is not used as the only protection.
- Keys are read only from `EBIRD_API_KEY`. There is no `--api-key` option and
  no tool parameter for a key. Request headers and the key are never logged.
- Repository-local Git config sets the author/committer name to the public
  handle `GreenMashedPotato` and email to
  `16973040+GreenMashedPotato@users.noreply.github.com`. No Gmail or other
  personal address is required or written.
- The license copyright line is changed to the public handle. The pre-existing
  upstream root commit is history and is not rewritten; new commits are
  descendants of it.
- Tests use only synthetic coordinates, species codes, and fixture text. No real
  birding locations, account details, names, phone numbers, or personal email
  addresses belong in fixtures or docs.
- A privacy script scans tracked/staged content looking for emails other than
  the permitted noreply address, common secret formats, high-signal personal
  data patterns, and author/committer identities in new commits. It also checks
  that `.env` is ignored and that no environment file other than the example is
  tracked. This is a guardrail, not a guarantee; final manual review remains.

No push is part of this task. If the owner later chooses to push, first run
`npm test`, `npm run build`, `npm run privacy:check`, `npm pack --dry-run`, and
review `git status` plus the outgoing log. Do not add credentials to a remote
URL or configure a credential helper from this repository.

## 6. File layout

```text
src/
  index.ts            stdio entry point and safe fatal-error formatting
  config.ts           environment parsing and bounds
  ebird-client.ts     HTTP client, query construction, retries, redaction
  errors.ts           typed errors and user-facing messages
  rate-limiter.ts     shared token bucket, concurrency gate, queue, cooldown
  schemas.ts          reusable Zod schemas and date validation
  tools.ts            tool registrations and API endpoint mapping
  server.ts           MCP server construction
test/
  *.test.ts           unit, client, limiter, protocol, and stdio tests
scripts/
  privacy-check.mjs   repository privacy and .env guard
  live-smoke.mjs      optional one-request public taxonomy smoke check
docs/PLAN.md
.env.example
.gitignore
README.md
SECURITY.md
```

## 7. Verification and release gates

1. `npm run typecheck` and `npm run build` pass.
2. Unit tests cover token refill/burst, queue bounds, concurrency, abort,
   cooldown, Retry-After/backoff, 429 retry exhaustion, non-retryable errors,
   response parsing, config validation, secret redaction, and calendar dates.
3. Integration tests run the real MCP server over an in-memory or stdio MCP
   transport against a local mock eBird HTTP server. They verify the API-key
   header, absence of the key from URL/log output, query/path mapping, JSON
   results, structured error flags, and shared limiting across tool calls.
4. One live smoke test may use a public reference endpoint without a real key;
   no real-key protected call is attempted. With a dummy key, protected calls
   should fail cleanly as an auth error.
5. `npm run privacy:check` passes on the working tree, index, and new local
   commits. Inspect every new commit's author, committer, and message. Run a
   final tracked-file grep for emails, key-looking strings, and personal paths.
6. `npm pack --dry-run` contains only intended runtime files (no `.env`, tests,
   logs, or build caches). No remote push.

## 8. Baseline verification record

Verified locally on 2026-12-23 before the local commit:

- TypeScript source and test type-checks pass; the production build completes.
- 41 tests pass: configuration, calendar/schema validation, client/header/error/
  retry/redaction behavior, limiter token/queue/concurrency/abort/cooldown
  behavior, all 25 endpoint path/query mappings, shared limiting across tools,
  in-memory MCP calls, and a real stdio process round trip.
- The optional live smoke test passed against the **public, unauthenticated**
  taxonomy endpoint on eBird's real API and confirmed one request through stdio.
- A protected call made with the dummy placeholder received a real HTTP 403 and
  was returned to the MCP client as a clean auth error mentioning
  `EBIRD_API_KEY`, not as a crash or malformed-JSON error.
- Privacy guardrail fixture tests confirmed it rejects a stray email, a
  hardcoded key, and a non-approved author email; its output revealed only rule
  names and locations, not the tested values.
- `npm pack --dry-run` included only the built runtime, docs, license, README,
  and manifest; no environment files, tests, dependencies, logs, or caches.
- The non-pushed implementation commit uses only the approved GitHub noreply
  author/committer identity. The upstream root commit was not rewritten.
- `npm audit --omit=dev` reported zero vulnerabilities at verification time.
