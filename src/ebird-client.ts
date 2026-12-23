import { VERSION, type AppConfig } from "./config.js";
import { abortError, EbirdError, isAbortError } from "./errors.js";
import { RateLimiterError, TokenBucketLimiter } from "./rate-limiter.js";

export type QueryScalar = string | number | boolean;
export type QueryValue = QueryScalar | readonly QueryScalar[] | undefined;
export type QueryRecord = Record<string, QueryValue>;

export interface EbirdRequestOptions {
  signal?: AbortSignal;
  acceptLanguage?: string;
}

/** The part of the process-wide limiter the HTTP client needs. */
export interface RequestGate {
  acquire(signal?: AbortSignal): Promise<() => void>;
  pauseFor(delayMs: number): void;
}

export interface EbirdClientDependencies {
  fetchImpl?: typeof fetch;
  gate?: RequestGate;
  random?: () => number;
}

interface RawResponse {
  status: number;
  ok: boolean;
  headers: Headers;
  bodyText: string;
}

const MAX_DETAIL_LENGTH = 300;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

/**
 * Parse a Retry-After header expressed as delay-seconds or an HTTP date.
 * Returns undefined for a missing/invalid header and zero for a past date.
 */
export function parseRetryAfterMs(value: string | null, nowMs: number = Date.now()): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return undefined;
    return Math.min(seconds * 1000, Number.MAX_SAFE_INTEGER);
  }

  // Date.parse is deliberately permissive (for example it accepts "-1" as a
  // year), so require an alphabetic HTTP-date form before consulting it.
  if (!/[A-Za-z]{3}/.test(trimmed)) return undefined;
  const dateMs = Date.parse(trimmed);
  if (Number.isNaN(dateMs)) return undefined;
  return Math.max(0, dateMs - nowMs);
}

/** Exponential backoff (1s, 2s, 4s...) with bounded jitter. */
export function computeBackoffMs(attempt: number, maxDelayMs: number, random: () => number = Math.random): number {
  const base = 1_000 * 2 ** Math.max(0, attempt);
  const sampled = random();
  const unit = Number.isFinite(sampled) ? Math.min(1, Math.max(0, sampled)) : 0;
  const jitter = Math.floor(unit * Math.min(250, base * 0.25));
  return Math.min(maxDelayMs, base + jitter);
}

