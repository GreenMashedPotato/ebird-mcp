import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_LIMITER_OPTIONS, loadConfig } from "../src/config.js";

test("loadConfig supplies conservative defaults without an API key", () => {
  const config = loadConfig({});
  assert.equal(config.apiKey, undefined);
  assert.equal(config.apiBaseUrl, "https://api.ebird.org/v2/");
  assert.deepEqual(config.limiter, DEFAULT_LIMITER_OPTIONS);
  assert.equal(config.requestTimeoutMs, 15_000);
  assert.equal(config.maxRetries, 2);
  assert.equal(config.maxRetryDelayMs, 30_000);
});

test("loadConfig trims the key, parses limits, and normalizes a safe base URL", () => {
  const config = loadConfig({
    EBIRD_API_KEY: "  synthetic-test-key  ",
    EBIRD_API_BASE_URL: "https://api.ebird.org/v2",
    EBIRD_REQUESTS_PER_MINUTE: "600",
    EBIRD_BURST: "5",
    EBIRD_MAX_CONCURRENCY: "4",
    EBIRD_MAX_QUEUE: "20",
    EBIRD_REQUEST_TIMEOUT_MS: "2500",
    EBIRD_MAX_RETRIES: "0",
    EBIRD_MAX_RETRY_DELAY_MS: "500",
  });
  assert.equal(config.apiKey, "synthetic-test-key");
  assert.equal(config.apiBaseUrl, "https://api.ebird.org/v2/");
  assert.deepEqual(config.limiter, {
    requestsPerMinute: 600,
    burst: 5,
    maxConcurrent: 4,
    maxQueue: 20,
  });
  assert.equal(config.requestTimeoutMs, 2500);
  assert.equal(config.maxRetries, 0);
  assert.equal(config.maxRetryDelayMs, 500);
});

test("loadConfig allows HTTP only for loopback test servers", () => {
  assert.equal(loadConfig({ EBIRD_API_BASE_URL: "http://127.0.0.1:4321/v2" }).apiBaseUrl, "http://127.0.0.1:4321/v2/");
  assert.equal(loadConfig({ EBIRD_API_BASE_URL: "http://localhost:4321/v2/" }).apiBaseUrl, "http://localhost:4321/v2/");
  assert.throws(
    () => loadConfig({ EBIRD_API_BASE_URL: "http://api.ebird.org/v2" }),
    /must use HTTPS/,
  );
});

test("loadConfig rejects unsafe base URLs and malformed numeric options", () => {
  assert.throws(
    () => loadConfig({ EBIRD_API_BASE_URL: "https://user:secret@localhost/v2" }),
    /must not include credentials/,
  );
  assert.throws(
    () => loadConfig({ EBIRD_API_BASE_URL: "https://api.ebird.org/v2?key=value" }),
    /must not include a query string/,
  );
  assert.throws(() => loadConfig({ EBIRD_API_BASE_URL: "not a URL" }), /valid absolute URL/);
  assert.throws(() => loadConfig({ EBIRD_REQUESTS_PER_MINUTE: "0" }), /EBIRD_REQUESTS_PER_MINUTE/);
  assert.throws(() => loadConfig({ EBIRD_REQUESTS_PER_MINUTE: "600.5" }), /EBIRD_REQUESTS_PER_MINUTE/);
  assert.throws(() => loadConfig({ EBIRD_REQUESTS_PER_MINUTE: "601" }), /EBIRD_REQUESTS_PER_MINUTE/);
  assert.throws(() => loadConfig({ EBIRD_BURST: "0" }), /EBIRD_BURST/);
  assert.throws(() => loadConfig({ EBIRD_MAX_CONCURRENCY: "33" }), /EBIRD_MAX_CONCURRENCY/);
  assert.throws(() => loadConfig({ EBIRD_MAX_QUEUE: "1001" }), /EBIRD_MAX_QUEUE/);
  assert.throws(() => loadConfig({ EBIRD_REQUEST_TIMEOUT_MS: "999" }), /EBIRD_REQUEST_TIMEOUT_MS/);
  assert.throws(() => loadConfig({ EBIRD_MAX_RETRIES: "6" }), /EBIRD_MAX_RETRIES/);
  assert.throws(() => loadConfig({ EBIRD_MAX_RETRY_DELAY_MS: "99" }), /EBIRD_MAX_RETRY_DELAY_MS/);
});

test("loadConfig rejects a control character in the key without revealing it", () => {
  const syntheticSecret = "not-a-real-key-value";
  assert.throws(
    () => loadConfig({ EBIRD_API_KEY: `${syntheticSecret}\nX-Injected: yes` }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /invalid control character/);
      assert.equal(error.message.includes(syntheticSecret), false);
      return true;
    },
  );
});
