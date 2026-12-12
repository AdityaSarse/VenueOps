import pino from 'pino';

const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.cookies',
  'req.body.password',
  'req.body.currentPassword',
  'req.body.newPassword',
  'res.headers["set-cookie"]',
  'password',
  'passwordHash',
  'currentPassword',
  'newPassword',
  'token',
  'accessToken',
  'refreshToken',
  '*.password',
  '*.passwordHash',
  '*.currentPassword',
  '*.newPassword',
  '*.token',
  '*.accessToken',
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
