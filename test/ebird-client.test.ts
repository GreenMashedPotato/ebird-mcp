import assert from "node:assert/strict";
import test from "node:test";
import type { AppConfig } from "../src/config.js";
import {
  computeBackoffMs,
  EbirdClient,
  parseRetryAfterMs,
  type RequestGate,
} from "../src/ebird-client.js";
import { EbirdError } from "../src/errors.js";
import { RateLimiterError } from "../src/rate-limiter.js";

const SYNTHETIC_KEY = "synthetic-ebird-key-for-tests";

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    apiKey: SYNTHETIC_KEY,
    apiBaseUrl: "https://api.ebird.org/v2/",
    limiter: { requestsPerMinute: 30, burst: 3, maxConcurrent: 2, maxQueue: 50 },
    requestTimeoutMs: 5_000,
    maxRetries: 2,
    maxRetryDelayMs: 30_000,
    ...overrides,
  };
}

interface GateTrace {
  gate: RequestGate;
  acquires: number;
  releases: number;
  pauses: number[];
}

function tracedGate(): GateTrace {
  const trace: GateTrace = {
    acquires: 0,
    releases: 0,
    pauses: [],
    gate: {
      async acquire() {
        trace.acquires += 1;
        return () => {
          trace.releases += 1;
        };
      },
      pauseFor(delayMs: number) {
        trace.pauses.push(delayMs);
      },
    },
  };
  return trace;
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("Retry-After parses delay-seconds and HTTP dates, safely ignoring junk", () => {
  const now = Date.parse("2026-01-01T00:00:00.000Z");
  assert.equal(parseRetryAfterMs("2", now), 2_000);
  assert.equal(parseRetryAfterMs(" 0 ", now), 0);
  assert.equal(parseRetryAfterMs("Thu, 01 Jan 2026 00:00:05 GMT", now), 5_000);
  assert.equal(parseRetryAfterMs("Wed, 31 Dec 2025 23:59:59 GMT", now), 0);
  assert.equal(parseRetryAfterMs("-1", now), undefined);
  assert.equal(parseRetryAfterMs("not a date", now), undefined);
  assert.equal(parseRetryAfterMs(null, now), undefined);
});

test("backoff doubles, stays deterministic with a fixed jitter source, and respects its cap", () => {
  assert.equal(computeBackoffMs(0, 30_000, () => 0), 1_000);
  assert.equal(computeBackoffMs(1, 30_000, () => 0), 2_000);
  assert.equal(computeBackoffMs(2, 30_000, () => 0), 4_000);
  assert.equal(computeBackoffMs(0, 30_000, () => 0.5), 1_125);
  assert.equal(computeBackoffMs(10, 30_000, () => 1), 30_000);
  assert.equal(computeBackoffMs(0, 250, () => 0), 250);
});

test("GET sends header-only auth, JSON accept headers, and deterministic query parameters", async () => {
  const trace = tracedGate();
  let receivedUrl = "";
  let receivedInit: RequestInit | undefined;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    receivedUrl = String(input);
    receivedInit = init;
    return jsonResponse([{ speciesCode: "barswa", comName: "Barn Swallow" }]);
  }) as typeof fetch;
  const client = new EbirdClient(config(), { gate: trace.gate, fetchImpl });

  const result = await client.get(
    ["data", "obs", "US-NY", "recent"],
    {
      back: 7,
      hotspot: true,
      includeProvisional: false,
      maxResults: 5,
      species: ["barswa", "cangoo"],
      omitted: undefined,
    },
    { acceptLanguage: "es" },
  );

  assert.deepEqual(result, [{ speciesCode: "barswa", comName: "Barn Swallow" }]);
  const url = new URL(receivedUrl);
  assert.equal(url.origin, "https://api.ebird.org");
  assert.equal(url.pathname, "/v2/data/obs/US-NY/recent");
  assert.equal(url.searchParams.get("back"), "7");
  assert.equal(url.searchParams.get("hotspot"), "true");
  assert.equal(url.searchParams.get("includeProvisional"), "false");
  assert.equal(url.searchParams.get("maxResults"), "5");
  assert.equal(url.searchParams.get("species"), "barswa,cangoo");
  assert.equal(url.searchParams.has("omitted"), false);
  assert.equal(url.searchParams.has("key"), false);
  assert.equal(receivedUrl.includes(SYNTHETIC_KEY), false);

  const headers = new Headers(receivedInit?.headers);
  assert.equal(headers.get("x-ebirdapitoken"), SYNTHETIC_KEY);
  assert.equal(headers.get("accept"), "application/json");
  assert.equal(headers.get("accept-language"), "es");
  assert.match(headers.get("user-agent") ?? "", /^ebird-mcp\/0\.1\.0 /);
  assert.equal(receivedInit?.method, "GET");
  assert.equal(receivedInit?.redirect, "manual");
  assert.equal(receivedInit?.credentials, "omit");
  assert.equal(trace.acquires, 1);
  assert.equal(trace.releases, 1);
});

