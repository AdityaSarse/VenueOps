import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createAccessToken } from '../../src/lib/tokens.js';
import { createAuthRepository } from '../../src/modules/auth/auth.repository.js';
import {
  SECRET,
  createAuthTestApp,
  createVenueScopeTestDefinition,
} from '../helpers/authTestApp.js';
import { bootstrapTestDatabase, migrate } from './helpers/testDb.js';

const { Pool } = pg;

let pool;
let app;
let repository;
let managerId;
let adminId;
let responderId;
let alphaId;
let betaId;
let closedId;

beforeAll(async () => {
  if (!process.env.TEST_APP_DATABASE_URL) {
    throw new Error('TEST_APP_DATABASE_URL is not set');
  }

  await bootstrapTestDatabase();
  await migrate('up');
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
  alphaId = venueIdByName.get('Alpha Arena');
  betaId = venueIdByName.get('Beta Hall');
  closedId = venueIdByName.get('Closed Site');

  const users = await pool.query(
    `INSERT INTO users
       (name, email, password_hash, role, is_active, must_change_password, token_version)
     VALUES
       ('Manager', 'venue-scope-manager@example.com', 'test-hash', 'manager', true, false, 0),
       ('Admin', 'venue-scope-admin@example.com', 'test-hash', 'admin', true, false, 0),
       ('Responder', 'venue-scope-responder@example.com', 'test-hash', 'responder', true, false, 0)
     RETURNING id, email`,
  );
  const userIdByEmail = new Map(users.rows.map((row) => [row.email, row.id]));
  managerId = userIdByEmail.get('venue-scope-manager@example.com');
  adminId = userIdByEmail.get('venue-scope-admin@example.com');
  responderId = userIdByEmail.get('venue-scope-responder@example.com');

  repository = createAuthRepository({ pool });
  app = createAuthTestApp({
    repository,
    extraRouteDefinitions: [createVenueScopeTestDefinition({ pool })],
  }).app;
});

afterAll(async () => {
  if (pool) {
    await pool.end();
  }
});

beforeEach(async () => {
  await pool.query('DELETE FROM user_venues');
  await pool.query(
    `INSERT INTO user_venues (user_id, venue_id)
     VALUES ($1, $2), ($1, $3)`,
    [managerId, alphaId, closedId],
  );
});

function accessToken(userId, role = 'manager') {
  return createAccessToken({ userId, role, tokenVersion: 0 }, SECRET);
}

function getVenue(venueId, token) {
  return request(app)
    .get(`/test/venues/${venueId}`)
    .set('authorization', `Bearer ${token}`);
}

describe('venue scope through the app role', () => {
  it('loads only active venue memberships for the request scope', async () => {
    const user = await repository.findUserWithVenueIds(managerId);

    expect(user.venueIds).toEqual([alphaId]);
  });

  it('allows the manager own venue and returns 404 for another venue', async () => {
    const token = accessToken(managerId);

    const own = await getVenue(alphaId, token);
    expect(own.status).toBe(200);
    expect(own.body).toEqual({ id: alphaId });

    const other = await getVenue(betaId, token);
    expect(other.status).toBe(404);
    expect(other.body.error).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('uses the database role, not the token claim, to decide admin scope', async () => {
    const managerWithAdminClaim = accessToken(managerId, 'admin');
    const managerCrossVenue = await getVenue(betaId, managerWithAdminClaim);
    expect(managerCrossVenue.status).toBe(404);

    const adminWithManagerClaim = accessToken(adminId, 'manager');
    const adminCrossVenue = await getVenue(betaId, adminWithManagerClaim);
    expect(adminCrossVenue.status).toBe(200);
    expect(adminCrossVenue.body).toEqual({ id: betaId });
  });

  it('uses a fresh venue list on the next request', async () => {
    const token = accessToken(managerId);

    const before = await getVenue(betaId, token);
    expect(before.status).toBe(404);

    await pool.query(
      'INSERT INTO user_venues (user_id, venue_id) VALUES ($1, $2)',
      [managerId, betaId],
    );

    const after = await getVenue(betaId, token);
    expect(after.status).toBe(200);
    expect(after.body).toEqual({ id: betaId });
  });

  it('denies all venues when a non-admin has an empty scope', async () => {
    const token = accessToken(responderId, 'responder');

    const response = await getVenue(alphaId, token);
    expect(response.status).toBe(404);
    expect(response.body.error).toMatchObject({ code: 'NOT_FOUND' });
  });
});
