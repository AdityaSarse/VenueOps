import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.js';
import { createLogger } from '../../src/lib/logger.js';
import { hashPassword } from '../../src/lib/password.js';
import { hashRefreshToken, verifyAccessToken } from '../../src/lib/tokens.js';
import { createFakeRedis } from '../helpers/fakeRedis.js';
import { bootstrapTestDatabase, migrate } from './helpers/testDb.js';

const { Pool } = pg;
const SECRET = 'd'.repeat(32);
const PASSWORD = 'integration-password-123';
const NEW_PASSWORD = 'integration-new-password-456';
const MANAGER_EMAIL = 'manager@example.com';
const INACTIVE_EMAIL = 'inactive@example.com';
const TEMP_EMAIL = 'temp@example.com';

const CONFIG = {
  NODE_ENV: 'test',
  JWT_SECRET: SECRET,
  CORS_ORIGIN: 'http://127.0.0.1:5173',
};

let pool;
let app;
let passwordHash;
let managerId;
let tempId;

beforeAll(async () => {
  if (!process.env.TEST_APP_DATABASE_URL) {
    throw new Error('TEST_APP_DATABASE_URL is not set');
  }

  await bootstrapTestDatabase();
  await migrate('up');
  passwordHash = await hashPassword(PASSWORD);
  pool = new Pool({ connectionString: process.env.TEST_APP_DATABASE_URL });

  const venues = await pool.query(
    `INSERT INTO venues (name, address, timezone, is_active)
     VALUES
       ('Alpha Arena', '1 Alpha Way', 'UTC', true),
       ('Beta Hall', '2 Beta Way', 'UTC', true),
       ('Closed Site', NULL, 'UTC', false)
     RETURNING id, name`,
  );
  const venueIdByName = new Map(venues.rows.map((row) => [row.name, row.id]));

  const users = await pool.query(
    `INSERT INTO users (name, email, password_hash, role, is_active, must_change_password, token_version)
     VALUES
       ('Manager', $1, $2, 'manager', true, false, 0),
       ('Inactive', $3, $2, 'responder', false, false, 0),
       ('Temp', $4, $2, 'reporter', true, true, 0)
     RETURNING id, email`,
    [MANAGER_EMAIL, passwordHash, INACTIVE_EMAIL, TEMP_EMAIL],
  );
  const userIdByEmail = new Map(users.rows.map((row) => [row.email, row.id]));
  managerId = userIdByEmail.get(MANAGER_EMAIL);
  tempId = userIdByEmail.get(TEMP_EMAIL);

  const memberships = [
    [managerId, venueIdByName.get('Alpha Arena')],
    [managerId, venueIdByName.get('Beta Hall')],
    [managerId, venueIdByName.get('Closed Site')],
    [tempId, venueIdByName.get('Alpha Arena')],
  ];

  for (const [userId, venueId] of memberships) {
    await pool.query('INSERT INTO user_venues (user_id, venue_id) VALUES ($1, $2)', [
      userId,
      venueId,
    ]);
  }
});

afterAll(async () => {
  if (pool) {
    await pool.end();
  }
});

beforeEach(async () => {
  await pool.query('DELETE FROM refresh_tokens');
  await pool.query(
    `UPDATE users
     SET password_hash = $1,
         role = CASE email WHEN $2 THEN 'manager' WHEN $3 THEN 'responder' ELSE 'reporter' END,
         is_active = CASE email WHEN $3 THEN false ELSE true END,
         must_change_password = CASE email WHEN $4 THEN true ELSE false END,
         token_version = 0,
         last_login_at = NULL
     WHERE email IN ($2, $3, $4)`,
    [passwordHash, MANAGER_EMAIL, INACTIVE_EMAIL, TEMP_EMAIL],
  );

  app = createApp({
    config: CONFIG,
    logger: createLogger({ level: 'silent' }),
    pool,
    redis: createFakeRedis(),
  });
});

function login(email = MANAGER_EMAIL, password = PASSWORD) {
  return request(app).post('/auth/login').send({ email, password });
}

function getRefreshCookie(response) {
  const cookies = response.headers['set-cookie'] ?? [];

  for (const cookie of cookies) {
    const match = /^refresh_token=([^;]*)/.exec(cookie);
    if (match) {
      return match[1];
    }
  }

  return null;
}

async function latestAuditId() {
  const { rows } = await pool.query('SELECT COALESCE(MAX(id), 0)::text AS id FROM audit_log');
  return rows[0].id;
}

async function auditsSince(id) {
  const { rows } = await pool.query(
    `SELECT id::text, actor_id, action, entity_type, entity_id, details, ip, created_at
     FROM audit_log
     WHERE id > $1::bigint
     ORDER BY id`,
    [id],
  );
  return rows;
}

async function readUser(email) {
  const { rows } = await pool.query(
    `SELECT id, email, password_hash, role, is_active, must_change_password, token_version, last_login_at
     FROM users
     WHERE email = $1`,
    [email],
  );
  return rows[0];
}