test("path segments are encoded and an absent API key does not send an auth header", async () => {
  let url = "";
  let headers = new Headers();
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    url = String(input);
    headers = new Headers(init?.headers);
    return jsonResponse({ ok: true });
  }) as typeof fetch;
  const trace = tracedGate();
  const client = new EbirdClient(config({ apiKey: undefined }), { gate: trace.gate, fetchImpl });

  await client.get(["ref", "region", "info", "A B/C"], { delim: " | " });
  const parsed = new URL(url);
  assert.equal(parsed.pathname, "/v2/ref/region/info/A%20B%2FC");
  assert.equal(parsed.searchParams.get("delim"), " | ");
  assert.equal(headers.has("x-ebirdapitoken"), false);
});

test("internal dot path segments are rejected before any permit or network call", async () => {
  let fetched = false;
  const trace = tracedGate();
  const client = new EbirdClient(config(), {
    gate: trace.gate,
    fetchImpl: (async () => {
      fetched = true;
      return jsonResponse({});
    }) as typeof fetch,
  });
  await assert.rejects(client.get(["data", "..", "secret"]), (error: unknown) => {
    return error instanceof EbirdError && error.code === "CONFIG";
  });
  assert.equal(fetched, false);
  assert.equal(trace.acquires, 0);
});

test("empty successful responses become null and malformed JSON is a safe error", async () => {
  const trace = tracedGate();
  let mode: "empty" | "invalid" = "empty";
  const fetchImpl = (async () => {
    if (mode === "empty") return new Response(null, { status: 204 });
    return new Response("not json: synthetic-ebird-key-for-tests", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const client = new EbirdClient(config({ maxRetries: 0 }), { gate: trace.gate, fetchImpl });

  assert.equal(await client.get(["data", "obs", "US-NY", "recent"]), null);
  mode = "invalid";
  await assert.rejects(client.get(["data", "obs", "US-NY", "recent"]), (error: unknown) => {
    assert.ok(error instanceof EbirdError);
    assert.equal(error.code, "INVALID_RESPONSE");
    assert.equal(error.message.includes(SYNTHETIC_KEY), false);
    return true;
  });
  assert.equal(trace.releases, 2);
});

test("401 and 403 tell the operator to check EBIRD_API_KEY without echoing the key", async () => {
  const trace = tracedGate();
  const fetchImpl = (async () => new Response(null, { status: 403 })) as typeof fetch;
  const client = new EbirdClient(config(), { gate: trace.gate, fetchImpl });

  await assert.rejects(client.get(["data", "obs", "US-NY", "recent"]), (error: unknown) => {
    assert.ok(error instanceof EbirdError);
    assert.equal(error.status, 403);
    assert.match(error.message, /EBIRD_API_KEY/);
    assert.equal(error.message.includes(SYNTHETIC_KEY), false);
    return true;
  });
  assert.equal(trace.acquires, 1);
  assert.equal(trace.releases, 1);
});

test("400 detail is sanitized, bounded, and redacted if upstream echoes the key", async () => {
  const trace = tracedGate();
  const echoed = `<b>rejected ${SYNTHETIC_KEY}</b> ${"x".repeat(600)}`;
  const fetchImpl = (async () =>
    jsonResponse({ message: echoed }, 400)) as typeof fetch;
  const client = new EbirdClient(config(), { gate: trace.gate, fetchImpl });

  await assert.rejects(client.get(["data", "obs", "US-NY", "recent"]), (error: unknown) => {
    assert.ok(error instanceof EbirdError);
    assert.equal(error.status, 400);
    assert.match(error.message, /Upstream detail: rejected/);
    assert.match(error.message, /\[redacted\]/);
    assert.equal(error.message.includes(SYNTHETIC_KEY), false);
    assert.equal(error.message.includes("<b>"), false);
    assert.ok(error.message.length < 700, "detail must stay bounded");
    return true;
  });
});

test("redirects are never followed and are reported without leaking credentials", async () => {
  let redirectMode: RequestInit["redirect"];
  const trace = tracedGate();
  const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
    redirectMode = init?.redirect;
    return new Response(null, { status: 302, headers: { location: "https://elsewhere.invalid/" } });
  }) as typeof fetch;
  const client = new EbirdClient(config(), { gate: trace.gate, fetchImpl });

  await assert.rejects(client.get(["data", "obs", "US-NY", "recent"]), (error: unknown) => {
    assert.ok(error instanceof EbirdError);
    assert.equal(error.status, 302);
    assert.match(error.message, /unexpected redirect/);
    assert.equal(error.message.includes("elsewhere.invalid"), false);
    return true;
  });
  assert.equal(redirectMode, "manual");
  assert.equal(trace.acquires, 1);
});

test("404 and 410 receive actionable messages and are not retried", async () => {
  for (const [status, expected] of [
    [404, /Check the region, location, species, or checklist identifier/],
    [410, /valid hotspots/],
  ] as const) {
    const trace = tracedGate();
    const fetchImpl = (async () => new Response(null, { status })) as typeof fetch;
    const client = new EbirdClient(config(), { gate: trace.gate, fetchImpl });
    await assert.rejects(client.get(["ref", "hotspot", "info", "L0"]), expected);
    assert.equal(trace.acquires, 1);
    assert.equal(trace.releases, 1);
  }
});

test("429 honours Retry-After, pauses the shared gate, and retries with a fresh permit", async () => {
  const trace = tracedGate();
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    if (calls === 1) return new Response(null, { status: 429, headers: { "retry-after": "2" } });
    return jsonResponse({ recovered: true });
  }) as typeof fetch;
  const client = new EbirdClient(config({ maxRetries: 2 }), { gate: trace.gate, fetchImpl });

  assert.deepEqual(await client.get(["data", "obs", "US-NY", "recent"]), { recovered: true });
  assert.equal(calls, 2);
  assert.equal(trace.acquires, 2);
  assert.equal(trace.releases, 2);
  assert.deepEqual(trace.pauses, [2_000]);
});

