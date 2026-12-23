import type { RateLimiterOptions } from "./rate-limiter.js";
export declare const DEFAULT_API_BASE_URL = "https://api.ebird.org/v2";
export declare const VERSION = "0.1.0";
export interface AppConfig {
    apiKey?: string;
    apiBaseUrl: string;
    limiter: RateLimiterOptions;
    requestTimeoutMs: number;
    maxRetries: number;
    maxRetryDelayMs: number;
}
export declare const DEFAULT_LIMITER_OPTIONS: Readonly<RateLimiterOptions>;
export declare function loadConfig(env?: NodeJS.ProcessEnv): AppConfig;
