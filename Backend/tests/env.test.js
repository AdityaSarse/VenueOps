import { describe, it, expect } from 'vitest';
import { loadConfig } from '../src/config/env.js';

const validSource = {
  NODE_ENV: 'test',
  PORT: '3000',
  APP_DATABASE_URL: 'postgresql://user:pass@127.0.0.1:5433/venueops',
  REDIS_URL: 'redis://127.0.0.1:6379',
  JWT_SECRET: 'a'.repeat(32),
  CORS_ORIGIN: 'http://127.0.0.1:5173',
  LOG_LEVEL: 'silent',
};

describe('loadConfig', () => {
  it('returns a frozen config with a numeric port', () => {
    const config = loadConfig(validSource);
    expect(Object.isFrozen(config)).toBe(true);
    expect(config.PORT).toBe(3000);
  });

  it('defaults PORT to 3000 when omitted', () => {
    const { PORT: _PORT, ...source } = validSource;
    expect(loadConfig(source).PORT).toBe(3000);
  });

  it('lists every missing variable name without values', () => {
    let message = '';
    try {
      loadConfig({});
    } catch (error) {
      message = error.message;
    }

    for (const name of ['APP_DATABASE_URL', 'REDIS_URL', 'JWT_SECRET', 'CORS_ORIGIN']) {
      expect(message).toContain(name);
    }
  });

  it('requires APP_DATABASE_URL instead of DATABASE_URL', () => {
    const { APP_DATABASE_URL: _APP_DATABASE_URL, ...source } = validSource;

    expect(() =>
      loadConfig({
        ...source,
        DATABASE_URL: 'postgresql://owner:pass@127.0.0.1:5433/venueops',
      }),
    ).toThrow(/APP_DATABASE_URL/);
  });

  it('rejects a short JWT_SECRET and names it', () => {
    expect(() => loadConfig({ ...validSource, JWT_SECRET: 'too-short' })).toThrow(/JWT_SECRET/);
  });
});
