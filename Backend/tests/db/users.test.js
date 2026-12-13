import { randomUUID } from 'node:crypto';

import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.js';
import { createLogger } from '../../src/lib/logger.js';
import { hashPassword } from '../../src/lib/password.js';
import { createUsersService } from '../../src/modules/users/users.service.js';
import { createFakeRedis } from '../helpers/fakeRedis.js';
import { createUsersTestApp, TEST_ADMIN_ID } from '../helpers/usersTestApp.js';
import { bootstrapTestDatabase, migrate } from './helpers/testDb.js';

const { Pool } = pg;
const SECRET = 'e'.repeat(32);
const PASSWORD = 'integration-password-123';
const NEW_PASSWORD = 'integration-new-password-456';
const ADMIN_EMAIL = 'admin@example.com';

const CONFIG = {
  NODE_ENV: 'test',
  JWT_SECRET: SECRET,
  CORS_ORIGIN: 'http://127.0.0.1:5173',
};

let pool;
let app;
let passwordHash;
let adminId;
let adminToken;
let alphaVenueId;
let betaVenueId;
let closedVenueId;
let sequence = 0;

function uniqueEmail(prefix) {
  sequence += 1;
  return `${prefix}-${sequence}@example.com`;
}

function adminAuth() {
  return { authorization: `Bearer ${adminToken}` };
}

function createApiUser(payload) {
  return request(app).post('/users').set(adminAuth()).send(payload);
}

function listApiUsers(query) {
  return request(app).get('/users').set(adminAuth()).query(query);
}

function login(email, password = PASSWORD) {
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

async function insertUser({
  name,
  email,
  role,
  isActive = true,
  mustChangePassword = false,
  venueIds = [],
}) {
  const { rows } = await pool.query(
    `INSERT INTO users
       (name, email, password_hash, role, is_active, must_change_password, token_version)
     VALUES ($1, $2, $3, $4, $5, $6, 0)
     RETURNING id, name, email, role, is_active, must_change_password, token_version`,
    [name, email.toLowerCase(), passwordHash, role, isActive, mustChangePassword],
  );

  const user = rows[0];

  for (const venueId of venueIds) {
    await pool.query('INSERT INTO user_venues (user_id, venue_id) VALUES ($1, $2)', [
      user.id,
      venueId,
    ]);
  }

  return user;
}

async function readUserById(id) {
  const { rows } = await pool.query(
    `SELECT id, name, email, role, is_active, must_change_password, token_version
     FROM users
     WHERE id = $1`,
    [id],
  );
  return rows[0];
}

async function latestAuditId() {
  const { rows } = await pool.query('SELECT COALESCE(MAX(id), 0)::text AS id FROM audit_log');
  return rows[0].id;
}

async function auditsSince(id) {
  const { rows } = await pool.query(
    `SELECT id::text, actor_id, action, entity_type, entity_id, details, created_at
     FROM audit_log
     WHERE id > $1::bigint
     ORDER BY id`,
    [id],
  );
  return rows;
}

function expectPublicUser(user) {
  expect(user).toHaveProperty('id');
  expect(user).toHaveProperty('name');
  expect(user).toHaveProperty('email');
  expect(user).toHaveProperty('role');
  expect(user).toHaveProperty('isActive');
  expect(user).toHaveProperty('mustChangePassword');
  expect(user).toHaveProperty('createdAt');
  expect(user).toHaveProperty('lastLoginAt');
  expect(user).toHaveProperty('venues');
  expect(user).not.toHaveProperty('passwordHash');
  expect(user).not.toHaveProperty('tokenVersion');
  expect(user).not.toHaveProperty('password_hash');
  expect(user).not.toHaveProperty('token_version');
}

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
  alphaVenueId = venueIdByName.get('Alpha Arena');
  betaVenueId = venueIdByName.get('Beta Hall');
  closedVenueId = venueIdByName.get('Closed Site');

  const admin = await pool.query(
    `INSERT INTO users
       (name, email, password_hash, role, is_active, must_change_password, token_version)
     VALUES ('Integration Admin', $1, $2, 'admin', true, false, 0)
     RETURNING id`,
    [ADMIN_EMAIL, passwordHash],
  );
  adminId = admin.rows[0].id;

  await pool.query('INSERT INTO user_venues (user_id, venue_id) VALUES ($1, $2)', [
    adminId,
    alphaVenueId,
  ]);

  app = createApp({
    config: CONFIG,
    logger: createLogger({ level: 'silent' }),
    pool,
    redis: createFakeRedis(),
  });

  const session = await login(ADMIN_EMAIL);
  expect(session.status).toBe(200);
  adminToken = session.body.accessToken;
});

