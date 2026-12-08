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

function makeApp({ pool, redis }) {
  const { logger, calls } = makeLogger();
  const app = createApp({
    config: { CORS_ORIGIN: 'http://127.0.0.1:5173' },
    logger,
    pool,
    redis,
  });
  return { app, calls };
}

describe('GET /health', () => {
  it('returns 200 ok when both dependencies are up', async () => {
    const { app } = makeApp({
      pool: { query: vi.fn().mockResolvedValue({ rows: [{ ok: 1 }] }) },
      redis: { ping: vi.fn().mockResolvedValue('PONG') },
    });

    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: 'ok',
      dependencies: { postgres: 'up', redis: 'up' },
    });
  });

  it('returns 503 naming the down dependency and logs without a connection string', async () => {
    const failure = Object.assign(
      new Error('connection refused for redis://user:pass@127.0.0.1:6379'),
      { code: 'ECONNREFUSED' },
    );
    const { app, calls } = makeApp({
      pool: { query: vi.fn().mockResolvedValue({ rows: [{ ok: 1 }] }) },
      redis: { ping: vi.fn().mockRejectedValue(failure) },
    });

    const response = await request(app).get('/health').set('x-request-id', 'request-0001');

    expect(response.status).toBe(503);
    expect(response.body.status).toBe('degraded');
    expect(response.body.dependencies).toEqual({ postgres: 'up', redis: 'down' });

    const [logObject] = calls.warn.at(-1);
    expect(logObject.dependency).toBe('redis');
    expect(logObject.requestId).toBe('request-0001');
    expect(logObject.errorCode).toBe('ECONNREFUSED');
    expect(logObject.errorMessage).toContain('connection refused');
    expect(JSON.stringify(logObject)).not.toContain('redis://');
    expect(JSON.stringify(logObject)).not.toContain('user:pass');
  });

  it('reports a never-responding dependency as down after the timeout and still completes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { app } = makeApp({
        pool: { query: vi.fn().mockReturnValue(new Promise(() => {})) },
        redis: { ping: vi.fn().mockResolvedValue('PONG') },
      });

      let settled = false;
      const pending = request(app)
        .get('/health')
        .then((response) => {
          settled = true;
          return response;
        });

      for (let i = 0; i < 50 && !settled; i += 1) {
        await new Promise((resolve) => setImmediate(resolve));
        await vi.advanceTimersByTimeAsync(2000);
      }

      expect(settled).toBe(true);

      const response = await pending;
      expect(response.status).toBe(503);
      expect(response.body.dependencies.postgres).toBe('down');
      expect(response.body.dependencies.redis).toBe('up');
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails fast when the redis ping rejects instead of waiting for the timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const offline = Object.assign(new Error('Stream is not writeable'), {
        code: 'ECONNREFUSED',
      });
      const { app } = makeApp({
        pool: { query: vi.fn().mockResolvedValue({ rows: [{ ok: 1 }] }) },
        redis: { ping: vi.fn().mockRejectedValue(offline) },
      });

      const response = await request(app).get('/health');

      expect(response.status).toBe(503);
      expect(response.body.dependencies).toEqual({ postgres: 'up', redis: 'down' });
    } finally {
      vi.useRealTimers();
    }
  });
});