test("exhausted 429 retries use exponential backoff, pause on each response, then fail safely", async () => {
  const trace = tracedGate();
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return new Response(null, { status: 429 });
  }) as typeof fetch;
  const client = new EbirdClient(config({ maxRetries: 2 }), {
    gate: trace.gate,
    fetchImpl,
    random: () => 0,
  });

  await assert.rejects(client.get(["data", "obs", "US-NY", "recent"]), (error: unknown) => {
    assert.ok(error instanceof EbirdError);
    assert.equal(error.status, 429);
    assert.match(error.message, /rate-limited this server \(HTTP 429\) after 3 attempt/);
    return true;
  });
  assert.equal(calls, 3);
  assert.equal(trace.acquires, 3);
  assert.equal(trace.releases, 3);
  assert.deepEqual(trace.pauses, [1_000, 2_000, 4_000]);
});

test("a server-requested delay beyond the local cap is respected without retrying", async () => {
  const trace = tracedGate();
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return new Response(null, { status: 429, headers: { "retry-after": "10" } });
  }) as typeof fetch;
  const client = new EbirdClient(config({ maxRetries: 3, maxRetryDelayMs: 5_000 }), {
    gate: trace.gate,
    fetchImpl,
  });

  await assert.rejects(client.get(["data", "obs", "US-NY", "recent"]), (error: unknown) => {
    assert.ok(error instanceof EbirdError);
    assert.equal(error.retryAfterMs, 10_000);
    assert.match(error.message, /10 second wait/);
    assert.match(error.message, /was not retried/);
    assert.match(error.message, /EBIRD_MAX_RETRY_DELAY_MS/);
    return true;
  });
  assert.equal(calls, 1);
  assert.equal(trace.acquires, 1);
  assert.equal(trace.releases, 1);
  assert.deepEqual(trace.pauses, [10_000]);
});

