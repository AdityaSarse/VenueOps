import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
const SECRET = 'l'.repeat(32);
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
let alphaVenueId;
let betaVenueId;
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

async function insertVenue(name) {
  const { rows } = await pool.query(
    `INSERT INTO venues (name, address, timezone, is_active)
     VALUES ($1, NULL, 'UTC', true)
     RETURNING id`,
    [name],
  );
  return rows[0].id;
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

function createLocation(auth, venueId, payload) {
  return request(app).post(`/venues/${venueId}/locations`).set(auth).send(payload);
}

function listLocations(auth, venueId, query = {}) {
  return request(app).get(`/venues/${venueId}/locations`).set(auth).query(query);
}

function getLocation(auth, venueId, locationId) {
  return request(app).get(`/venues/${venueId}/locations/${locationId}`).set(auth);
}

function updateLocation(auth, venueId, locationId, payload) {
  return request(app)
    .patch(`/venues/${venueId}/locations/${locationId}`)
    .set(auth)
    .send(payload);
}

async function locationRows(ids) {
  const { rows } = await pool.query(
    `SELECT id, parent_id, is_active
     FROM locations
     WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  return new Map(rows.map((row) => [row.id, row]));
}

function expectPublicLocation(location) {
  expect(Object.keys(location).sort()).toEqual([
    'createdAt',
    'id',
    'isActive',
    'kind',
    'name',
    'parentId',
    'updatedAt',
    'venueId',
  ]);
  expect(location).not.toHaveProperty('created_at');
  expect(location).not.toHaveProperty('updated_at');
  expect(location).not.toHaveProperty('is_active');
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
       ('Beta Hall', '2 Beta Way', 'UTC', true)
     RETURNING id, name`,
  );
  const venueIdByName = new Map(venues.rows.map((row) => [row.name, row.id]));
  alphaVenueId = venueIdByName.get('Alpha Arena');
  betaVenueId = venueIdByName.get('Beta Hall');

  adminId = await insertUser({
    name: 'Location Admin',
    email: 'location-admin@example.com',
    role: 'admin',
    venueIds: [],
  });
  await insertUser({
    name: 'Location Manager',
    email: 'location-manager@example.com',
    role: 'manager',
    venueIds: [alphaVenueId],
  });
  await insertUser({
    name: 'Location Responder',
    email: 'location-responder@example.com',
    role: 'responder',
    venueIds: [betaVenueId],
  });
  await insertUser({
    name: 'Location Reporter',
    email: 'location-reporter@example.com',
    role: 'reporter',
    venueIds: [alphaVenueId],
  });

  app = createApp({
    config: CONFIG,
    logger: createLogger({ level: 'silent' }),
    pool,
    redis: createFakeRedis(),
  });

  adminToken = (await login('location-admin@example.com')).body.accessToken;
  managerToken = (await login('location-manager@example.com')).body.accessToken;
  responderToken = (await login('location-responder@example.com')).body.accessToken;
  reporterToken = (await login('location-reporter@example.com')).body.accessToken;
});

afterAll(async () => {
  if (pool) {
    await pool.end();
  }
});

