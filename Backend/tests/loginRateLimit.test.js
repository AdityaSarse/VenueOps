import { describe, expect, it } from 'vitest';

import {
  LOGIN_IP_LIMIT,
  LOGIN_PAIR_LIMIT,
  LOGIN_WINDOW_MS,
  buildLoginRateLimitKeys,
  createLoginRateLimiter,
} from '../src/modules/auth/auth.rateLimit.js';
import { createFakeRedis } from './helpers/fakeRedis.js';

const IP = '203.0.113.10';

function makeLimiter() {
  const redis = createFakeRedis();
  return { redis, limiter: createLoginRateLimiter({ redis }) };
}

describe('login rate limit keys', () => {
  it('hashes a normalized email and IP without storing either value in the key', () => {
    const first = buildLoginRateLimitKeys(' User@Example.COM ', IP);
    const second = buildLoginRateLimitKeys('user@example.com', IP);
    const otherIp = buildLoginRateLimitKeys('user@example.com', '203.0.113.11');

    expect(first).toEqual(second);
    expect(first.pairKey).toMatch(/^auth:login:fail:pair:[a-f0-9]{64}$/);
    expect(first.ipKey).toMatch(/^auth:login:fail:ip:[a-f0-9]{64}$/);
    expect(first.pairKey).not.toContain('user@example.com');
    expect(first.pairKey).not.toContain(IP);
    expect(first.ipKey).not.toContain(IP);
    expect(otherIp.pairKey).not.toBe(first.pairKey);
  });
});

describe('login rate limiter', () => {
  it('allows attempts below both ceilings', async () => {
    const { limiter } = makeLimiter();

    await limiter.check({ email: 'user@example.com', ip: IP });

    for (let attempt = 1; attempt < LOGIN_PAIR_LIMIT; attempt += 1) {
      await limiter.recordFailure({ email: 'user@example.com', ip: IP });
      await limiter.check({ email: 'user@example.com', ip: IP });
    }
  });

  it('blocks after five failures for the same email and IP', async () => {
    const { redis, limiter } = makeLimiter();
    const email = 'user@example.com';

    for (let attempt = 0; attempt < LOGIN_PAIR_LIMIT; attempt += 1) {
      await limiter.recordFailure({ email, ip: IP });
    }

    const keys = buildLoginRateLimitKeys(email, IP);
    expect(await redis.get(keys.pairKey)).toBe(String(LOGIN_PAIR_LIMIT));

    await expect(limiter.check({ email, ip: IP })).rejects.toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many login attempts. Try again later.',
      details: { retryAfterSeconds: expect.any(Number) },
    });
  });

  it('blocks the IP ceiling across different emails', async () => {
    const { redis, limiter } = makeLimiter();

    for (let attempt = 0; attempt < LOGIN_IP_LIMIT; attempt += 1) {
      await limiter.recordFailure({ email: `user${attempt}@example.com`, ip: IP });
    }

    const keys = buildLoginRateLimitKeys('fresh@example.com', IP);
    expect(await redis.get(keys.ipKey)).toBe(String(LOGIN_IP_LIMIT));

    await expect(
      limiter.check({ email: 'fresh@example.com', ip: IP }),
    ).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED' });
  });

  it('sets a TTL atomically, preserves it on later failures, and expires it', async () => {
    const { redis, limiter } = makeLimiter();
    const email = 'user@example.com';
    const keys = buildLoginRateLimitKeys(email, IP);

    await limiter.recordFailure({ email, ip: IP });
    const firstTtl = await redis.pttl(keys.pairKey);
    expect(firstTtl).toBeGreaterThan(0);
    expect(firstTtl).toBeLessThanOrEqual(LOGIN_WINDOW_MS);

    redis.advance(5 * 60 * 1000);
    await limiter.recordFailure({ email, ip: IP });
    const secondTtl = await redis.pttl(keys.pairKey);
    expect(secondTtl).toBeLessThan(firstTtl);
    expect(secondTtl).toBeLessThanOrEqual(LOGIN_WINDOW_MS - 5 * 60 * 1000);

    redis.advance(LOGIN_WINDOW_MS);
    await limiter.check({ email, ip: IP });
    expect(await redis.pttl(keys.pairKey)).toBe(-2);
    expect(await redis.pttl(keys.ipKey)).toBe(-2);
  });

  it('clears both counters after a successful login', async () => {
    const { redis, limiter } = makeLimiter();
    const email = 'user@example.com';

    for (let attempt = 0; attempt < LOGIN_PAIR_LIMIT; attempt += 1) {
      await limiter.recordFailure({ email, ip: IP });
    }

    await limiter.reset({ email, ip: IP });
    await limiter.check({ email, ip: IP });

    const keys = buildLoginRateLimitKeys(email, IP);
    expect(await redis.get(keys.pairKey)).toBeNull();
    expect(await redis.get(keys.ipKey)).toBeNull();
  });

  it('fails closed when Redis is unavailable', async () => {
    const { redis, limiter } = makeLimiter();
    const failure = new Error('redis://user:pass@127.0.0.1:6379 unavailable');
    redis.failWith(failure);

    const expected = {
      status: 503,
      code: 'LOGIN_UNAVAILABLE',
      message: 'Login is temporarily unavailable.',
    };

    await expect(limiter.check({ email: 'user@example.com', ip: IP })).rejects.toMatchObject(
      expected,
    );
    await expect(
      limiter.recordFailure({ email: 'user@example.com', ip: IP }),
    ).rejects.toMatchObject(expected);
    await expect(limiter.reset({ email: 'user@example.com', ip: IP })).rejects.toMatchObject(
      expected,
    );
  });
});