test("5xx responses retry with backoff; 4xx responses other than 429 do not", async () => {
  const trace = tracedGate();
  let calls = 0;
  const retryingFetch = (async () => {
    calls += 1;
    return calls === 1 ? new Response(null, { status: 503 }) : jsonResponse({ ok: true });
  }) as typeof fetch;
  const retrying = new EbirdClient(config(), {
    gate: trace.gate,
    fetchImpl: retryingFetch,
    random: () => 0,
  });
  assert.deepEqual(await retrying.get(["ref", "taxonomy", "versions"]), { ok: true });
  assert.equal(calls, 2);
  assert.deepEqual(trace.pauses, [1_000]);

  const badTrace = tracedGate();
  let badCalls = 0;
  const bad = new EbirdClient(config(), {
    gate: badTrace.gate,
    fetchImpl: (async () => {
      badCalls += 1;
      return new Response("bad request", { status: 400 });
    }) as typeof fetch,
  });
  await assert.rejects(bad.get(["data", "obs", "US-NY", "recent"]), /HTTP 400/);
  assert.equal(badCalls, 1);
  assert.deepEqual(badTrace.pauses, []);
});

test("transient network errors retry, and the final network failure is safe", async () => {
  const trace = tracedGate();
  let calls = 0;
  const lostNetwork = new TypeError(`fetch failed while using ${SYNTHETIC_KEY}`);
  const fetchImpl = (async () => {
    calls += 1;
    throw lostNetwork;
  }) as typeof fetch;
  const client = new EbirdClient(config({ maxRetries: 1 }), {
    gate: trace.gate,
    fetchImpl,
    random: () => 0,
  });

  await assert.rejects(client.get(["data", "obs", "US-NY", "recent"]), (error: unknown) => {
    assert.ok(error instanceof EbirdError);
    assert.equal(error.code, "NETWORK");
    assert.match(error.message, /after 2 attempt/);
    assert.equal(error.message.includes(SYNTHETIC_KEY), false);
    return true;
  });
  assert.equal(calls, 2);
  assert.equal(trace.releases, 2);
  assert.deepEqual(trace.pauses, [1_000]);
});

test("a request timeout aborts the fetch, releases the permit, and reports TIMEOUT", async () => {
  const trace = tracedGate();
  let calls = 0;
  const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
    calls += 1;
    return await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener(
        "abort",
        () => reject(new DOMException("The operation was aborted.", "AbortError")),
        { once: true },
      );
    });
  }) as typeof fetch;
  const client = new EbirdClient(config({ maxRetries: 0, requestTimeoutMs: 25 }), {
    gate: trace.gate,
    fetchImpl,
  });

  const started = performance.now();
  await assert.rejects(client.get(["data", "obs", "US-NY", "recent"]), (error: unknown) => {
    assert.ok(error instanceof EbirdError);
    assert.equal(error.code, "TIMEOUT");
    assert.match(error.message, /within 25 ms/);
    return true;
  });
  assert.ok(performance.now() - started >= 15);
  assert.equal(calls, 1);
  assert.equal(trace.releases, 1);
});

test("an already-aborted request never obtains a permit or calls fetch", async () => {
  const trace = tracedGate();
  let fetched = false;
  const client = new EbirdClient(config(), {
    gate: trace.gate,
    fetchImpl: (async () => {
      fetched = true;
      return jsonResponse({});
    }) as typeof fetch,
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(client.get(["data", "obs", "US-NY", "recent"], {}, { signal: controller.signal }), (error: unknown) => {
    return error instanceof EbirdError && error.code === "ABORTED";
  });
  assert.equal(fetched, false);
  assert.equal(trace.acquires, 0);
});

test("a full local queue maps to a friendly EbirdError QUEUE_FULL without calling fetch", async () => {
  let fetched = false;
  const gate: RequestGate = {
    acquire: async () => {
      throw new RateLimiterError("QUEUE_FULL", "Local eBird request queue is full (50 waiting).");
    },
    pauseFor: () => {},
  };
  const client = new EbirdClient(config(), {
    gate,
    fetchImpl: (async () => {
      fetched = true;
      return jsonResponse({});
    }) as typeof fetch,
  });

  await assert.rejects(client.get(["data", "obs", "US-NY", "recent"]), (error: unknown) => {
    assert.ok(error instanceof EbirdError);
    assert.equal(error.code, "QUEUE_FULL");
    assert.match(error.message, /queue is full/);
    return true;
  });
  assert.equal(fetched, false);
});
