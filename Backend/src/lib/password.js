import { randomInt } from 'node:crypto';

import argon2 from 'argon2';

export const HASH_OPTIONS = Object.freeze({
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
});

export const MIN_PASSWORD_LENGTH = 10;
export const TEMPORARY_PASSWORD_LENGTH = 24;
export const TEMPORARY_PASSWORD_ALPHABET =
  'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

export const COMMON_PASSWORDS = new Set([
  'password123',
  'password1234',
  '1234567890',
  '12345678901',
  'qwertyuiop',
  'qwerty12345',
  'letmein123',
  'admin12345',
  'welcome123',
  'iloveyou12',
  'abcdefghij',
  'aaaaaaaaaa',
  'monkey12345',
  'dragon12345',
  'football12',
  'baseball12',
  'sunshine12',
  'princess12',
]);

const DUMMY_PASSWORD = 'venueops-dummy-password-not-for-login';
const dummyHashPromise = argon2.hash(DUMMY_PASSWORD, HASH_OPTIONS);

export function checkPasswordPolicy(password, email) {
  const reasons = [];

  if (password.length < MIN_PASSWORD_LENGTH) {
    reasons.push('too_short');
  }

  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (password.toLowerCase() === normalizedEmail) {
    reasons.push('equals_email');
  }

  if (COMMON_PASSWORDS.has(password.toLowerCase())) {
    reasons.push('too_common');
  }

  return { ok: reasons.length === 0, reasons };
}

export function generateTemporaryPassword(email) {
  for (;;) {
    let password = '';
    for (let index = 0; index < TEMPORARY_PASSWORD_LENGTH; index += 1) {
      password += TEMPORARY_PASSWORD_ALPHABET[randomInt(TEMPORARY_PASSWORD_ALPHABET.length)];
    }

    if (checkPasswordPolicy(password, email).ok) {
      return password;
    }
  }
}

export function hashPassword(password) {
  return argon2.hash(password, HASH_OPTIONS);
}

export async function verifyPassword(hash, password) {
  try {
    return await argon2.verify(hash, password);
  } catch (_error) {
    return false;
  }
}

export function getDummyHash() {
  return dummyHashPromise;
}

export async function verifyDummyPassword(password) {
  return verifyPassword(await dummyHashPromise, password);
}
