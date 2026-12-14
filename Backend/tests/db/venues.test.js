import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.js';
import { createLogger } from '../../src/lib/logger.js';
import { hashPassword } from '../../src/lib/password.js';
import { createFakeRedis } from '../helpers/fakeRedis.js';
import {
  bootstrapTestDatabase,
  migrate,
  withAppClient,
} from './helpers/testDb.js';

const { Pool } = pg;
const SECRET = 'v'.repeat(32);
const PASSWORD = 'integration-password-123';
const CONFIG = {
  NODE_ENV: 'test',
  JWT_SECRET: SECRET,
  CORS_ORIGIN: 'http://127.0.0.1:5173',
};

let pool;
let app;
let passwordHash;
let adminId;
let managerId;
let alphaVenueId;
let betaVenueId;
let closedVenueId;
let adminToken;
let managerToken;
let responderToken;
let reporterToken;
let sequence = 0;

function uniqueName(prefix) {
  sequence += 1;
  return `${prefix} ${sequence}`;
}

function adminAuth() {
  return { authorization: `Bearer ${adminToken}` };
}

function managerAuth() {
  return { authorization: `Bearer ${managerToken}` };
}

function responderAuth() {
  return { authorization: `Bearer ${responderToken}` };
}

function reporterAuth() {
  return { authorization: `Bearer ${reporterToken}` };
}

function login(email) {
  return request(app).post('/auth/login').send({ email, password: PASSWORD });
}

async function insertUser({ name, email, role, venueIds }) {
  const { rows } = await pool.query(
    `INSERT INTO users
       (name, email, password_hash, role, is_active, must_change_password, token_version)
     VALUES ($1, $2, $3, $4, true, false, 0)
     RETURNING id`,
    [name, email.toLowerCase(), passwordHash, role],
  );

  const userId = rows[0].id;

  for (const venueId of venueIds) {
    await pool.query('INSERT INTO user_venues (user_id, venue_id) VALUES ($1, $2)', [
      userId,
      venueId,
    ]);
  }

  return userId;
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

function expectPublicVenue(venue) {
  expect(Object.keys(venue).sort()).toEqual([
    'address',
    'createdAt',
    'id',
    'isActive',
    'name',
    'timezone',
    'updatedAt',
  ]);
  expect(venue).not.toHaveProperty('created_at');
  expect(venue).not.toHaveProperty('updated_at');
  expect(venue).not.toHaveProperty('is_active');
}

function listVenues(auth, query = {}) {
  return request(app).get('/venues').set(auth).query(query);
}

function getVenue(auth, venueId) {
  return request(app).get(`/venues/${venueId}`).set(auth);
}

function createVenue(auth, payload) {
  return request(app).post('/venues').set(auth).send(payload);
}

function updateVenue(auth, venueId, payload) {
  return request(app).patch(`/venues/${venueId}`).set(auth).send(payload);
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

  adminId = await insertUser({
    name: 'Venue Admin',
    email: 'venue-admin@example.com',
    role: 'admin',
    venueIds: [],
  });
  managerId = await insertUser({
    name: 'Venue Manager',
    email: 'venue-manager@example.com',
    role: 'manager',
    venueIds: [alphaVenueId],
  });
  await insertUser({
    name: 'Venue Responder',
    email: 'venue-responder@example.com',
    role: 'responder',
    venueIds: [betaVenueId],
  });
  await insertUser({
    name: 'Venue Reporter',
    email: 'venue-reporter@example.com',
    role: 'reporter',
    venueIds: [alphaVenueId],
  });

  app = createApp({
    config: CONFIG,
    logger: createLogger({ level: 'silent' }),
    pool,
    redis: createFakeRedis(),
  });

  adminToken = (await login('venue-admin@example.com')).body.accessToken;
  managerToken = (await login('venue-manager@example.com')).body.accessToken;
  responderToken = (await login('venue-responder@example.com')).body.accessToken;
  reporterToken = (await login('venue-reporter@example.com')).body.accessToken;
});

beforeEach(async () => {
  await pool.query('DELETE FROM refresh_tokens');
});

afterAll(async () => {
  if (pool) {
    await pool.end();
  }
});

