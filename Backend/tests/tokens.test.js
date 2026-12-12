import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';

import {
  ACCESS_TOKEN_TTL_SECONDS,
  JWT_ALGORITHM,
  REFRESH_TOKEN_TTL_MS,
  TOKEN_AUDIENCE,
  TOKEN_ISSUER,
  createAccessToken,
  generateRefreshToken,
  getRefreshCookieOptions,
  hashRefreshToken,
  verifyAccessToken,
} from '../src/lib/tokens.js';

const secret = 'a'.repeat(32);
const userId = '11111111-1111-4111-8111-111111111111';

function signWith(overrides = {}, options = {}) {
  return jwt.sign(
    { role: 'manager', ver: 3, ...overrides },
    secret,
    {
      algorithm: JWT_ALGORITHM,
      issuer: TOKEN_ISSUER,
      audience: TOKEN_AUDIENCE,
      subject: userId,
      ...options,
    },
  );
}

describe('access tokens', () => {
  it('creates the expected claims and a 15 minute expiry', () => {
    const token = createAccessToken({ userId, role: 'manager', tokenVersion: 3 }, secret);
    const decoded = jwt.decode(token, { complete: true });

    expect(decoded.header.alg).toBe('HS256');
    expect(decoded.payload).toMatchObject({
      sub: userId,
      role: 'manager',
      ver: 3,
      iss: TOKEN_ISSUER,
      aud: TOKEN_AUDIENCE,
    });
    expect(decoded.payload.exp - decoded.payload.iat).toBe(ACCESS_TOKEN_TTL_SECONDS);
    expect(typeof decoded.payload.jti).toBe('string');
  });

  it('verifies a token and returns its payload', () => {
    const token = createAccessToken({ userId, role: 'manager', tokenVersion: 3 }, secret);

    expect(verifyAccessToken(token, secret)).toMatchObject({
      sub: userId,
      role: 'manager',
      ver: 3,
    });
  });

  it('rejects a token signed with the wrong secret', () => {
    const token = createAccessToken({ userId, role: 'manager', tokenVersion: 3 }, secret);

    expect(() => verifyAccessToken(token, 'b'.repeat(32))).toThrow();
  });

  it('rejects a tampered payload', () => {
    const token = createAccessToken({ userId, role: 'manager', tokenVersion: 3 }, secret);
    const [header, payload, signature] = token.split('.');
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const changed = Buffer.from(
      JSON.stringify({ ...decoded, role: 'admin' }),
      'utf8',
    ).toString('base64url');

    expect(() => verifyAccessToken(`${header}.${changed}.${signature}`, secret)).toThrow();
  });

  it('rejects an expired token', () => {
    const token = signWith({}, { expiresIn: -1 });

    expect(() => verifyAccessToken(token, secret)).toThrow();
  });

  it('rejects a token signed with a different algorithm', () => {
    const token = signWith({}, { algorithm: 'HS384' });

    expect(() => verifyAccessToken(token, secret)).toThrow();
  });

  it('rejects an unsigned token', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({
        sub: userId,
        role: 'manager',
        ver: 3,
        iss: TOKEN_ISSUER,
        aud: TOKEN_AUDIENCE,
      }),
    ).toString('base64url');

    expect(() => verifyAccessToken(`${header}.${payload}.`, secret)).toThrow();
  });

  it('rejects wrong issuer and audience', () => {
    expect(() => verifyAccessToken(signWith({}, { issuer: 'other' }), secret)).toThrow();
    expect(() => verifyAccessToken(signWith({}, { audience: 'other' }), secret)).toThrow();
  });
});

describe('refresh tokens', () => {
  it('generates 256 bit tokens and stores only the sha256 hash', () => {
    const token = generateRefreshToken();
    const hash = hashRefreshToken(token);

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hashRefreshToken(token)).toBe(hash);
    expect(generateRefreshToken()).not.toBe(token);
  });

  it('uses secure cookies in production only', () => {
    expect(getRefreshCookieOptions('production')).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: '/auth',
      maxAge: REFRESH_TOKEN_TTL_MS,
    });
    expect(getRefreshCookieOptions('development').secure).toBe(false);
    expect(getRefreshCookieOptions('test').secure).toBe(false);
  });
});
