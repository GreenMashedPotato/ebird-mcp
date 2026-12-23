export interface RateLimiterOptions {
    requestsPerMinute: number;
    burst: number;
    maxConcurrent: number;
    maxQueue: number;
}
export interface RateLimiterState {
    tokens: number;
    active: number;
    queued: number;
    cooldownMs: number;
}
export type RateLimiterErrorCode = "QUEUE_FULL" | "ABORTED";
export declare class RateLimiterError extends Error {
    readonly code: RateLimiterErrorCode;
    constructor(code: RateLimiterErrorCode, message: string);
}
/**
 * A process-wide token bucket with a concurrency gate, bounded FIFO queue, and
 * shared cooldown. Time is wall-clock milliseconds; refill arithmetic uses
 * elapsed differences rather than intervals so timer drift does not add tokens.
 *
 * Callers must invoke the returned release function exactly once. Release is
 * idempotent to make `try/finally` safe even if a caller is defensive.
 */
export declare class TokenBucketLimiter {
    private readonly options;
    private tokens;
    private lastRefill;
    private active;
    private cooldownUntil;
    private readonly queue;
    private timer;
    constructor(options: RateLimiterOptions);
    acquire(signal?: AbortSignal): Promise<() => void>;
    /**
     * Stop dispatching for at least `delayMs`, clear accumulated burst credit,
     * and account for the pause in refill time. Used after upstream throttling.
     */
    pauseFor(delayMs: number): void;
    getState(): RateLimiterState;
    private refill;
    private pump;
    private detachAbort;
    private armTimer;
    private disarmTimer;
}
