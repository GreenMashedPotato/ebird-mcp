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

interface Waiter {
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export type RateLimiterErrorCode = "QUEUE_FULL" | "ABORTED";

export class RateLimiterError extends Error {
  readonly code: RateLimiterErrorCode;

  constructor(code: RateLimiterErrorCode, message: string) {
    super(message);
    this.name = "RateLimiterError";
    this.code = code;
  }
}

interface NormalizedLimiterOptions extends RateLimiterOptions {
  refillPerMs: number;
  maxCooldownMs: number;
}

function normalizeOptions(options: RateLimiterOptions): NormalizedLimiterOptions {
  const requestsPerMinute = options.requestsPerMinute;
  const burst = options.burst;
  const maxConcurrent = options.maxConcurrent;
  const maxQueue = options.maxQueue;

  if (!Number.isFinite(requestsPerMinute) || requestsPerMinute <= 0) {
    throw new RangeError("requestsPerMinute must be a positive finite number");
  }
  if (!Number.isInteger(burst) || burst < 1) {
    throw new RangeError("burst must be a positive integer");
  }
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
    throw new RangeError("maxConcurrent must be a positive integer");
  }
  if (!Number.isInteger(maxQueue) || maxQueue < 1) {
    throw new RangeError("maxQueue must be a positive integer");
  }

  return {
    requestsPerMinute,
    burst,
    maxConcurrent,
    maxQueue,
    refillPerMs: requestsPerMinute / 60_000,
    // A bad upstream value must not overflow a Node timer or park the process forever.
    maxCooldownMs: 60 * 60 * 1000,
  };
}

/**
 * A process-wide token bucket with a concurrency gate, bounded FIFO queue, and
 * shared cooldown. Time is wall-clock milliseconds; refill arithmetic uses
 * elapsed differences rather than intervals so timer drift does not add tokens.
 *
 * Callers must invoke the returned release function exactly once. Release is
 * idempotent to make `try/finally` safe even if a caller is defensive.
 */
export class TokenBucketLimiter {
  private readonly options: NormalizedLimiterOptions;
  private tokens: number;
  private lastRefill: number;
  private active = 0;
  private cooldownUntil = 0;
  private readonly queue: Waiter[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: RateLimiterOptions) {
    this.options = normalizeOptions(options);
    this.tokens = this.options.burst;
    this.lastRefill = Date.now();
  }

  acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(
        new RateLimiterError("ABORTED", "Request cancelled while waiting for the eBird rate limiter."),
      );
    }
    if (this.queue.length >= this.options.maxQueue) {
      return Promise.reject(
        new RateLimiterError(
          "QUEUE_FULL",
          `Local eBird request queue is full (${this.options.maxQueue} waiting). Wait a moment before trying again.`,
        ),
      );
    }

    return new Promise<() => void>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, signal };
      if (signal) {
        waiter.onAbort = () => {
          const index = this.queue.indexOf(waiter);
          if (index >= 0) {
            this.queue.splice(index, 1);
            this.detachAbort(waiter);
            reject(
              new RateLimiterError("ABORTED", "Request cancelled while waiting for the eBird rate limiter."),
            );
            this.pump();
          }
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      this.queue.push(waiter);
      this.pump();
    });
  }

  /**
   * Stop dispatching for at least `delayMs`, clear accumulated burst credit,
   * and account for the pause in refill time. Used after upstream throttling.
   */
  pauseFor(delayMs: number): void {
    if (!Number.isFinite(delayMs) || delayMs <= 0) return;
    const boundedDelay = Math.min(delayMs, this.options.maxCooldownMs);
    const now = Date.now();
    const until = now + boundedDelay;
    if (until > this.cooldownUntil) {
      this.cooldownUntil = until;
      this.tokens = 0;
      // No token credit accrues during a server-requested cooldown. Refill starts
      // again at the normal rate when the cooldown ends.
      this.lastRefill = until;
    }
    this.pump();
  }

  getState(): RateLimiterState {
    this.refill(Date.now());
    return {
      tokens: this.tokens,
      active: this.active,
      queued: this.queue.length,
      cooldownMs: Math.max(0, this.cooldownUntil - Date.now()),
    };
  }

  private refill(now: number): void {
    const elapsed = Math.max(0, now - this.lastRefill);
    if (elapsed === 0) return;
    this.tokens = Math.min(this.options.burst, this.tokens + elapsed * this.options.refillPerMs);
    this.lastRefill = now;
  }

  private pump(): void {
    this.disarmTimer();
    const now = Date.now();

    if (now < this.cooldownUntil) {
      this.armTimer(this.cooldownUntil - now);
      return;
    }

    this.refill(now);

    while (
      this.queue.length > 0 &&
      this.active < this.options.maxConcurrent &&
      this.tokens >= 1
    ) {
      const waiter = this.queue.shift()!;
      if (waiter.signal?.aborted) {
        this.detachAbort(waiter);
        waiter.reject(
          new RateLimiterError("ABORTED", "Request cancelled while waiting for the eBird rate limiter."),
        );
        continue;
      }

      this.detachAbort(waiter);
      this.tokens -= 1;
      this.active += 1;

      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        this.active -= 1;
        this.pump();
      };
      waiter.resolve(release);
    }

    if (this.queue.length === 0 || this.active >= this.options.maxConcurrent) {
      return;
    }

    // A queued caller is waiting, a concurrency slot is free, but a whole token
    // has not accumulated yet. Wake up when the next whole token is available.
    const missingTokens = 1 - this.tokens;
    const delayMs = Math.max(1, Math.ceil(missingTokens / this.options.refillPerMs));
    this.armTimer(delayMs);
  }

  private detachAbort(waiter: Waiter): void {
    if (waiter.signal && waiter.onAbort) {
      waiter.signal.removeEventListener("abort", waiter.onAbort);
    }
    waiter.onAbort = undefined;
  }

  private armTimer(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.pump();
    }, delayMs);
  }

  private disarmTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
}
