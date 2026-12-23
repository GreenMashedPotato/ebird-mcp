import type { RateLimiterOptions } from "./rate-limiter.js";

export const DEFAULT_API_BASE_URL = "https://api.ebird.org/v2";
export const VERSION = "0.1.0";

export interface AppConfig {
  apiKey?: string;
  apiBaseUrl: string;
  limiter: RateLimiterOptions;
  requestTimeoutMs: number;
  maxRetries: number;
  maxRetryDelayMs: number;
}

export const DEFAULT_LIMITER_OPTIONS: Readonly<RateLimiterOptions> = Object.freeze({
  requestsPerMinute: 30,
  burst: 3,
  maxConcurrent: 2,
  maxQueue: 50,
});

function readInteger(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = raw.trim();
  if (!/^\d+$/.test(value)) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return parsed;
}

function normalizeBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("EBIRD_API_BASE_URL must be a valid absolute URL.");
  }

  const isLoopback =
    url.hostname === "localhost" ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "::1" ||
    url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback)) {
    throw new Error("EBIRD_API_BASE_URL must use HTTPS (HTTP is allowed only for a loopback test server).");
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("EBIRD_API_BASE_URL must not include credentials.");
  }
  if (url.search !== "" || url.hash !== "") {
    throw new Error("EBIRD_API_BASE_URL must not include a query string or fragment.");
  }

  url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
  return url.toString();
}

function readOptionalString(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const raw = env[name]?.trim();
  return raw === undefined || raw === "" ? undefined : raw;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const apiKey = readOptionalString(env, "EBIRD_API_KEY");
  if (apiKey && /[\r\n\t\0]/.test(apiKey)) {
    throw new Error("EBIRD_API_KEY contains an invalid control character.");
  }

  const apiBaseUrl = normalizeBaseUrl(readOptionalString(env, "EBIRD_API_BASE_URL") ?? DEFAULT_API_BASE_URL);
  const limiter: RateLimiterOptions = {
    requestsPerMinute: readInteger(
      env,
      "EBIRD_REQUESTS_PER_MINUTE",
      DEFAULT_LIMITER_OPTIONS.requestsPerMinute,
      1,
      600,
    ),
    burst: readInteger(env, "EBIRD_BURST", DEFAULT_LIMITER_OPTIONS.burst, 1, 100),
    maxConcurrent: readInteger(env, "EBIRD_MAX_CONCURRENCY", DEFAULT_LIMITER_OPTIONS.maxConcurrent, 1, 32),
    maxQueue: readInteger(env, "EBIRD_MAX_QUEUE", DEFAULT_LIMITER_OPTIONS.maxQueue, 1, 1000),
  };

  return {
    apiKey,
    apiBaseUrl,
    limiter,
    requestTimeoutMs: readInteger(env, "EBIRD_REQUEST_TIMEOUT_MS", 15_000, 1_000, 120_000),
    maxRetries: readInteger(env, "EBIRD_MAX_RETRIES", 2, 0, 5),
    maxRetryDelayMs: readInteger(env, "EBIRD_MAX_RETRY_DELAY_MS", 30_000, 100, 300_000),
  };
}
