import assert from "node:assert/strict";
import test from "node:test";
import { RateLimiterError, TokenBucketLimiter } from "../src/rate-limiter.js";

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test("burst permits immediate work, then refills one token per interval", async () => {
  const limiter = new TokenBucketLimiter({
    requestsPerMinute: 6_000, // 1 token / 10 ms
    burst: 2,
    maxConcurrent: 5,
    maxQueue: 10,
  });

  const releaseOne = await limiter.acquire();
  const releaseTwo = await limiter.acquire();
  assert.equal(limiter.getState().active, 2);
  assert.equal(limiter.getState().tokens < 1, true);

  let thirdSettled = false;
  const started = performance.now();
  const third = limiter.acquire().then((release) => {
    thirdSettled = true;
    return release;
  });
  await delay(3);
  assert.equal(thirdSettled, false, "the third call must wait for a refilled token");

  const releaseThree = await third;
  const elapsed = performance.now() - started;
  assert.equal(thirdSettled, true);
  assert.ok(elapsed >= 5, `expected a refill delay, got ${elapsed} ms`);

  releaseOne();
  releaseTwo();
  releaseThree();
  assert.equal(limiter.getState().active, 0);
});

test("maxConcurrent gates dispatch even when the bucket has tokens", async () => {
  const limiter = new TokenBucketLimiter({
    requestsPerMinute: 60_000,
    burst: 5,
    maxConcurrent: 2,
    maxQueue: 10,
  });
  const releaseOne = await limiter.acquire();
  const releaseTwo = await limiter.acquire();

  let thirdSettled = false;
  const third = limiter.acquire().then((release) => {
    thirdSettled = true;
    return release;
  });
  await delay(5);
  assert.equal(thirdSettled, false, "a concurrency slot is required");
  assert.equal(limiter.getState().queued, 1);

  releaseOne();
  const releaseThree = await third;
  assert.equal(thirdSettled, true);
  releaseTwo();
  releaseThree();
  assert.equal(limiter.getState().active, 0);
});

test("queue overflow fails fast with QUEUE_FULL and leaves the queued call intact", async () => {
  const limiter = new TokenBucketLimiter({
    requestsPerMinute: 60_000,
    burst: 5,
    maxConcurrent: 1,
    maxQueue: 1,
  });
  const releaseOne = await limiter.acquire();
  const second = limiter.acquire();
  await assert.rejects(
    limiter.acquire(),
    (error: unknown) => error instanceof RateLimiterError && error.code === "QUEUE_FULL",
  );

  releaseOne();
  const releaseTwo = await second;
  releaseTwo();
  assert.equal(limiter.getState().active, 0);
});

test("aborting a queued caller removes it and reports ABORTED", async () => {
  const limiter = new TokenBucketLimiter({
    requestsPerMinute: 60_000,
    burst: 5,
    maxConcurrent: 1,
    maxQueue: 5,
  });
  const releaseOne = await limiter.acquire();
  const controller = new AbortController();
  const queued = limiter.acquire(controller.signal);
  assert.equal(limiter.getState().queued, 1);

  controller.abort();
  await assert.rejects(
    queued,
    (error: unknown) => error instanceof RateLimiterError && error.code === "ABORTED",
  );
  assert.equal(limiter.getState().queued, 0);
  releaseOne();

  let releaseAfterCancel: (() => void) | undefined;
  try {
    releaseAfterCancel = await limiter.acquire(controller.signal);
  } catch (error) {
    assert.ok(error instanceof RateLimiterError);
    assert.equal(error.code, "ABORTED");
  }
  assert.equal(releaseAfterCancel, undefined, "an already-aborted signal cannot obtain a permit");
});

test("pauseFor clears burst credit, blocks dispatch, and delays the next permit", async () => {
  const limiter = new TokenBucketLimiter({
    requestsPerMinute: 6_000, // 1 token / 10 ms
    burst: 5,
    maxConcurrent: 5,
    maxQueue: 10,
  });
  assert.equal(limiter.getState().tokens, 5);

  limiter.pauseFor(70);
  const pausedState = limiter.getState();
  assert.equal(pausedState.tokens, 0);
  assert.ok(pausedState.cooldownMs > 0);

  let settled = false;
  const started = performance.now();
  const permit = limiter.acquire().then((release) => {
    settled = true;
    return release;
  });
  await delay(25);
  assert.equal(settled, false, "no caller may dispatch during the shared cooldown");

  const release = await permit;
  const elapsed = performance.now() - started;
  assert.ok(elapsed >= 55, `expected the cooldown to be respected, got ${elapsed} ms`);
  release();
});

test("release is idempotent and never under-counts active work", async () => {
  const limiter = new TokenBucketLimiter({
    requestsPerMinute: 600,
    burst: 2,
    maxConcurrent: 1,
    maxQueue: 1,
  });
  const release = await limiter.acquire();
  assert.equal(limiter.getState().active, 1);
  release();
  release();
  assert.equal(limiter.getState().active, 0);
  assert.equal(limiter.getState().queued, 0);
});

test("constructor rejects nonsensical limiter options", () => {
  assert.throws(
    () => new TokenBucketLimiter({ requestsPerMinute: 0, burst: 1, maxConcurrent: 1, maxQueue: 1 }),
    /requestsPerMinute/,
  );
  assert.throws(
    () => new TokenBucketLimiter({ requestsPerMinute: 60, burst: 0, maxConcurrent: 1, maxQueue: 1 }),
    /burst/,
  );
  assert.throws(
    () => new TokenBucketLimiter({ requestsPerMinute: 60, burst: 1, maxConcurrent: 0, maxQueue: 1 }),
    /maxConcurrent/,
  );
  assert.throws(
    () => new TokenBucketLimiter({ requestsPerMinute: 60, burst: 1, maxConcurrent: 1, maxQueue: 0 }),
    /maxQueue/,
  );
});
