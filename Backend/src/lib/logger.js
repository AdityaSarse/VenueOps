import pino from 'pino';

const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'password',
  'token',
  'refreshToken',
  '*.password',
  '*.token',
  '*.refreshToken',
];

export function createLogger(options = {}) {
  const { level = 'info', stream, ...rest } = options;
  const config = {
    level,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    ...rest,
  };

  return stream ? pino(config, stream) : pino(config);
}