beforeEach(async () => {
  await pool.query('DELETE FROM refresh_tokens');
});

afterAll(async () => {
  if (pool) {
    await pool.end();
  }
});

describe('users integration through the app role', () => {
  it('creates, lists, gets, and updates a user with public response shapes', async () => {
    const email = uniqueEmail('crud');

    const created = await createApiUser({
      name: 'CRUD User',
      email,
      role: 'manager',
      venueIds: [alphaVenueId],
    });

    expect(created.status).toBe(201);
    expect(created.body.temporaryPassword).toEqual(expect.any(String));
    expect(created.body.temporaryPassword.length).toBeGreaterThanOrEqual(10);
    expect(created.body.user).toMatchObject({
      name: 'CRUD User',
      email,
      role: 'manager',
      isActive: true,
      mustChangePassword: true,
      venues: [{ id: alphaVenueId, name: 'Alpha Arena' }],
    });
    expectPublicUser(created.body.user);

    const userId = created.body.user.id;

    const listed = await listApiUsers({ search: email });
    expect(listed.status).toBe(200);
    expect(listed.body.nextCursor).toBeNull();
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0]).toMatchObject({ id: userId, email });
    expectPublicUser(listed.body.data[0]);

    const fetched = await request(app).get(`/users/${userId}`).set(adminAuth());
    expect(fetched.status).toBe(200);
    expect(fetched.body.user).toMatchObject({
      id: userId,
      email,
      venues: [{ id: alphaVenueId, name: 'Alpha Arena' }],
    });
    expectPublicUser(fetched.body.user);

    const updated = await request(app)
      .patch(`/users/${userId}`)
      .set(adminAuth())
      .send({ name: 'CRUD Updated', venueIds: [betaVenueId] });

    expect(updated.status).toBe(200);
    expect(updated.body.user).toMatchObject({
      id: userId,
      name: 'CRUD Updated',
      venues: [{ id: betaVenueId, name: 'Beta Hall' }],
    });
    expectPublicUser(updated.body.user);
  });

  it('resets a password and forces a password change on the next session', async () => {
    const email = uniqueEmail('reset');
    const user = await insertUser({
      name: 'Reset User',
      email,
      role: 'reporter',
      venueIds: [alphaVenueId],
    });
    const before = await latestAuditId();

    const reset = await request(app)
      .post(`/users/${user.id}/reset-password`)
      .set(adminAuth());

    expect(reset.status).toBe(200);
    expect(Object.keys(reset.body)).toEqual(['temporaryPassword']);
    expect(reset.body.temporaryPassword).toEqual(expect.any(String));
    expect(reset.body).not.toHaveProperty('user');
    expect(reset.body).not.toHaveProperty('passwordHash');
    expect(reset.body).not.toHaveProperty('tokenVersion');

    const temporaryPassword = reset.body.temporaryPassword;
    const stored = await readUserById(user.id);
    expect(stored.must_change_password).toBe(true);
    expect(stored.token_version).toBe(1);

    const session = await login(email, temporaryPassword);
    expect(session.status).toBe(200);
    expect(session.body.user.mustChangePassword).toBe(true);

    const accessToken = session.body.accessToken;
    const refreshCookie = getRefreshCookie(session);
    expect(refreshCookie).toBeTruthy();

    const blocked = await request(app)
      .get('/users')
      .set('authorization', `Bearer ${accessToken}`);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');

    const changed = await request(app)
      .post('/auth/change-password')
      .set('authorization', `Bearer ${accessToken}`)
      .send({ currentPassword: temporaryPassword, newPassword: NEW_PASSWORD });
    expect(changed.status).toBe(204);

    const staleAccess = await request(app)
      .get('/auth/me')
      .set('authorization', `Bearer ${accessToken}`);
    expect(staleAccess.status).toBe(401);

    const staleRefresh = await request(app)
      .post('/auth/refresh')
      .set('Cookie', `refresh_token=${refreshCookie}`);
    expect(staleRefresh.status).toBe(401);

    const oldLogin = await login(email, temporaryPassword);
    expect(oldLogin.status).toBe(401);

    const newLogin = await login(email, NEW_PASSWORD);
    expect(newLogin.status).toBe(200);
    expect(newLogin.body.user.mustChangePassword).toBe(false);

    const audits = await auditsSince(before);
    expect(
      audits.some(
        (audit) => audit.action === 'user.password_reset' && audit.actor_id === adminId,
      ),
    ).toBe(true);
  });

  it('condition 12: deactivation invalidates the old access token, old refresh token, and new login', async () => {
    const email = uniqueEmail('deactivate');
    const user = await insertUser({
      name: 'Deactivate User',
      email,
      role: 'reporter',
      venueIds: [alphaVenueId],
    });

    const session = await login(email);
    expect(session.status).toBe(200);
    const accessToken = session.body.accessToken;
    const refreshCookie = getRefreshCookie(session);

    const before = await latestAuditId();
    const deactivated = await request(app)
      .patch(`/users/${user.id}`)
      .set(adminAuth())
      .send({ isActive: false });

    expect(deactivated.status).toBe(200);
    expect(deactivated.body.user.isActive).toBe(false);
    expectPublicUser(deactivated.body.user);

    const stored = await readUserById(user.id);
    expect(stored.is_active).toBe(false);
    expect(stored.token_version).toBe(1);

    const oldAccess = await request(app)
      .get('/auth/me')
      .set('authorization', `Bearer ${accessToken}`);
    expect(oldAccess.status).toBe(401);
    expect(oldAccess.body.error.code).toBe('UNAUTHENTICATED');

    const oldRefresh = await request(app)
      .post('/auth/refresh')
      .set('Cookie', `refresh_token=${refreshCookie}`);
    expect(oldRefresh.status).toBe(401);
    expect(oldRefresh.body.error.code).toBe('INVALID_REFRESH_TOKEN');

    const newLogin = await login(email);
    expect(newLogin.status).toBe(401);
    expect(newLogin.body.error.code).toBe('INVALID_CREDENTIALS');

    const tokens = await pool.query(
      'SELECT revoked_at FROM refresh_tokens WHERE user_id = $1',
      [user.id],
    );
    expect(tokens.rows.length).toBeGreaterThan(0);
    expect(tokens.rows.every((row) => row.revoked_at !== null)).toBe(true);

    const audits = await auditsSince(before);
    expect(
      audits.some(
        (audit) =>
          audit.action === 'user.updated' &&
          audit.entity_id === user.id &&
          audit.actor_id === adminId,
      ),
    ).toBe(true);
  });

  it('rejects invalid and inactive venues, requires a venue for non-admins, and applies changes on the next request', async () => {
    const invalidVenue = await createApiUser({
      name: 'Invalid Venue',
      email: uniqueEmail('invalid-venue'),
      role: 'manager',
      venueIds: [randomUUID()],
    });
    expect(invalidVenue.status).toBe(400);
    expect(invalidVenue.body.error.code).toBe('INVALID_VENUES');

    const inactiveVenue = await createApiUser({
      name: 'Inactive Venue',
      email: uniqueEmail('inactive-venue'),
      role: 'manager',
      venueIds: [closedVenueId],
    });
    expect(inactiveVenue.status).toBe(400);
    expect(inactiveVenue.body.error.code).toBe('INVALID_VENUES');

    const missingVenue = await createApiUser({
      name: 'Missing Venue',
      email: uniqueEmail('missing-venue'),
      role: 'manager',
      venueIds: [],
    });
    expect(missingVenue.status).toBe(400);
    expect(missingVenue.body.error.code).toBe('VALIDATION_ERROR');
    expect(missingVenue.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'venueIds' })]),
    );

    const email = uniqueEmail('venue-change');
    const user = await insertUser({
      name: 'Venue Change',
      email,
      role: 'manager',
      venueIds: [alphaVenueId],
    });
    const session = await login(email);
    expect(session.status).toBe(200);
    const accessToken = session.body.accessToken;

    const before = await request(app)
      .get('/auth/me')
      .set('authorization', `Bearer ${accessToken}`);
    expect(before.status).toBe(200);
    expect(before.body.venues.map((venue) => venue.id)).toEqual([alphaVenueId]);

    const updated = await request(app)
      .patch(`/users/${user.id}`)
      .set(adminAuth())
      .send({ venueIds: [betaVenueId] });
    expect(updated.status).toBe(200);

    const after = await request(app)
      .get('/auth/me')
      .set('authorization', `Bearer ${accessToken}`);
    expect(after.status).toBe(200);
    expect(after.body.venues.map((venue) => venue.id)).toEqual([betaVenueId]);

    const fetched = await request(app).get(`/users/${user.id}`).set(adminAuth());
    expect(fetched.status).toBe(200);
    expect(fetched.body.user.venues.map((venue) => venue.id)).toEqual([betaVenueId]);
  });

  it('treats % and _ in search literally', async () => {
    const percent = await createApiUser({
      name: 'Percent % User',
      email: uniqueEmail('search-percent'),
      role: 'manager',
      venueIds: [alphaVenueId],
    });
    expect(percent.status).toBe(201);

    const underscore = await createApiUser({
      name: 'Underscore _ User',
      email: uniqueEmail('search-underscore'),
      role: 'manager',
      venueIds: [alphaVenueId],
    });
    expect(underscore.status).toBe(201);

    const plain = await createApiUser({
      name: 'Plain Search User',
      email: uniqueEmail('search-plain'),
      role: 'manager',
      venueIds: [alphaVenueId],
    });
    expect(plain.status).toBe(201);

    const percentList = await listApiUsers({ search: '%' });
    expect(percentList.status).toBe(200);
    expect(percentList.body.data.map((user) => user.id)).toEqual([percent.body.user.id]);

    const underscoreList = await listApiUsers({ search: '_' });
    expect(underscoreList.status).toBe(200);
    expect(underscoreList.body.data.map((user) => user.id)).toEqual([underscore.body.user.id]);

    const plainList = await listApiUsers({ search: 'Plain Search User' });
    expect(plainList.status).toBe(200);
    expect(plainList.body.data.map((user) => user.id)).toEqual([plain.body.user.id]);
  });

  it('rejects a duplicate email case-insensitively with 409 EMAIL_CONFLICT', async () => {
    const email = uniqueEmail('duplicate');
    const first = await createApiUser({
      name: 'Duplicate One',
      email: email.replace('@example.com', '@Example.COM'),
      role: 'manager',
      venueIds: [alphaVenueId],
    });
    expect(first.status).toBe(201);

    const second = await createApiUser({
      name: 'Duplicate Two',
      email,
      role: 'manager',
      venueIds: [alphaVenueId],
    });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('EMAIL_CONFLICT');

    const listed = await listApiUsers({ search: email });
    expect(listed.body.data).toHaveLength(1);
  });

  it('allows exactly one of two concurrent duplicate creates', async () => {
    const email = uniqueEmail('race');
    const [first, second] = await Promise.all([
      createApiUser({
        name: 'Race One',
        email: email.replace('@example.com', '@Example.COM'),
        role: 'manager',
        venueIds: [alphaVenueId],
      }),
      createApiUser({
        name: 'Race Two',
        email,
        role: 'manager',
        venueIds: [alphaVenueId],
      }),
    ]);

    expect([first.status, second.status].sort((left, right) => left - right)).toEqual([
      201, 409,
    ]);

    const rejected = first.status === 409 ? first : second;
    expect(rejected.body.error.code).toBe('EMAIL_CONFLICT');

    const listed = await listApiUsers({ search: email });
    expect(listed.body.data).toHaveLength(1);
  });

  it('paginates by cursor without duplicates or gaps', async () => {
    const expectedIds = [];

    for (let index = 1; index <= 7; index += 1) {
      const user = await insertUser({
        name: `Cursor User ${String(index).padStart(2, '0')}`,
        email: uniqueEmail('cursor'),
        role: 'reporter',
        venueIds: [alphaVenueId],
      });
      expectedIds.push(user.id);
    }

    const pages = [];
    let cursor;

    for (let page = 0; page < 5; page += 1) {
      const response = await listApiUsers({
        search: 'Cursor User',
        limit: 3,
        ...(cursor ? { cursor } : {}),
      });
      expect(response.status).toBe(200);
      pages.push(response.body.data.map((user) => user.id));
      cursor = response.body.nextCursor;
      if (!cursor) {
        break;
      }
    }

    expect(pages.map((page) => page.length)).toEqual([3, 3, 1]);
    const flattened = pages.flat();
    expect(new Set(flattened).size).toBe(7);
    expect([...flattened].sort()).toEqual([...expectedIds].sort());
    expect(cursor).toBeNull();
  });

  it('writes audit rows with the admin actor and update details without secrets', async () => {
    const email = uniqueEmail('audit');
    const created = await createApiUser({
      name: 'Audit Subject',
      email,
      role: 'manager',
      venueIds: [alphaVenueId],
    });
    expect(created.status).toBe(201);

    const userId = created.body.user.id;
    const temporaryPassword = created.body.temporaryPassword;
    const before = await latestAuditId();

    const updated = await request(app)
      .patch(`/users/${userId}`)
      .set(adminAuth())
      .send({
        name: 'Audited Subject',
        role: 'responder',
        venueIds: [betaVenueId],
      });
    expect(updated.status).toBe(200);

    const audits = await auditsSince(before);
    const updateAudit = audits.find(
      (audit) => audit.action === 'user.updated' && audit.entity_id === userId,
    );
    expect(updateAudit).toBeTruthy();
    expect(updateAudit.actor_id).toBe(adminId);
    expect(updateAudit.details).toMatchObject({
      changedFields: ['name', 'role', 'venueIds'],
      roleBefore: 'manager',
      roleAfter: 'responder',
      venueIdsAdded: [betaVenueId],
      venueIdsRemoved: [alphaVenueId],
    });

    const all = await pool.query(
      `SELECT actor_id, action, entity_id, details
       FROM audit_log
       WHERE entity_id = $1
       ORDER BY id`,
      [userId],
    );
    expect(all.rows.every((audit) => audit.actor_id === adminId)).toBe(true);

    const serialized = JSON.stringify(all.rows);
    expect(serialized).not.toContain(email);
    expect(serialized).not.toContain('Audit Subject');
    expect(serialized).not.toContain('Audited Subject');
    expect(serialized).not.toContain(temporaryPassword);
    expect(serialized).not.toContain(passwordHash);
  });

  it('denies user deletion to the app role', async () => {
    const user = await insertUser({
      name: 'Delete User',
      email: uniqueEmail('delete'),
      role: 'reporter',
      venueIds: [alphaVenueId],
    });

    await expect(
      pool.query('DELETE FROM users WHERE id = $1', [user.id]),
    ).rejects.toMatchObject({ code: '42501' });

    expect(await readUserById(user.id)).toBeTruthy();
  });

  it('leaves no audit row and no partial change when an update fails', async () => {
    const user = await insertUser({
      name: 'Rollback Original',
      email: uniqueEmail('rollback'),
      role: 'manager',
      venueIds: [alphaVenueId],
    });
    const before = await latestAuditId();

    const failed = await request(app)
      .patch(`/users/${user.id}`)
      .set(adminAuth())
      .send({ name: 'Rollback Changed', venueIds: [closedVenueId] });
    expect(failed.status).toBe(400);
    expect(failed.body.error.code).toBe('INVALID_VENUES');

    const current = await readUserById(user.id);
    expect(current.name).toBe('Rollback Original');

    const venues = await pool.query(
      'SELECT venue_id FROM user_venues WHERE user_id = $1 ORDER BY venue_id',
      [user.id],
    );
    expect(venues.rows.map((row) => row.venue_id)).toEqual([alphaVenueId]);

    const audits = await auditsSince(before);
    expect(audits.filter((audit) => audit.entity_id === user.id)).toHaveLength(0);
  });
});

