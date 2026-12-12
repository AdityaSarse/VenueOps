import { createHash } from 'node:crypto';

import { AppError } from '../../lib/errors.js';

export const LOGIN_WINDOW_SECONDS = 15 * 60;
export const LOGIN_WINDOW_MS = LOGIN_WINDOW_SECONDS * 1000;
export const LOGIN_PAIR_LIMIT = 5;
export const LOGIN_IP_LIMIT = 100;

const STATUS_SCRIPT = `
local pairCount = tonumber(redis.call('GET', KEYS[1]) or '0')
local ipCount = tonumber(redis.call('GET', KEYS[2]) or '0')
local pairTtl = redis.call('PTTL', KEYS[1])
local ipTtl = redis.call('PTTL', KEYS[2])
return { pairCount, ipCount, pairTtl, ipTtl }
`;

const INCREMENT_SCRIPT = `
local pairCount = redis.call('INCR', KEYS[1])
if redis.call('PTTL', KEYS[1]) < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ipCount = redis.call('INCR', KEYS[2])
if redis.call('PTTL', KEYS[2]) < 0 then
  redis.call('PEXPIRE', KEYS[2], ARGV[1])
end
return { pairCount, ipCount, redis.call('PTTL', KEYS[1]), redis.call('PTTL', KEYS[2]) }
`;

function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function normalizeEmail(email) {
  return String(email ?? '').trim().toLowerCase();
}

function normalizeIp(ip) {
  return String(ip ?? '').trim();
}

export function buildLoginRateLimitKeys(email, ip) {
  const normalizedEmail = normalizeEmail(email);
  const normalizedIp = normalizeIp(ip);

  return {
    pairKey: `auth:login:fail:pair:${sha256(`${normalizedEmail}\n${normalizedIp}`)}`,
    ipKey: `auth:login:fail:ip:${sha256(normalizedIp)}`,
  };
}

function loginUnavailable(cause) {
  const error = new AppError(
    503,
    'LOGIN_UNAVAILABLE',
    'Login is temporarily unavailable.',
  );
  error.cause = cause;
  return error;
}

function rateLimited(pairBlocked, ipBlocked, pairTtl, ipTtl) {
  const pairWait = pairBlocked ? pairTtl : 0;
  const ipWait = ipBlocked ? ipTtl : 0;
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil(Math.max(pairWait, ipWait, 0) / 1000),
  );

  return new AppError(
    429,
    'RATE_LIMITED',
    'Too many login attempts. Try again later.',
    { retryAfterSeconds },
  );
}

function parseCounts(result) {
  const values = Array.isArray(result) ? result : [result];
  return values.map((value) => Number(value));
}

export function createLoginRateLimiter({ redis }) {
  async function evalStatus(keys) {
    try {
      return parseCounts(
        await redis.eval(
          STATUS_SCRIPT,
          2,
          keys.pairKey,
          keys.ipKey,
        ),
      );
    } catch (error) {
      throw loginUnavailable(error);
    }
  }

  async function check({ email, ip }) {
    const keys = buildLoginRateLimitKeys(email, ip);
    const [pairCount, ipCount, pairTtl, ipTtl] = await evalStatus(keys);
    const pairBlocked = pairCount >= LOGIN_PAIR_LIMIT;
    const ipBlocked = ipCount >= LOGIN_IP_LIMIT;

    if (pairBlocked || ipBlocked) {
      throw rateLimited(pairBlocked, ipBlocked, pairTtl, ipTtl);
    }
  }

  async function recordFailure({ email, ip }) {
    const keys = buildLoginRateLimitKeys(email, ip);

    try {
      await redis.eval(
        INCREMENT_SCRIPT,
        2,
        keys.pairKey,
        keys.ipKey,
        LOGIN_WINDOW_MS,
      );
    } catch (error) {
      throw loginUnavailable(error);
    }
  }

  async function reset({ email, ip }) {
    const keys = buildLoginRateLimitKeys(email, ip);

    try {
      await redis.del(keys.pairKey, keys.ipKey);
    } catch (error) {
      throw loginUnavailable(error);
    }
  }

  return { check, recordFailure, reset };
}
