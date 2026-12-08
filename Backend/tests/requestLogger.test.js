import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';

function makeLogger() {
  const calls = { error: [], warn: [], info: [], debug: [], trace: [], fatal: [] };

  function build() {
    return {
      levels: {
        values: {
          trace: 10,
          debug: 20,
          info: 30,
          warn: 40,
          error: 50,
          fatal: 60,
          silent: Infinity,
        },
      },
      child() {
        return build();
      },
      trace: (...args) => calls.trace.push(args),
      debug: (...args) => calls.debug.push(args),
      info: (...args) => calls.info.push(args),
      warn: (...args) => calls.warn.push(args),
      error: (...args) => calls.error.push(args),
      fatal: (...args) => calls.fatal.push(args),
    };
  }

  return { logger: build(), calls };
}

function makeApp() {
  const { logger, calls } = makeLogger();
  const app = createApp({
    config: { CORS_ORIGIN: 'http://127.0.0.1:5173' },
    logger,
    pool: { query: vi.fn().mockResolvedValue({ rows: [] }) },
    redis: { ping: vi.fn().mockResolvedValue('PONG') },
  });
  return { app, calls };
}

describe('request logging', () => {
  it('logs only method, url, statusCode, responseTime and requestId', async () => {
    const { app, calls } = makeApp();

    const response = await request(app)
      .get('/missing')
      .set('x-request-id', 'log-request-01')
      .set('authorization', 'Bearer secret-token')
      .set('cookie', 'session=secret-cookie');

    await new Promise((resolve) => setImmediate(resolve));

    expect(response.status).toBe(404);

    const [logObject] = calls.warn.at(-1);
    expect(Object.keys(logObject).sort()).toEqual([
      'method',
      'requestId',
      'responseTime',
      'statusCode',
      'url',
    ]);
    expect(logObject.method).toBe('GET');
    expect(logObject.url).toBe('/missing');
    expect(logObject.statusCode).toBe(404);
    expect(logObject.requestId).toBe('log-request-01');
    expect(typeof logObject.responseTime).toBe('number');

    const serialized = JSON.stringify(calls);
    expect(serialized).not.toContain('secret-token');
    expect(serialized).not.toContain('secret-cookie');
    expect(serialized).not.toContain('authorization');
    expect(serialized).not.toContain('cookie');
  });
});
