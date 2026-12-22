import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createVenueScope } from '../../src/lib/venueScope.js';
import { createIncidentsRepository } from '../../src/modules/incidents/incidents.repository.js';
import { bootstrapTestDatabase, migrate } from './helpers/testDb.js';

const { Pool } = pg;

let setupPool;
let poolA;
let poolB;
let repositoryA;
let repositoryB;
let reporterId;
let venueAId;
let venueBId;
let locationAId;
let locationBId;
let reporterScope;
let sequence = 0;

function uniqueKey(prefix) {
  sequence += 1;
  return `${prefix}-${sequence}`;
}

function createBarrier(label) {
  let arrived = 0;
  let release;
  let timer;

  const barrier = new Promise((resolve, reject) => {
    release = () => {
      clearTimeout(timer);
      resolve();
    };
    timer = setTimeout(() => {
      const error = new Error(`${label} barrier timed out after 5000ms`);
      error.code = 'BARRIER_TIMEOUT';
      reject(error);
    }, 5000);
    timer.unref?.();
  });

  return async function waitAtBarrier() {
    arrived += 1;
    if (arrived === 2) {
      release();
    }
    await barrier;
  };
}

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

async function countIncidents({ reporterId, idempotencyKey, venueId }) {
  const clauses = ['reporter_id = $1', 'idempotency_key = $2'];
  const values = [reporterId, idempotencyKey];

  if (venueId) {
    values.push(venueId);
    clauses.push(`venue_id = $${values.length}`);
  }

  const { rows } = await setupPool.query(
    `SELECT count(*)::int AS count
     FROM incidents
     WHERE ${clauses.join(' AND ')}`,
    values,
  );
  return rows[0].count;
}

function buildInput(venueId, locationId, idempotencyKey) {
  return {
    scope: reporterScope,
    venueId,
    locationId,
    type: 'fire_safety',
    severity: 'high',
    title: `Incident ${idempotencyKey}`,
    description: `Description ${idempotencyKey}`,
    reporterId,
    idempotencyKey,
  };
}

async function createAtBarrier(barrier, repository, input) {
  await barrier();
  return repository.createIncidentIdempotent(input);
}

beforeAll(async () => {
  if (!process.env.TEST_APP_DATABASE_URL) {
    throw new Error('TEST_APP_DATABASE_URL is not set');
  }

  await bootstrapTestDatabase();
  await migrate('up');

  const connectionString = process.env.TEST_APP_DATABASE_URL;
  setupPool = new Pool({ connectionString, max: 2 });
  poolA = new Pool({ connectionString, max: 1 });
  poolB = new Pool({ connectionString, max: 1 });

  venueAId = await insertVenue('Idempotency Venue A');
  venueBId = await insertVenue('Idempotency Venue B');
  locationAId = await insertLocation(venueAId, 'Idempotency Location A');
  locationBId = await insertLocation(venueBId, 'Idempotency Location B');

  reporterId = await insertReporter({
    name: 'Idempotency Reporter',
    email: 'idempotency-reporter@example.com',
    venueIds: [venueAId, venueBId],
  });

  reporterScope = createVenueScope({
    role: 'reporter',
    venueIds: [venueAId, venueBId],
  });

  repositoryA = createIncidentsRepository({ pool: poolA });
  repositoryB = createIncidentsRepository({ pool: poolB });
});

afterAll(async () => {
  if (setupPool) {
    await setupPool.end();
  }
  if (poolA) {
    await poolA.end();
  }
  if (poolB) {
    await poolB.end();
  }
});

describe('incident idempotency through the app role', () => {
  it('returns inserted false with the original id for the same reporter, venue, and key', async () => {
    const idempotencyKey = uniqueKey('same-venue');
    const input = buildInput(venueAId, locationAId, idempotencyKey);

    const first = await repositoryA.createIncidentIdempotent(input);
    const second = await repositoryA.createIncidentIdempotent(input);

    expect(first.inserted).toBe(true);
    expect(second.inserted).toBe(false);
    expect(second.incident.id).toBe(first.incident.id);
    expect(await countIncidents({ reporterId, idempotencyKey })).toBe(1);
  });

  it('does not return a venue B replay when the key is reused in venue A', async () => {
    expect(reporterScope.venueIds).toEqual([venueAId, venueBId].sort());

    const idempotencyKey = uniqueKey('cross-venue');
    const venueBIncident = await repositoryA.createIncidentIdempotent(
      buildInput(venueBId, locationBId, idempotencyKey),
    );
    expect(venueBIncident.inserted).toBe(true);

    const foundInVenueA = await repositoryA.findIncidentByIdempotencyKey({
      scope: reporterScope,
      venueId: venueAId,
      reporterId,
      idempotencyKey,
    });
    expect(foundInVenueA).toBeNull();

    const replayInVenueA = await repositoryA.createIncidentIdempotent(
      buildInput(venueAId, locationAId, idempotencyKey),
    );
    expect(replayInVenueA).toEqual({ incident: null, inserted: false });
    expect(JSON.stringify(replayInVenueA)).not.toContain(
      venueBIncident.incident.id,
    );

    expect(
      await countIncidents({
        reporterId,
        idempotencyKey,
        venueId: venueAId,
      }),
    ).toBe(0);
    expect(
      await countIncidents({
        reporterId,
        idempotencyKey,
        venueId: venueBId,
      }),
    ).toBe(1);
  });

  it(
    'allows exactly one insert when two app-role connections race with the same key',
    async () => {
      const idempotencyKey = uniqueKey('concurrent');
      const input = buildInput(venueAId, locationAId, idempotencyKey);
      const barrier = createBarrier('incident-idempotency');

      const results = await Promise.allSettled([
        createAtBarrier(barrier, repositoryA, input),
        createAtBarrier(barrier, repositoryB, input),
      ]);

      expect(results.map((result) => result.status)).toEqual([
        'fulfilled',
        'fulfilled',
      ]);

      const values = results.map((result) => result.value);
      expect(values.filter((value) => value.inserted)).toHaveLength(1);
      expect(values.filter((value) => !value.inserted)).toHaveLength(1);
      expect(new Set(values.map((value) => value.incident.id)).size).toBe(1);
      expect(await countIncidents({ reporterId, idempotencyKey })).toBe(1);
    },
    5_000,
  );
});
