import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  LOGIN_IP_LIMIT,
  LOGIN_PAIR_LIMIT,
  LOGIN_WINDOW_MS,
  buildLoginRateLimitKeys,
  createLoginRateLimiter,
} from '../../src/modules/auth/auth.rateLimit.js';

const REDIS_URL = process.env.TEST_REDIS_URL;
const RUN = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const describeRedis = REDIS_URL ? describe : describe.skip;

describeRedis('login rate limiter against Redis', () => {
  let redis;
  let limiter;
  const keysToClear = [];

  function trackKeys(email, ip) {
    const keys = buildLoginRateLimitKeys(email, ip);
    keysToClear.push(keys.pairKey, keys.ipKey);
    return keys;
  }

  beforeAll(async () => {
    redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 2 });
    await redis.ping();
    limiter = createLoginRateLimiter({ redis });
  });

  afterAll(async () => {
    if (redis) {
      if (keysToClear.length > 0) {
        await redis.del(...keysToClear);
      }
      await redis.quit();
    }
  });

  it('sets both counters and expiries on the first failure', async () => {
    const email = `first-${RUN}@example.com`;
    const ip = '203.0.113.10';
    const keys = trackKeys(email, ip);

    await limiter.recordFailure({ email, ip });

    expect(await redis.get(keys.pairKey)).toBe('1');
    expect(await redis.get(keys.ipKey)).toBe('1');

    const pairTtl = await redis.pttl(keys.pairKey);
    const ipTtl = await redis.pttl(keys.ipKey);
    expect(pairTtl).toBeGreaterThan(0);
    expect(pairTtl).toBeLessThanOrEqual(LOGIN_WINDOW_MS);
    expect(ipTtl).toBeGreaterThan(0);
    expect(ipTtl).toBeLessThanOrEqual(LOGIN_WINDOW_MS);
  });

  it('keeps a fixed window and does not extend the expiry on later failures', async () => {
    const email = `fixed-${RUN}@example.com`;
    const ip = '203.0.113.11';
    const keys = trackKeys(email, ip);

    await limiter.recordFailure({ email, ip });
    const first = await redis.pttl(keys.pairKey);

    await sleep(1100);
    await limiter.recordFailure({ email, ip });
    const second = await redis.pttl(keys.pairKey);

    expect(second).toBeLessThan(first);
    expect(second).toBeGreaterThan(0);
  });

  it('blocks after the pair limit', async () => {
    const email = `pair-${RUN}@example.com`;
    const ip = '203.0.113.12';
    const keys = trackKeys(email, ip);

    for (let attempt = 0; attempt < LOGIN_PAIR_LIMIT; attempt += 1) {
      await limiter.recordFailure({ email, ip });
    }

    expect(await redis.get(keys.pairKey)).toBe(String(LOGIN_PAIR_LIMIT));
    await expect(limiter.check({ email, ip })).rejects.toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
    });
  });

  it('enforces the IP ceiling across different emails', async () => {
    const ip = '203.0.113.13';

    for (let attempt = 0; attempt < LOGIN_IP_LIMIT; attempt += 1) {
      const email = `bulk-${RUN}-${attempt}@example.com`;
      trackKeys(email, ip);
      await limiter.recordFailure({ email, ip });
    }

    const email = `probe-${RUN}@example.com`;
    const keys = trackKeys(email, ip);
    expect(await redis.get(keys.ipKey)).toBe(String(LOGIN_IP_LIMIT));
    await expect(limiter.check({ email, ip })).rejects.toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
    });
  });
});