describe('locations integration through the app role', () => {
  it('creates a four-level tree, rejects a fifth level, and writes no failure audit', async () => {
    const beforeCreate = await latestAuditId();
    const level1Name = uniqueName('Tree Level 1');

    const level1 = await createLocation(adminAuth(), alphaVenueId, {
      name: level1Name,
      kind: 'area',
    });
    expect(level1.status).toBe(201);
    expectPublicLocation(level1.body.location);
    expect(level1.body.location).toMatchObject({
      venueId: alphaVenueId,
      parentId: null,
      isActive: true,
    });

    const level1Id = level1.body.location.id;

    const level2 = await createLocation(adminAuth(), alphaVenueId, {
      name: uniqueName('Tree Level 2'),
      kind: 'gate',
      parentId: level1Id,
    });
    expect(level2.status).toBe(201);
    const level2Id = level2.body.location.id;

    const level3 = await createLocation(adminAuth(), alphaVenueId, {
      name: uniqueName('Tree Level 3'),
      kind: 'stand',
      parentId: level2Id,
    });
    expect(level3.status).toBe(201);
    const level3Id = level3.body.location.id;

    const level4 = await createLocation(adminAuth(), alphaVenueId, {
      name: uniqueName('Tree Level 4'),
      kind: 'room',
      parentId: level3Id,
    });
    expect(level4.status).toBe(201);
    const level4Id = level4.body.location.id;
    expect(level4.body.location.parentId).toBe(level3Id);

    const fetchedLevel4 = await getLocation(adminAuth(), alphaVenueId, level4Id);
    expect(fetchedLevel4.status).toBe(200);
    expect(fetchedLevel4.body.location.parentId).toBe(level3Id);

    const createAudits = await auditsSince(beforeCreate);
    expect(createAudits).toHaveLength(4);
    expect(createAudits.map((audit) => audit.action)).toEqual(
      Array(4).fill('location.created'),
    );
    expect(createAudits[0]).toMatchObject({
      actor_id: adminId,
      action: 'location.created',
      entity_type: 'location',
      entity_id: level1Id,
    });
    expect(createAudits[0].details).toMatchObject({
      changedFields: ['name', 'kind', 'parentId', 'isActive'],
      before: null,
      after: {
        name: level1Name,
        kind: 'area',
        parentId: null,
        isActive: true,
      },
    });

    const beforeFailure = await latestAuditId();
    const fifthLevel = await createLocation(adminAuth(), alphaVenueId, {
      name: uniqueName('Tree Level 5'),
      kind: 'room',
      parentId: level4Id,
    });

    expect(fifthLevel.status).toBe(409);
    expect(fifthLevel.body.error).toMatchObject({ code: 'MAX_DEPTH_EXCEEDED' });
    expect(await auditsSince(beforeFailure)).toHaveLength(0);
  });

  it('rejects sibling duplicate names case-insensitively without audit rows', async () => {
    const parent = await createLocation(adminAuth(), alphaVenueId, {
      name: uniqueName('Sibling Parent'),
      kind: 'area',
    });
    expect(parent.status).toBe(201);
    const parentId = parent.body.location.id;

    const childName = uniqueName('Sibling Child');
    const child = await createLocation(adminAuth(), alphaVenueId, {
      name: childName,
      kind: 'room',
      parentId,
    });
    expect(child.status).toBe(201);

    const otherChildName = uniqueName('Sibling Other');
    const otherChild = await createLocation(adminAuth(), alphaVenueId, {
      name: otherChildName,
      kind: 'room',
      parentId,
    });
    expect(otherChild.status).toBe(201);
    const otherChildId = otherChild.body.location.id;

    const beforeDuplicateCreate = await latestAuditId();
    const duplicateCreate = await createLocation(adminAuth(), alphaVenueId, {
      name: `  ${childName.toLowerCase()}  `,
      kind: 'room',
      parentId,
    });
    expect(duplicateCreate.status).toBe(409);
    expect(duplicateCreate.body.error).toMatchObject({ code: 'NAME_TAKEN' });
    expect(await auditsSince(beforeDuplicateCreate)).toHaveLength(0);

    const beforeDuplicateUpdate = await latestAuditId();
    const duplicateUpdate = await updateLocation(
      adminAuth(),
      alphaVenueId,
      otherChildId,
      { name: childName.toUpperCase() },
    );
    expect(duplicateUpdate.status).toBe(409);
    expect(duplicateUpdate.body.error).toMatchObject({ code: 'NAME_TAKEN' });
    expect(await auditsSince(beforeDuplicateUpdate)).toHaveLength(0);

    const fetchedOther = await getLocation(adminAuth(), alphaVenueId, otherChildId);
    expect(fetchedOther.status).toBe(200);
    expect(fetchedOther.body.location.name).toBe(otherChildName);

    const rootName = uniqueName('Sibling Root');
    const root = await createLocation(adminAuth(), alphaVenueId, {
      name: rootName,
      kind: 'area',
    });
    expect(root.status).toBe(201);

    const beforeRootDuplicate = await latestAuditId();
    const duplicateRoot = await createLocation(adminAuth(), alphaVenueId, {
      name: `  ${rootName.toUpperCase()}  `,
      kind: 'area',
    });
    expect(duplicateRoot.status).toBe(409);
    expect(duplicateRoot.body.error).toMatchObject({ code: 'NAME_TAKEN' });
    expect(await auditsSince(beforeRootDuplicate)).toHaveLength(0);
  });

  it('moves a subtree and audits the parent change', async () => {
    const newParent = await createLocation(adminAuth(), alphaVenueId, {
      name: uniqueName('Move New Parent'),
      kind: 'area',
    });
    expect(newParent.status).toBe(201);
    const newParentId = newParent.body.location.id;

    const target = await createLocation(adminAuth(), alphaVenueId, {
      name: uniqueName('Move Target'),
      kind: 'area',
    });
    expect(target.status).toBe(201);
    const targetId = target.body.location.id;

    const child = await createLocation(adminAuth(), alphaVenueId, {
      name: uniqueName('Move Child'),
      kind: 'room',
      parentId: targetId,
    });
    expect(child.status).toBe(201);
    const childId = child.body.location.id;

    const beforeMove = await latestAuditId();
    const moved = await updateLocation(adminAuth(), alphaVenueId, targetId, {
      parentId: newParentId,
    });

    expect(moved.status).toBe(200);
    expect(moved.body.location.parentId).toBe(newParentId);

    const fetchedChild = await getLocation(adminAuth(), alphaVenueId, childId);
    expect(fetchedChild.status).toBe(200);
    expect(fetchedChild.body.location.parentId).toBe(targetId);

    const rows = await locationRows([targetId, childId]);
    expect(rows.get(targetId)).toMatchObject({ parent_id: newParentId });
    expect(rows.get(childId)).toMatchObject({ parent_id: targetId });

    const moveAudits = await auditsSince(beforeMove);
    expect(moveAudits).toHaveLength(1);
    expect(moveAudits[0]).toMatchObject({
      actor_id: adminId,
      action: 'location.moved',
      entity_type: 'location',
      entity_id: targetId,
    });
    expect(moveAudits[0].details).toMatchObject({
      changedFields: ['parentId'],
      before: { parentId: null },
      after: { parentId: newParentId },
    });
  });

  it('rejects a cycle without an audit row', async () => {
    const root = await createLocation(adminAuth(), alphaVenueId, {
      name: uniqueName('Cycle Root'),
      kind: 'area',
    });
    expect(root.status).toBe(201);
    const rootId = root.body.location.id;

    const child = await createLocation(adminAuth(), alphaVenueId, {
      name: uniqueName('Cycle Child'),
      kind: 'room',
      parentId: rootId,
    });
    expect(child.status).toBe(201);
    const childId = child.body.location.id;

    const beforeCycle = await latestAuditId();
    const cycle = await updateLocation(adminAuth(), alphaVenueId, rootId, {
      parentId: childId,
    });

    expect(cycle.status).toBe(409);
    expect(cycle.body.error).toMatchObject({ code: 'CYCLE_NOT_ALLOWED' });
    expect(await auditsSince(beforeCycle)).toHaveLength(0);

    const fetchedRoot = await getLocation(adminAuth(), alphaVenueId, rootId);
    expect(fetchedRoot.status).toBe(200);
    expect(fetchedRoot.body.location.parentId).toBeNull();
  });

  it('cascades deactivation and reactivates only the requested location with audits', async () => {
    const root = await createLocation(adminAuth(), alphaVenueId, {
      name: uniqueName('Cascade Root'),
      kind: 'area',
    });
    expect(root.status).toBe(201);
    const rootId = root.body.location.id;

    const child = await createLocation(adminAuth(), alphaVenueId, {
      name: uniqueName('Cascade Child'),
      kind: 'stand',
      parentId: rootId,
    });
    expect(child.status).toBe(201);
    const childId = child.body.location.id;

    const grandchild = await createLocation(adminAuth(), alphaVenueId, {
      name: uniqueName('Cascade Grandchild'),
      kind: 'room',
      parentId: childId,
    });
    expect(grandchild.status).toBe(201);
    const grandchildId = grandchild.body.location.id;

    const beforeDeactivate = await latestAuditId();
    const deactivated = await updateLocation(adminAuth(), alphaVenueId, rootId, {
      isActive: false,
    });
    expect(deactivated.status).toBe(200);
    expect(deactivated.body.location.isActive).toBe(false);

    const inactiveRows = await locationRows([rootId, childId, grandchildId]);
    expect(inactiveRows.get(rootId)).toMatchObject({ is_active: false });
    expect(inactiveRows.get(childId)).toMatchObject({ is_active: false });
    expect(inactiveRows.get(grandchildId)).toMatchObject({ is_active: false });

    const deactivateAudits = await auditsSince(beforeDeactivate);
    expect(deactivateAudits).toHaveLength(1);
    expect(deactivateAudits[0]).toMatchObject({
      actor_id: adminId,
      action: 'location.deactivated',
      entity_type: 'location',
      entity_id: rootId,
    });
    expect(deactivateAudits[0].details).toMatchObject({
      changedFields: ['isActive'],
      before: { isActive: true },
      after: { isActive: false },
      cascadeCount: 3,
    });

    const beforeReactivate = await latestAuditId();
    const reactivated = await updateLocation(adminAuth(), alphaVenueId, rootId, {
      isActive: true,
    });
    expect(reactivated.status).toBe(200);
    expect(reactivated.body.location.isActive).toBe(true);

    const reactivatedRows = await locationRows([rootId, childId, grandchildId]);
    expect(reactivatedRows.get(rootId)).toMatchObject({ is_active: true });
    expect(reactivatedRows.get(childId)).toMatchObject({ is_active: false });
    expect(reactivatedRows.get(grandchildId)).toMatchObject({ is_active: false });

    const reactivateAudits = await auditsSince(beforeReactivate);
    expect(reactivateAudits).toHaveLength(1);
    expect(reactivateAudits[0]).toMatchObject({
      actor_id: adminId,
      action: 'location.reactivated',
      entity_type: 'location',
      entity_id: rootId,
    });
    expect(reactivateAudits[0].details).toMatchObject({
      changedFields: ['isActive'],
      before: { isActive: false },
      after: { isActive: true },
    });
    expect(reactivateAudits[0].details).not.toHaveProperty('cascadeCount');
  });

  it('enforces venue isolation for all roles', async () => {
    const alphaLocation = await createLocation(adminAuth(), alphaVenueId, {
      name: uniqueName('Isolation Alpha'),
      kind: 'area',
    });
    expect(alphaLocation.status).toBe(201);
    const alphaLocationId = alphaLocation.body.location.id;

    const betaLocation = await createLocation(adminAuth(), betaVenueId, {
      name: uniqueName('Isolation Beta'),
      kind: 'area',
    });
    expect(betaLocation.status).toBe(201);
    const betaLocationId = betaLocation.body.location.id;

    const cases = [
      {
        auth: managerAuth(),
        ownVenueId: alphaVenueId,
        otherVenueId: betaVenueId,
        ownLocationId: alphaLocationId,
        otherLocationId: betaLocationId,
      },
      {
        auth: responderAuth(),
        ownVenueId: betaVenueId,
        otherVenueId: alphaVenueId,
        ownLocationId: betaLocationId,
        otherLocationId: alphaLocationId,
      },
      {
        auth: reporterAuth(),
        ownVenueId: alphaVenueId,
        otherVenueId: betaVenueId,
        ownLocationId: alphaLocationId,
        otherLocationId: betaLocationId,
      },
    ];

    for (const testCase of cases) {
      const ownList = await listLocations(testCase.auth, testCase.ownVenueId);
      expect(ownList.status).toBe(200);
      expect(ownList.body.data.map((location) => location.id)).toContain(
        testCase.ownLocationId,
      );
      expect(ownList.body.data.map((location) => location.id)).not.toContain(
        testCase.otherLocationId,
      );
      expect(
        ownList.body.data.every(
          (location) => location.venueId === testCase.ownVenueId,
        ),
      ).toBe(true);

      const ownGet = await getLocation(
        testCase.auth,
        testCase.ownVenueId,
        testCase.ownLocationId,
      );
      expect(ownGet.status).toBe(200);

      const otherList = await listLocations(testCase.auth, testCase.otherVenueId);
      expect(otherList.status).toBe(404);
      expect(otherList.body.error).toMatchObject({ code: 'NOT_FOUND' });

      const otherGet = await getLocation(
        testCase.auth,
        testCase.otherVenueId,
        testCase.otherLocationId,
      );
      expect(otherGet.status).toBe(404);
      expect(otherGet.body.error).toMatchObject({ code: 'NOT_FOUND' });
    }

    const adminAlpha = await listLocations(adminAuth(), alphaVenueId);
    expect(adminAlpha.status).toBe(200);
    expect(adminAlpha.body.data.map((location) => location.id)).toContain(
      alphaLocationId,
    );

    const adminBeta = await listLocations(adminAuth(), betaVenueId);
    expect(adminBeta.status).toBe(200);
    expect(adminBeta.body.data.map((location) => location.id)).toContain(
      betaLocationId,
    );

    const adminAlphaGet = await getLocation(
      adminAuth(),
      alphaVenueId,
      alphaLocationId,
    );
    expect(adminAlphaGet.status).toBe(200);

    const adminBetaGet = await getLocation(adminAuth(), betaVenueId, betaLocationId);
    expect(adminBetaGet.status).toBe(200);
  });

  it('does not allow the app role to delete locations', async () => {
    await expect(
      withAppClient((client) => client.query('DELETE FROM locations WHERE false')),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it(
    'caps location lists at 2000 rows and reports hasMore',
    async () => {
      const capVenueId = await insertVenue(uniqueName('List Cap Venue'));

      await pool.query(
        `INSERT INTO locations (venue_id, name, kind, is_active)
         SELECT $1, 'Cap Location ' || lpad(g::text, 4, '0'), 'room', true
         FROM generate_series(1, 2001) AS g`,
        [capVenueId],
      );

      const response = await listLocations(adminAuth(), capVenueId);

      expect(response.status).toBe(200);
      expect(response.body.hasMore).toBe(true);
      expect(response.body.data).toHaveLength(2000);
      expect(response.body.data[0].name).toBe('Cap Location 0001');
      expect(response.body.data[1999].name).toBe('Cap Location 2000');
      expect(response.body.data.some((location) => location.name === 'Cap Location 2001')).toBe(
        false,
      );
      expect(
        response.body.data.every((location) => location.venueId === capVenueId),
      ).toBe(true);
      expectPublicLocation(response.body.data[0]);
    },
    15_000,
  );
});