describe('venues integration through the app role', () => {
  it('creates, lists, gets, and updates a venue with audit rows', async () => {
    const name = uniqueName('Created Venue');
    const beforeCreate = await latestAuditId();

    const created = await createVenue(adminAuth(), {
      name,
      address: '10 Creation Way',
      timezone: 'Asia/Kolkata',
    });

    expect(created.status).toBe(201);
    expect(created.body.venue).toMatchObject({
      name,
      address: '10 Creation Way',
      timezone: 'Asia/Kolkata',
      isActive: true,
    });
    expectPublicVenue(created.body.venue);

    const venueId = created.body.venue.id;
    const createAudits = await auditsSince(beforeCreate);
    expect(createAudits).toHaveLength(1);
    expect(createAudits[0]).toMatchObject({
      actor_id: adminId,
      action: 'venue.created',
      entity_type: 'venue',
      entity_id: venueId,
    });
    expect(createAudits[0].details).toMatchObject({
      changedFields: ['name', 'address', 'timezone', 'isActive'],
      before: null,
      after: {
        name,
        address: '10 Creation Way',
        timezone: 'Asia/Kolkata',
        isActive: true,
      },
    });

    const listed = await listVenues(adminAuth(), { search: name });
    expect(listed.status).toBe(200);
    expect(listed.body.nextCursor).toBeNull();
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0]).toMatchObject({ id: venueId, name });
    expectPublicVenue(listed.body.data[0]);

    const listedByAddress = await listVenues(adminAuth(), { search: 'Creation Way' });
    expect(listedByAddress.body.data.map((venue) => venue.id)).toContain(venueId);

    const fetched = await getVenue(adminAuth(), venueId);
    expect(fetched.status).toBe(200);
    expect(fetched.body.venue).toMatchObject({ id: venueId, name });
    expectPublicVenue(fetched.body.venue);

    const beforeUpdate = await latestAuditId();
    const updated = await updateVenue(adminAuth(), venueId, {
      name: `${name} Prime`,
      address: null,
      timezone: 'UTC',
      isActive: false,
    });

    expect(updated.status).toBe(200);
    expect(updated.body.venue).toMatchObject({
      id: venueId,
      name: `${name} Prime`,
      address: null,
      timezone: 'UTC',
      isActive: false,
    });
    expectPublicVenue(updated.body.venue);

    const updateAudits = await auditsSince(beforeUpdate);
    expect(updateAudits).toHaveLength(1);
    expect(updateAudits[0]).toMatchObject({
      actor_id: adminId,
      action: 'venue.updated',
      entity_type: 'venue',
      entity_id: venueId,
    });
    expect(updateAudits[0].details).toMatchObject({
      changedFields: ['name', 'address', 'timezone', 'isActive'],
      before: {
        name,
        address: '10 Creation Way',
        timezone: 'Asia/Kolkata',
        isActive: true,
      },
      after: {
        name: `${name} Prime`,
        address: null,
        timezone: 'UTC',
        isActive: false,
      },
    });
  });

  it('rejects duplicate names in another case and leaves no audit row', async () => {
    const name = uniqueName('Duplicate Venue');
    const otherName = uniqueName('Other Venue');

    const created = await createVenue(adminAuth(), {
      name,
      address: '1 Duplicate Way',
      timezone: 'UTC',
    });
    const other = await createVenue(adminAuth(), {
      name: otherName,
      address: '2 Other Way',
      timezone: 'UTC',
    });

    const beforeCreate = await latestAuditId();
    const duplicateCreate = await createVenue(adminAuth(), {
      name: `  ${name.toLowerCase()}  `,
      address: '3 Duplicate Way',
      timezone: 'UTC',
    });

    expect(duplicateCreate.status).toBe(409);
    expect(duplicateCreate.body.error).toMatchObject({ code: 'NAME_TAKEN' });
    expect(await auditsSince(beforeCreate)).toHaveLength(0);

    const beforeUpdate = await latestAuditId();
    const duplicateUpdate = await updateVenue(adminAuth(), other.body.venue.id, {
      name: name.toUpperCase(),
    });

    expect(duplicateUpdate.status).toBe(409);
    expect(duplicateUpdate.body.error).toMatchObject({ code: 'NAME_TAKEN' });
    expect(await auditsSince(beforeUpdate)).toHaveLength(0);

    expect(created.body.venue.name).toBe(name);
  });

  it('enforces venue scope and inactive visibility for non-admin roles', async () => {
    await pool.query(
      `INSERT INTO user_venues (user_id, venue_id)
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [managerId, closedVenueId],
    );

    const managerList = await listVenues(managerAuth());
    expect(managerList.status).toBe(200);
    expect(managerList.body.data.map((venue) => venue.id)).toEqual([alphaVenueId]);

    const responderList = await listVenues(responderAuth());
    expect(responderList.body.data.map((venue) => venue.id)).toEqual([betaVenueId]);

    const reporterList = await listVenues(reporterAuth());
    expect(reporterList.body.data.map((venue) => venue.id)).toEqual([alphaVenueId]);

    const managerBeta = await getVenue(managerAuth(), betaVenueId);
    expect(managerBeta.status).toBe(404);
    expect(managerBeta.body.error).toMatchObject({ code: 'NOT_FOUND' });

    const managerClosed = await getVenue(managerAuth(), closedVenueId);
    expect(managerClosed.status).toBe(404);
    expect(managerClosed.body.error).toMatchObject({ code: 'NOT_FOUND' });

    const managerInactiveList = await listVenues(managerAuth(), { active: 'false' });
    expect(managerInactiveList.status).toBe(400);
    expect(managerInactiveList.body.error).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [
        {
          field: 'active',
          message: 'Non-admin users cannot list inactive venues.',
        },
      ],
    });

    const managerPatch = await updateVenue(managerAuth(), alphaVenueId, {
      name: 'Manager Renamed Arena',
    });
    expect(managerPatch.status).toBe(403);
    expect(managerPatch.body.error).toMatchObject({ code: 'FORBIDDEN' });

    const adminClosed = await getVenue(adminAuth(), closedVenueId);
    expect(adminClosed.status).toBe(200);
    expect(adminClosed.body.venue).toMatchObject({
      id: closedVenueId,
      isActive: false,
    });

    const adminAll = await listVenues(adminAuth());
    expect(adminAll.status).toBe(200);
    expect(adminAll.body.data.map((venue) => venue.id)).toEqual(
      expect.arrayContaining([alphaVenueId, betaVenueId, closedVenueId]),
    );
  });

  it('hides a deactivated venue from non-admins and restores it on reactivation', async () => {
    const name = uniqueName('Toggle Venue');
    const created = await createVenue(adminAuth(), {
      name,
      address: '1 Toggle Way',
      timezone: 'UTC',
    });
    const venueId = created.body.venue.id;

    await pool.query('INSERT INTO user_venues (user_id, venue_id) VALUES ($1, $2)', [
      managerId,
      venueId,
    ]);

    const visible = await getVenue(managerAuth(), venueId);
    expect(visible.status).toBe(200);

    const deactivated = await updateVenue(adminAuth(), venueId, { isActive: false });
    expect(deactivated.status).toBe(200);
    expect(deactivated.body.venue.isActive).toBe(false);

    const hidden = await getVenue(managerAuth(), venueId);
    expect(hidden.status).toBe(404);

    const managerList = await listVenues(managerAuth());
    expect(managerList.body.data.map((venue) => venue.id)).not.toContain(venueId);

    const adminGet = await getVenue(adminAuth(), venueId);
    expect(adminGet.status).toBe(200);
    expect(adminGet.body.venue.isActive).toBe(false);

    const adminInactive = await listVenues(adminAuth(), { active: 'false' });
    expect(adminInactive.body.data.map((venue) => venue.id)).toContain(venueId);

    const reactivated = await updateVenue(adminAuth(), venueId, { isActive: true });
    expect(reactivated.status).toBe(200);
    expect(reactivated.body.venue.isActive).toBe(true);

    const restored = await getVenue(managerAuth(), venueId);
    expect(restored.status).toBe(200);
  });

  it('does not allow the app role to delete venues', async () => {
    await expect(
      withAppClient((client) => client.query('DELETE FROM venues WHERE false')),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
