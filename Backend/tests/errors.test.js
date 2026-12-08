import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { requestIdMiddleware } from '../src/middleware/requestId.js';
import { errorHandler } from '../src/middleware/errorHandler.js';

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

describe('error handling', () => {
  it('returns a standard 404 shape with requestId', async () => {
    const { app } = makeApp();

    const response = await request(app).get('/does-not-exist');

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
    expect(response.body.error.message).toBe('Not found');
    expect(response.body.error.requestId).toBe(response.headers['x-request-id']);
  });

  it('returns 400 INVALID_JSON for malformed JSON', async () => {
    const { app } = makeApp();

    const response = await request(app)
      .post('/does-not-exist')
      .set('content-type', 'application/json')
      .send('{ "broken": ');

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('INVALID_JSON');
    expect(response.body.error.requestId).toBe(response.headers['x-request-id']);
  });

  it('returns 413 PAYLOAD_TOO_LARGE for oversized bodies', async () => {
    const { app } = makeApp();

    const response = await request(app)
      .post('/does-not-exist')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ data: 'a'.repeat(200 * 1024) }));

    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('returns a generic 500 and logs the real error with requestId', async () => {
    const { logger, calls } = makeLogger();
    const app = express();
    app.use(requestIdMiddleware);
    app.get('/boom', () => {
      throw new Error('secret internal details');
    });
    app.use(errorHandler(logger));

    const response = await request(app).get('/boom').set('x-request-id', 'request-boom01');

    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe('INTERNAL_ERROR');
    expect(response.body.error.message).toBe('Internal server error');
    expect(JSON.stringify(response.body)).not.toContain('secret internal details');

    const [logObject] = calls.error.at(-1);
    expect(logObject.requestId).toBe('request-boom01');
    expect(logObject.err.message).toBe('secret internal details');
  });

  it('echoes a valid x-request-id', async () => {
    const { app } = makeApp();

    const response = await request(app).get('/health').set('x-request-id', 'valid-request-01');

    expect(response.headers['x-request-id']).toBe('valid-request-01');
  });

  it('replaces an invalid x-request-id with a generated UUID', async () => {
    const { app } = makeApp();

    const response = await request(app).get('/health').set('x-request-id', 'bad');

    expect(response.headers['x-request-id']).not.toBe('bad');
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});