function normalizeQueryValue(value: QueryScalar | readonly QueryScalar[]): string {
  if (Array.isArray(value)) return value.map(String).join(",");
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

/**
 * Stateless eBird HTTP client. Credentials live only in this instance's private
 * fields and are sent only in the x-ebirdapitoken header on the configured host.
 * No response cache is kept; every call is subject to the shared RequestGate.
 */
export class EbirdClient {
  private readonly apiKey?: string;
  private readonly apiBaseUrl: string;
  private readonly gate: RequestGate;
  private readonly fetchImpl: typeof fetch;
  private readonly random: () => number;
  private readonly requestTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly maxRetryDelayMs: number;
  private readonly userAgent: string;

  constructor(config: AppConfig, dependencies: EbirdClientDependencies = {}) {
    this.apiKey = config.apiKey;
    this.apiBaseUrl = config.apiBaseUrl;
    this.gate = dependencies.gate ?? new TokenBucketLimiter(config.limiter);
    this.fetchImpl = dependencies.fetchImpl ?? globalThis.fetch;
    this.random = dependencies.random ?? Math.random;
    this.requestTimeoutMs = config.requestTimeoutMs;
    this.maxRetries = config.maxRetries;
    this.maxRetryDelayMs = config.maxRetryDelayMs;
    this.userAgent = `ebird-mcp/${VERSION} (+https://github.com/GreenMashedPotato/ebird-mcp)`;

    if (typeof this.fetchImpl !== "function") {
      throw new EbirdError("No fetch implementation is available. Use Node.js 20.19 or newer.", {
        code: "CONFIG",
      });
    }
  }

  async get<T = unknown>(
    pathSegments: readonly string[],
    query: QueryRecord = {},
    options: EbirdRequestOptions = {},
  ): Promise<T> {
    if (
      pathSegments.length === 0 ||
      pathSegments.some((segment) => segment.length === 0 || segment === "." || segment === "..")
    ) {
      throw new EbirdError("Internal endpoint error: path segments must be non-empty.", { code: "CONFIG" });
    }
    if (options.acceptLanguage !== undefined && /[\r\n\t\0]/.test(options.acceptLanguage)) {
      throw new EbirdError("Invalid Accept-Language value.", { code: "INVALID_INPUT" });
    }

    const url = this.buildUrl(pathSegments, query);
    const endpoint = pathSegments.map(encodeURIComponent).join("/");
    const { signal } = options;

    for (let attempt = 0; ; attempt += 1) {
      if (signal?.aborted) {
        throw new EbirdError("Request cancelled.", { code: "ABORTED", cause: abortError() });
      }

      let release: () => void;
      try {
        release = await this.gate.acquire(signal);
      } catch (error) {
        if (error instanceof RateLimiterError) {
          if (error.code === "ABORTED") {
            throw new EbirdError("Request cancelled while waiting for the eBird rate limiter.", {
              code: "ABORTED",
              cause: error,
            });
          }
          throw new EbirdError(error.message, { code: "QUEUE_FULL", cause: error });
        }
        if (isAbortError(error)) {
          throw new EbirdError("Request cancelled while waiting for the eBird rate limiter.", {
            code: "ABORTED",
            cause: error,
          });
        }
        throw new EbirdError("Could not obtain a local eBird request permit.", { cause: error });
      }

      let raw: RawResponse | undefined;
      let transportError: unknown;
      let timedOut = false;
      const attemptControl = this.createAttemptSignal(signal);
      try {
        const response = await this.fetchImpl(url, {
          method: "GET",
          headers: this.buildHeaders(options.acceptLanguage),
          redirect: "manual",
          credentials: "omit",
          signal: attemptControl.signal,
        });
        const bodyText = await response.text();
        raw = {
          status: response.status,
          ok: response.ok,
          headers: response.headers,
          bodyText,
        };
      } catch (error) {
        transportError = error;
        timedOut = attemptControl.didTimeout();
      } finally {
        attemptControl.dispose();
        release();
      }

      if (raw === undefined) {
        if (signal?.aborted) {
          throw new EbirdError("Request cancelled.", { code: "ABORTED", cause: transportError });
        }
        if (attempt < this.maxRetries) {
          this.gate.pauseFor(computeBackoffMs(attempt, this.maxRetryDelayMs, this.random));
          continue;
        }
        if (timedOut) {
          throw new EbirdError(
            `eBird did not respond within ${this.requestTimeoutMs} ms for ${endpoint} after ${attempt + 1} attempt(s).`,
            { code: "TIMEOUT", cause: transportError },
          );
        }
        throw new EbirdError(
          `Could not reach eBird for ${endpoint} after ${attempt + 1} attempt(s). Check network connectivity and retry.`,
          { code: "NETWORK", cause: transportError },
        );
      }

      if (raw.ok) {
        if (raw.status === 204 || raw.bodyText.trim() === "") {
          return null as T;
        }
        try {
          return JSON.parse(raw.bodyText) as T;
        } catch (error) {
          throw new EbirdError(`eBird returned an invalid JSON response for ${endpoint}.`, {
            code: "INVALID_RESPONSE",
            status: raw.status,
            cause: error,
          });
        }
      }

      if (RETRYABLE_STATUS.has(raw.status)) {
        const retryAfterMs = parseRetryAfterMs(raw.headers.get("retry-after"));
        const delayMs =
          retryAfterMs ?? computeBackoffMs(attempt, this.maxRetryDelayMs, this.random);

        // Pause all callers even on the final attempt, or when a server-requested
        // delay is too long to wait here. This is a shared circuit breaker.
        this.gate.pauseFor(delayMs);

        if (retryAfterMs !== undefined && retryAfterMs > this.maxRetryDelayMs) {
          throw new EbirdError(
            `eBird requested a ${Math.ceil(retryAfterMs / 1000)} second wait before retrying (HTTP ${raw.status}). ` +
              `This exceeds the local EBIRD_MAX_RETRY_DELAY_MS cap of ${this.maxRetryDelayMs} ms, so the call was not retried. Retry later.`,
            {
              code: "UPSTREAM",
              status: raw.status,
              retryAfterMs,
            },
          );
        }

        if (attempt < this.maxRetries) continue;

        if (raw.status === 429) {
          throw new EbirdError(
            `eBird rate-limited this server (HTTP 429) after ${attempt + 1} attempt(s). A cooldown has been applied; retry later.`,
            { code: "UPSTREAM", status: raw.status, retryAfterMs },
          );
        }
        throw new EbirdError(
          `eBird is temporarily unavailable (HTTP ${raw.status}) for ${endpoint} after ${attempt + 1} attempt(s). Try again later.`,
          { code: "UPSTREAM", status: raw.status, retryAfterMs },
        );
      }

      throw this.mapNonRetryableError(raw, endpoint);
    }
  }

  private buildUrl(pathSegments: readonly string[], query: QueryRecord): URL {
    const path = pathSegments.map(encodeURIComponent).join("/");
    const url = new URL(path, this.apiBaseUrl);
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) continue;
      url.searchParams.set(key, normalizeQueryValue(value));
    }
    return url;
  }

  private buildHeaders(acceptLanguage?: string): Headers {
    const headers = new Headers({
      Accept: "application/json",
      "User-Agent": this.userAgent,
    });
    if (this.apiKey !== undefined) {
      // Header-only authentication keeps the key out of URLs and access logs.
      headers.set("x-ebirdapitoken", this.apiKey);
    }
    if (acceptLanguage !== undefined) {
      headers.set("Accept-Language", acceptLanguage);
    }
    return headers;
  }

  private mapNonRetryableError(raw: RawResponse, endpoint: string): EbirdError {
    const { status } = raw;
    if (status === 401 || status === 403) {
      return new EbirdError(
        `eBird rejected the API credentials (HTTP ${status}). Check EBIRD_API_KEY; a missing, placeholder, or invalid key will not work.`,
        { code: "UPSTREAM", status },
      );
    }
    if (status === 404) {
      return new EbirdError(
        `eBird returned HTTP 404 (not found) for ${endpoint}. Check the region, location, species, or checklist identifier.`,
        { code: "UPSTREAM", status },
      );
    }
    if (status === 410) {
      return new EbirdError(
        `eBird returned HTTP 410 (gone) for ${endpoint}. Hotspot info is available only for valid hotspots; private locations and invalid IDs are not available.`,
        { code: "UPSTREAM", status },
      );
    }
    if (status >= 300 && status < 400) {
      return new EbirdError(
        `eBird returned an unexpected redirect (HTTP ${status}). Redirects are not followed so the API key cannot be forwarded to another host.`,
        { code: "UPSTREAM", status },
      );
    }

    const detail = this.extractErrorDetail(raw);
    if (status === 400 || status === 422) {
      return new EbirdError(
        `eBird rejected the request (HTTP ${status}) for ${endpoint}. Check the documented parameter ranges and identifiers.${detail ? ` Upstream detail: ${detail}` : ""}`,
        { code: "UPSTREAM", status },
      );
    }
    return new EbirdError(
      `eBird returned HTTP ${status} for ${endpoint}.${detail ? ` Upstream detail: ${detail}` : ""}`,
      { code: "UPSTREAM", status },
    );
  }

  private extractErrorDetail(raw: RawResponse): string | undefined {
    if (!raw.bodyText || /text\/html/i.test(raw.headers.get("content-type") ?? "")) return undefined;

    let candidate = raw.bodyText;
    try {
      const parsed: unknown = JSON.parse(raw.bodyText);
      if (typeof parsed === "string") {
        candidate = parsed;
      } else if (parsed !== null && typeof parsed === "object") {
        const record = parsed as Record<string, unknown>;
        for (const key of ["message", "error", "detail"]) {
          if (typeof record[key] === "string") {
            candidate = record[key];
            break;
          }
        }
      }
    } catch {
      // Plain-text upstream errors are handled below, after sanitization and truncation.
    }

    const cleaned = this.redactSensitiveText(
      candidate
        .replace(/<[^>]*>/g, " ")
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    );
    if (cleaned === "") return undefined;
    return cleaned.length > MAX_DETAIL_LENGTH ? `${cleaned.slice(0, MAX_DETAIL_LENGTH)}…` : cleaned;
  }

  private redactSensitiveText(text: string): string {
    let redacted = text;
    if (this.apiKey) {
      redacted = redacted.split(this.apiKey).join("[redacted]");
    }
    return redacted.replace(
      /(x-ebirdapitoken|authorization)\s*[:=]\s*[^\s,;]+/gi,
      "$1: [redacted]",
    );
  }

  private createAttemptSignal(parent?: AbortSignal): {
    signal: AbortSignal;
    didTimeout: () => boolean;
    dispose: () => void;
  } {
    const controller = new AbortController();
    let timedOut = false;

    const onParentAbort = (): void => controller.abort();
    if (parent?.aborted) {
      controller.abort();
    } else {
      parent?.addEventListener("abort", onParentAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.requestTimeoutMs);

    return {
      signal: controller.signal,
      didTimeout: () => timedOut,
      dispose: () => {
        clearTimeout(timer);
        parent?.removeEventListener("abort", onParentAbort);
      },
    };
  }
}
