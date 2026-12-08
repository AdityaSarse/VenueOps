import { describe, it, expect } from 'vitest';
import { Writable } from 'node:stream';
import { createLogger } from '../src/lib/logger.js';

function captureStream() {
  const chunks = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk.toString());
      callback();
    },
  });
  return { stream, output: () => chunks.join('') };
}

describe('createLogger', () => {
  it('redacts headers and sensitive fields at top level and nested', () => {
    const { stream, output } = captureStream();
    const logger = createLogger({ level: 'info', stream });

    logger.info(
      {
        req: { headers: { authorization: 'Bearer secret-auth', cookie: 'sid=secret-cookie' } },
        res: { headers: { 'set-cookie': ['sid=secret-set'] } },
        password: 'secret-password',
        token: 'secret-token',
        refreshToken: 'secret-refresh',
        user: { password: 'secret-nested' },
      },
      'redaction test',
    );

    const line = output();
    for (const secret of [
      'secret-auth',
      'secret-cookie',
      'secret-set',
      'secret-password',
      'secret-token',
      'secret-refresh',
      'secret-nested',
    ]) {
      expect(line).not.toContain(secret);
    }
    expect(line).toContain('[REDACTED]');
  });
});