describe('users transaction error mapping', () => {
  it.each(['40P01', '40001'])(
    'maps PostgreSQL %s to a retryable 409 CONCURRENT_UPDATE without PostgreSQL text',
    async (code) => {
      const repository = {
        findUserByEmail: async () => null,
        withTransaction: async () => {
          const error = new Error(
            code === '40P01' ? 'deadlock detected' : 'serialization failure',
          );
          error.code = code;
          throw error;
        },
      };
      const usersService = createUsersService({
        repository,
        password: {
          generateTemporaryPassword: () => 'temporary-password',
          hashPassword: async () => 'hashed-password',
        },
      });
      const { app: injectedApp } = createUsersTestApp({ usersService });

      const response = await request(injectedApp)
        .post('/users')
        .set('x-test-user-id', TEST_ADMIN_ID)
        .send({
          name: 'Concurrency Test',
          email: `concurrency-${code}@example.com`,
          role: 'admin',
          venueIds: [],
        });

      expect(response.status).toBe(409);
      expect(response.body.error).toMatchObject({
        code: 'CONCURRENT_UPDATE',
        message: 'Concurrent update conflict. Please retry.',
        details: { retryable: true },
      });

      const serialized = JSON.stringify(response.body);
      expect(serialized).not.toContain(code);
      expect(serialized).not.toContain('deadlock');
      expect(serialized).not.toContain('serialization');
      expect(serialized).not.toContain('PostgreSQL');
    },
  );
});
