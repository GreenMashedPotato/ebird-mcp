import { type AppConfig } from "./config.js";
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
/**
 * Parse a Retry-After header expressed as delay-seconds or an HTTP date.
 * Returns undefined for a missing/invalid header and zero for a past date.
 */
export declare function parseRetryAfterMs(value: string | null, nowMs?: number): number | undefined;
/** Exponential backoff (1s, 2s, 4s...) with bounded jitter. */
export declare function computeBackoffMs(attempt: number, maxDelayMs: number, random?: () => number): number;
/**
 * Stateless eBird HTTP client. Credentials live only in this instance's private
 * fields and are sent only in the x-ebirdapitoken header on the configured host.
 * No response cache is kept; every call is subject to the shared RequestGate.
 */
export declare class EbirdClient {
    private readonly apiKey?;
    private readonly apiBaseUrl;
    private readonly gate;
    private readonly fetchImpl;
    private readonly random;
    private readonly requestTimeoutMs;
    private readonly maxRetries;
    private readonly maxRetryDelayMs;
    private readonly userAgent;
    constructor(config: AppConfig, dependencies?: EbirdClientDependencies);
    get<T = unknown>(pathSegments: readonly string[], query?: QueryRecord, options?: EbirdRequestOptions): Promise<T>;
    private buildUrl;
    private buildHeaders;
    private mapNonRetryableError;
    private extractErrorDetail;
    private redactSensitiveText;
    private createAttemptSignal;
}
