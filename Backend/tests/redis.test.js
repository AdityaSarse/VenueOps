import { describe, it, expect } from 'vitest';
import { buildRedisOptions, createConnectionLogger } from '../src/db/redis.js';

function makeLogger() {
  const calls = { error: [], info: [] };
  return {
    calls,
    logger: {
      error: (...args) => calls.error.push(args),
      info: (...args) => calls.info.push(args),
    },
  };
}

describe('buildRedisOptions', () => {
  it('disables the offline queue and bounds per-request retries', () => {
    const options = buildRedisOptions();
    expect(options.enableOfflineQueue).toBe(false);
    expect(options.maxRetriesPerRequest).toBe(3);
  });

  it('retries forever with a capped delay and never returns a non-number', () => {
    const options = buildRedisOptions();

    expect(options.retryStrategy(1)).toBe(200);
    expect(options.retryStrategy(10)).toBe(2000);
    expect(options.retryStrategy(1000)).toBe(2000);

    for (const times of [1, 5, 50, 5000]) {
      const delay = options.retryStrategy(times);
      expect(typeof delay).toBe('number');
      expect(delay).toBeLessThanOrEqual(2000);
    }
  });
});

describe('createConnectionLogger', () => {
  it('logs the first error, then at most once per 30s, and one restored line', () => {
    const { logger, calls } = makeLogger();
    let time = 0;
    const { onError, onReady } = createConnectionLogger(logger, {
      now: () => time,
      throttleMs: 30000,
    });
    const failure = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6379'), {
      code: 'ECONNREFUSED',
    });

    onError(failure);
    onError(failure);
    time = 29999;
    onError(failure);
    expect(calls.error).toHaveLength(1);

    time = 30000;
    onError(failure);
    expect(calls.error).toHaveLength(2);

    onReady();
    expect(calls.info).toHaveLength(1);
    expect(calls.info[0][0]).toBe('Redis connection restored');

    onError(failure);
    expect(calls.error).toHaveLength(3);

    onReady();
    expect(calls.info).toHaveLength(2);
  });

  it('logs only an error code and a sanitized message, never the error object', () => {
    const { logger, calls } = makeLogger();
    const { onError } = createConnectionLogger(logger, { now: () => 0 });
    const failure = new Error('failed for redis://user:pass@127.0.0.1:6379');

    onError(failure);

    const [logObject] = calls.error[0];
    expect(Object.keys(logObject).sort()).toEqual(['errorCode', 'errorMessage']);
    expect(logObject.errorMessage).toContain('failed for');
    expect(JSON.stringify(logObject)).not.toContain('redis://');
    expect(JSON.stringify(logObject)).not.toContain('user:pass');
  });

  it('does not log an info line on the initial ready', () => {
    const { logger, calls } = makeLogger();
    const { onReady } = createConnectionLogger(logger, { now: () => 0 });

    onReady();

    expect(calls.info).toHaveLength(0);
  });
});