describe('auth integration through the app role', () => {
  it('logs in and writes a login audit without secrets', async () => {
    const before = await latestAuditId();
    const response = await login();

    expect(response.status).toBe(200);
    expect(response.body.user).toMatchObject({
      email: MANAGER_EMAIL,
      role: 'manager',
      mustChangePassword: false,
    });
    expect(response.body.user).not.toHaveProperty('passwordHash');

    const cookie = getRefreshCookie(response);
    expect(cookie).toBeTruthy();

    const payload = verifyAccessToken(response.body.accessToken, SECRET);
    expect(payload).toMatchObject({ sub: managerId, role: 'manager', ver: 0 });
    expect(payload.iss).toBe('venueops');
    expect(payload.aud).toBe('venueops-api');

    const manager = await readUser(MANAGER_EMAIL);
    expect(manager.last_login_at).not.toBeNull();

    const tokens = await pool.query(
      'SELECT token_hash, family_id, revoked_at FROM refresh_tokens',
    );
    expect(tokens.rows).toHaveLength(1);
    expect(tokens.rows[0].token_hash).toBe(hashRefreshToken(cookie));
    expect(tokens.rows[0].revoked_at).toBeNull();

    const audits = await auditsSince(before);
    const success = audits.find((audit) => audit.action === 'auth.login_succeeded');
    expect(success).toBeTruthy();
    expect(success.actor_id).toBe(managerId);

    const serialized = JSON.stringify(success);
    expect(serialized).not.toContain(PASSWORD);
    expect(serialized).not.toContain(cookie);
    expect(serialized).not.toContain(passwordHash);
  });

  it('returns identical 401 bodies for wrong password, unknown email, and inactive users', async () => {
    const before = await latestAuditId();
    const attempts = [
      { email: MANAGER_EMAIL, password: 'wrong-password' },
      { email: 'missing@example.com', password: 'wrong-password' },
      { email: INACTIVE_EMAIL, password: PASSWORD },
    ];

    const bodies = [];
    for (const attempt of attempts) {
      const response = await request(app)
        .post('/auth/login')
        .set('x-request-id', 'same-request-id')
        .send(attempt);
      expect(response.status).toBe(401);
      bodies.push(response.body);
    }

    expect(bodies[0]).toEqual(bodies[1]);
    expect(bodies[1]).toEqual(bodies[2]);
    expect(bodies[0].error).toMatchObject({
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid email or password.',
    });

    const failures = (await auditsSince(before)).filter(
      (audit) => audit.action === 'auth.login_failed',
    );
    expect(failures).toHaveLength(3);
    expect(failures.map((audit) => audit.details.reason).sort()).toEqual([
      'inactive_account',
      'invalid_password',
      'unknown_email',
    ]);

    const unknown = failures.find((audit) => audit.actor_id === null);
    expect(unknown).toBeTruthy();
    expect(unknown.details).not.toHaveProperty('email');

    const serialized = JSON.stringify(failures);
    expect(serialized).not.toContain(PASSWORD);
    expect(serialized).not.toContain('wrong-password');
    expect(serialized).not.toContain('missing@example.com');
    expect(serialized).not.toContain(passwordHash);
  });

  it('rotates the refresh token inside one family', async () => {
    const session = await login();
    const first = getRefreshCookie(session);

    const refreshed = await request(app)
      .post('/auth/refresh')
      .set('Cookie', `refresh_token=${first}`);
    expect(refreshed.status).toBe(200);

    const second = getRefreshCookie(refreshed);
    expect(second).not.toBe(first);

    const { rows } = await pool.query(
      'SELECT id, token_hash, family_id, revoked_at, replaced_by FROM refresh_tokens',
    );
    expect(rows).toHaveLength(2);

    const oldRow = rows.find((row) => row.token_hash === hashRefreshToken(first));
    const newRow = rows.find((row) => row.token_hash === hashRefreshToken(second));

    expect(oldRow.family_id).toBe(newRow.family_id);
    expect(oldRow.revoked_at).not.toBeNull();
    expect(oldRow.replaced_by).toBe(newRow.id);
    expect(newRow.revoked_at).toBeNull();
  });

  it('revokes the family and bumps token_version on refresh reuse', async () => {
    const session = await login();
    const first = getRefreshCookie(session);

    const rotated = await request(app)
      .post('/auth/refresh')
      .set('Cookie', `refresh_token=${first}`);
    expect(rotated.status).toBe(200);

    const before = await latestAuditId();
    const reused = await request(app)
      .post('/auth/refresh')
      .set('Cookie', `refresh_token=${first}`);
    expect(reused.status).toBe(401);
    expect(reused.body.error.code).toBe('INVALID_REFRESH_TOKEN');

    const { rows } = await pool.query('SELECT revoked_at FROM refresh_tokens');
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.revoked_at !== null)).toBe(true);

    expect((await readUser(MANAGER_EMAIL)).token_version).toBe(1);
    const audits = await auditsSince(before);
    expect(audits.some((audit) => audit.action === 'auth.refresh_reuse_detected')).toBe(true);

    const reusedAgain = await request(app)
      .post('/auth/refresh')
      .set('Cookie', `refresh_token=${first}`);
    expect(reusedAgain.status).toBe(401);
    expect((await readUser(MANAGER_EMAIL)).token_version).toBe(1);
  });

  it('logs out, revokes the token, and clears the cookie', async () => {
    const session = await login();
    const cookie = getRefreshCookie(session);

    const response = await request(app)
      .post('/auth/logout')
      .set('Cookie', `refresh_token=${cookie}`);

    expect(response.status).toBe(204);
    expect(response.headers['set-cookie'].join(';')).toMatch(/refresh_token=;/);

    const { rows } = await pool.query('SELECT revoked_at FROM refresh_tokens');
    expect(rows[0].revoked_at).not.toBeNull();

    const refreshed = await request(app)
      .post('/auth/refresh')
      .set('Cookie', `refresh_token=${cookie}`);
    expect(refreshed.status).toBe(401);
  });

  it('returns /auth/me with active venues and the freshly loaded role', async () => {
    const session = await login();
    const accessToken = session.body.accessToken;

    await pool.query('UPDATE users SET role = $2 WHERE email = $1', [
      MANAGER_EMAIL,
      'reporter',
    ]);

    const response = await request(app)
      .get('/auth/me')
      .set('authorization', `Bearer ${accessToken}`);

    expect(response.status).toBe(200);
    expect(response.body.role).toBe('reporter');
    expect(verifyAccessToken(accessToken, SECRET).role).toBe('manager');
    expect(response.body.venues.map((venue) => venue.name)).toEqual([
      'Alpha Arena',
      'Beta Hall',
    ]);
    expect(response.body).not.toHaveProperty('passwordHash');
  });

  it('rejects expired, tampered, wrong-secret, wrong-issuer, wrong-audience, and stale tokens', async () => {
    const session = await login();
    const valid = session.body.accessToken;

    const signOptions = {
      algorithm: 'HS256',
      expiresIn: '15m',
      issuer: 'venueops',
      audience: 'venueops-api',
      subject: managerId,
    };
    const claims = { role: 'manager', ver: 0 };

    const expired = jwt.sign(claims, SECRET, {
      ...signOptions,
      expiresIn: -10,
    });
    const tampered = `${valid.slice(0, -1)}${valid.endsWith('a') ? 'b' : 'a'}`;
    const wrongSecret = jwt.sign(claims, 'x'.repeat(32), signOptions);
    const wrongIssuer = jwt.sign(claims, SECRET, { ...signOptions, issuer: 'other' });
    const wrongAudience = jwt.sign(claims, SECRET, { ...signOptions, audience: 'other' });

    for (const token of [expired, tampered, wrongSecret, wrongIssuer, wrongAudience]) {
      const response = await request(app)
        .get('/auth/me')
        .set('authorization', `Bearer ${token}`);

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('UNAUTHENTICATED');
    }

    await pool.query('UPDATE users SET token_version = 1 WHERE email = $1', [MANAGER_EMAIL]);
    const stale = await request(app)
      .get('/auth/me')
      .set('authorization', `Bearer ${valid}`);

    expect(stale.status).toBe(401);
  });

  it('forces a password change and rejects the old access and refresh tokens afterward', async () => {
    const session = await login(TEMP_EMAIL, PASSWORD);
    expect(session.status).toBe(200);
    expect(session.body.user.mustChangePassword).toBe(true);

    const accessToken = session.body.accessToken;
    const cookie = getRefreshCookie(session);

    const me = await request(app)
      .get('/auth/me')
      .set('authorization', `Bearer ${accessToken}`);
    expect(me.status).toBe(200);

    const before = await latestAuditId();
    const changed = await request(app)
      .post('/auth/change-password')
      .set('authorization', `Bearer ${accessToken}`)
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });

    expect(changed.status).toBe(204);
    expect(changed.headers['set-cookie'].join(';')).toMatch(/refresh_token=;/);

    const temp = await readUser(TEMP_EMAIL);
    expect(temp.must_change_password).toBe(false);
    expect(temp.token_version).toBe(1);
    await expect(argon2.verify(temp.password_hash, NEW_PASSWORD)).resolves.toBe(true);

    const staleMe = await request(app)
      .get('/auth/me')
      .set('authorization', `Bearer ${accessToken}`);
    expect(staleMe.status).toBe(401);

    const staleRefresh = await request(app)
      .post('/auth/refresh')
      .set('Cookie', `refresh_token=${cookie}`);
    expect(staleRefresh.status).toBe(401);

    const oldLogin = await login(TEMP_EMAIL, PASSWORD);
    expect(oldLogin.status).toBe(401);

    const newLogin = await login(TEMP_EMAIL, NEW_PASSWORD);
    expect(newLogin.status).toBe(200);

    const audits = await auditsSince(before);
    expect(audits.some((audit) => audit.action === 'auth.password_changed')).toBe(true);

    const serialized = JSON.stringify(audits);
    expect(serialized).not.toContain(PASSWORD);
    expect(serialized).not.toContain(NEW_PASSWORD);
    expect(serialized).not.toContain(temp.password_hash);
  });
});
