import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createVenueScope } from '../../src/lib/venueScope.js';
import { createIncidentsRepository } from '../../src/modules/incidents/incidents.repository.js';
import { bootstrapTestDatabase, migrate } from './helpers/testDb.js';

const { Pool } = pg;

let setupPool;
let repository;
let venueId;
let locationId;
let reporterId;
let reporterScope;

async function insertVenue(name) {
  const { rows } = await setupPool.query(
    `INSERT INTO venues (name, address, timezone, is_active)
     VALUES ($1, NULL, 'UTC', true)
     RETURNING id`,
    [name],
  );
  return rows[0].id;
}

async function insertLocation(venueId, name) {
  const { rows } = await setupPool.query(
    `INSERT INTO locations (venue_id, name, kind, is_active)
     VALUES ($1, $2, 'area', true)
     RETURNING id`,
    [venueId, name],
  );
  return rows[0].id;
}

async function insertReporter({ name, email, venueIds }) {
  const { rows } = await setupPool.query(
    `INSERT INTO users
       (name, email, password_hash, role, is_active, must_change_password, token_version)
     VALUES ($1, $2, 'test-hash', 'reporter', true, false, 0)
     RETURNING id`,
    [name, email],
  );

  const userId = rows[0].id;

  await setupPool.query(
    `INSERT INTO user_venues (user_id, venue_id)
     SELECT $1, unnest($2::uuid[])`,
    [userId, venueIds],
  );

  return userId;
}

async function insertIncident({ title, description }) {
  const { rows } = await setupPool.query(
    `INSERT INTO incidents
       (venue_id, location_id, type, severity, title, description, reporter_id)
     VALUES ($1, $2, 'fire_safety', 'high', $3, $4, $5)
     RETURNING id, title`,
    [venueId, locationId, title, description, reporterId],
  );
  return rows[0];
}

async function search(q) {
  return repository.listIncidents({
    scope: reporterScope,
    venueId,
    viewer: { id: reporterId, role: 'reporter' },
    filters: { q },
    cursor: null,
    limit: 50,
  });
}

beforeAll(async () => {
  if (!process.env.TEST_APP_DATABASE_URL) {
    throw new Error('TEST_APP_DATABASE_URL is not set');
  }

  await bootstrapTestDatabase();
  await migrate('up');

  setupPool = new Pool({
    connectionString: process.env.TEST_APP_DATABASE_URL,
    max: 2,
  });

  venueId = await insertVenue('Incident Search Venue');
  locationId = await insertLocation(venueId, 'Incident Search Location');
  reporterId = await insertReporter({
    name: 'Incident Search Reporter',
    email: 'incident-search-reporter@example.com',
    venueIds: [venueId],
  });

  reporterScope = createVenueScope({
    role: 'reporter',
    venueIds: [venueId],
  });
  repository = createIncidentsRepository({ pool: setupPool });

  await insertIncident({
    title: 'Fire 100% contained',
    description: 'Area cleared',
  });
  await insertIncident({
    title: 'Gate_7 blocked',
    description: 'Queue',
  });
  await insertIncident({
    title: 'Gate-7 check',
    description: 'Other',
  });
  await insertIncident({
    title: 'Fire 100 contained',
    description: 'Other',
  });
});

afterAll(async () => {
  if (setupPool) {
    await setupPool.end();
  }
});

describe('incident search escaping through the app role', () => {
  it('matches a literal percent sign', async () => {
    const rows = await search('100%');

    expect(rows.map((row) => row.title)).toEqual(['Fire 100% contained']);
  });

  it('matches a literal underscore', async () => {
    const rows = await search('Gate_7');

    expect(rows.map((row) => row.title)).toEqual(['Gate_7 blocked']);
  });

  it('matches a literal percent-only search', async () => {
    const rows = await search('%');

    expect(rows.map((row) => row.title)).toEqual(['Fire 100% contained']);
  });

  it('matches both fire incidents case-insensitively', async () => {
    const rows = await search('fire');

    expect(rows.map((row) => row.title).sort()).toEqual([
      'Fire 100% contained',
      'Fire 100 contained',
    ].sort());
  });
});
