import argon2 from 'argon2';
import { describe, expect, it } from 'vitest';

import {
  HASH_OPTIONS,
  MIN_PASSWORD_LENGTH,
  checkPasswordPolicy,
  getDummyHash,
  hashPassword,
  verifyDummyPassword,
  verifyPassword,
} from '../src/lib/password.js';

describe('password hashing', () => {
  it('uses the seed argon2id settings', () => {
    expect(HASH_OPTIONS).toEqual({
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
  });

  it('hashes with argon2id and verifies the password', async () => {
    const hash = await hashPassword('correct horse battery');

    expect(hash).toMatch(/^\$argon2id\$/);
    await expect(verifyPassword(hash, 'correct horse battery')).resolves.toBe(true);
    await expect(verifyPassword(hash, 'wrong password')).resolves.toBe(false);
  });

  it('returns false for malformed hashes instead of throwing', async () => {
    await expect(verifyPassword('not-a-hash', 'anything')).resolves.toBe(false);
  });

  it('generates the dummy hash once with the same settings', async () => {
    const first = await getDummyHash();
    const second = await getDummyHash();

    expect(first).toMatch(/^\$argon2id\$/);
    expect(second).toBe(first);
    expect(argon2.needsRehash(first, HASH_OPTIONS)).toBe(false);
    await expect(verifyPassword(first, 'not-the-dummy-password')).resolves.toBe(false);
  });

  it('verifies an unknown password against the dummy hash', async () => {
    await expect(verifyDummyPassword('anything goes here')).resolves.toBe(false);
  });
});

describe('password policy', () => {
  it('accepts a password of the minimum length', () => {
    const result = checkPasswordPolicy('a'.repeat(MIN_PASSWORD_LENGTH - 1) + 'b', 'user@example.com');
    expect(result).toEqual({ ok: true, reasons: [] });
  });

  it('rejects a password shorter than the minimum', () => {
    const result = checkPasswordPolicy('short', 'user@example.com');
    expect(result.ok).toBe(false);
    expect(result.reasons).toContain('too_short');
  });

  it('rejects a password equal to the email case-insensitively', () => {
    const result = checkPasswordPolicy('USER@EXAMPLE.COM', 'user@example.com');
    expect(result.ok).toBe(false);
    expect(result.reasons).toContain('equals_email');
  });

  it('rejects a common password', () => {
    const result = checkPasswordPolicy('password123', 'user@example.com');
    expect(result.ok).toBe(false);
    expect(result.reasons).toContain('too_common');
  });

  it('does not require character classes', () => {
    const result = checkPasswordPolicy('aaaaaaaaab', 'user@example.com');
    expect(result).toEqual({ ok: true, reasons: [] });
  });
});
