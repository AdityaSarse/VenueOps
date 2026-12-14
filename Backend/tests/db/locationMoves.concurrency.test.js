import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createVenueScope } from '../../src/lib/venueScope.js';
import { createLocationsRepository } from '../../src/modules/locations/locations.repository.js';
import { createLocationsService } from '../../src/modules/locations/locations.service.js';
import { bootstrapTestDatabase, migrate } from './helpers/testDb.js';

const { Pool } = pg;
const SCOPE = createVenueScope({ role: 'admin' });

let setupPool;
let poolA;
let poolB;
let serviceA;
let serviceB;
let sequence = 0;

function uniqueName(prefix) {
  sequence += 1;
  return `${prefix} ${sequence}`;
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

async function insertVenue(prefix) {
  const { rows } = await setupPool.query(
    `INSERT INTO venues (name, address, timezone, is_active)
     VALUES ($1, NULL, 'UTC', true)
     RETURNING id`,
    [uniqueName(prefix)],
  );
  return rows[0].id;
}

async function insertLocation(venueId, { name, kind = 'area', parentId = null }) {
  const { rows } = await setupPool.query(
    `INSERT INTO locations (venue_id, parent_id, name, kind, is_active)
     VALUES ($1, $2, $3, $4, true)
     RETURNING id`,
    [venueId, parentId, name, kind],
  );
  return rows[0].id;
}

async function locationRows(ids) {
  const { rows } = await setupPool.query(
    `SELECT id, parent_id, is_active
     FROM locations
     WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  return new Map(rows.map((row) => [row.id, row]));
}

async function activeUnderInactiveCount(venueId) {
  const { rows } = await setupPool.query(
    `SELECT count(*)::int AS count
     FROM locations child
     JOIN locations parent ON parent.id = child.parent_id
     WHERE child.venue_id = $1
       AND child.is_active = true
       AND parent.is_active = false`,
    [venueId],
  );
  return rows[0].count;
}

function moveLocation(service, venueId, locationId, parentId) {
  return service.updateLocation({
    actorId: null,
    scope: SCOPE,
    venueId,
    locationId,
    input: { parentId },
    ip: '127.0.0.1',
  });
}

function deactivateLocation(service, venueId, locationId) {
  return service.updateLocation({
    actorId: null,
    scope: SCOPE,
    venueId,
    locationId,
    input: { isActive: false },
    ip: '127.0.0.1',
  });
}

async function startTogether(barrier, fn) {
  await barrier();
  return fn();
}

function expectAllFulfilled(results) {
  const rejected = results.find((result) => result.status === 'rejected');
  if (rejected) {
    throw rejected.reason;
  }

  expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
}

function createUnlockedMoveRepository(
  repository,
  parentReadBarrier,
  parentUpdateBarrier,
) {
  return {
    ...repository,
    lockVenueTree: async () => {},
    findParentForWrite: async (...args) => {
      const parent = await repository.findParentForWrite(...args);
      await parentReadBarrier();
      return parent;
    },
    updateLocation: async (args, db) => {
      if (Object.hasOwn(args.changes, 'parentId')) {
        await parentUpdateBarrier();
      }
      return repository.updateLocation(args, db);
    },
  };
}

function createUnlockedDeactivateRepository(
  repository,
  parentReadBarrier,
  subtreeUpdatedBarrier,
) {
  return {
    ...repository,
    lockVenueTree: async () => {},
    findLocationForUpdate: async (...args) => {
      await parentReadBarrier();
      return repository.findLocationForUpdate(...args);
    },
    deactivateSubtree: async (...args) => {
      const updated = await repository.deactivateSubtree(...args);
      await subtreeUpdatedBarrier();
      return updated;
    },
  };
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

  serviceA = createLocationsService({
    repository: createLocationsRepository({ pool: poolA }),
  });
  serviceB = createLocationsService({
    repository: createLocationsRepository({ pool: poolB }),
  });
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

describe('location move concurrency through the app role', () => {
  it(
    'serializes two concurrent moves of one subtree',
    async () => {
      const venueId = await insertVenue('Concurrent Moves Venue');
      const rootAId = await insertLocation(venueId, {
        name: uniqueName('Concurrent Move A'),
      });
      const childA1Id = await insertLocation(venueId, {
        name: uniqueName('Concurrent Move A1'),
        kind: 'room',
        parentId: rootAId,
      });
      const rootBId = await insertLocation(venueId, {
        name: uniqueName('Concurrent Move B'),
      });
      const rootCId = await insertLocation(venueId, {
        name: uniqueName('Concurrent Move C'),
      });

      const barrier = createBarrier('concurrent-moves');
      const results = await Promise.allSettled([
        startTogether(barrier, () =>
          moveLocation(serviceA, venueId, rootAId, rootBId),
        ),
        startTogether(barrier, () =>
          moveLocation(serviceB, venueId, rootAId, rootCId),
        ),
      ]);

      expectAllFulfilled(results);

      const rows = await locationRows([rootAId, childA1Id, rootBId, rootCId]);
      expect(rows.get(rootAId)).toMatchObject({ is_active: true });
      expect([rootBId, rootCId]).toContain(rows.get(rootAId).parent_id);
      expect(rows.get(childA1Id)).toMatchObject({
        parent_id: rootAId,
        is_active: true,
      });
      expect(rows.get(rootBId)).toMatchObject({ is_active: true });
      expect(rows.get(rootCId)).toMatchObject({ is_active: true });
    },
    5_000,
  );

  it(
    'allows only valid outcomes when a move races deactivation',
    async () => {
      const venueId = await insertVenue('Move Deactivate Venue');
      const rootAId = await insertLocation(venueId, {
        name: uniqueName('Race Move A'),
      });
      const rootBId = await insertLocation(venueId, {
        name: uniqueName('Race Deactivate B'),
      });

      const barrier = createBarrier('move-vs-deactivate');
      const results = await Promise.allSettled([
        startTogether(barrier, () =>
          moveLocation(serviceA, venueId, rootAId, rootBId),
        ),
        startTogether(barrier, () =>
          deactivateLocation(serviceB, venueId, rootBId),
        ),
      ]);

      const [moveResult, deactivateResult] = results;
      if (deactivateResult.status === 'rejected') {
        throw deactivateResult.reason;
      }
      expect(deactivateResult.status).toBe('fulfilled');

      const rows = await locationRows([rootAId, rootBId]);
      expect(rows.get(rootBId)).toMatchObject({ is_active: false });

      if (moveResult.status === 'fulfilled') {
        expect(rows.get(rootAId)).toMatchObject({
          parent_id: rootBId,
          is_active: false,
        });
      } else {
        expect(moveResult.reason).toMatchObject({
          status: 409,
          code: 'PARENT_INACTIVE',
        });
        expect(rows.get(rootAId)).toMatchObject({
          parent_id: null,
          is_active: true,
        });
      }

      expect(await activeUnderInactiveCount(venueId)).toBe(0);
    },
    5_000,
  );

  it(
    'negative control: without the venue tree lock, an active move can land under a parent deactivated by ancestor cascade',
    async () => {
      const venueId = await insertVenue('Unlocked Move Venue');
      const rootAId = await insertLocation(venueId, {
        name: uniqueName('Unlocked Move A'),
      });
      const rootCId = await insertLocation(venueId, {
        name: uniqueName('Unlocked Deactivate C'),
      });
      const parentBId = await insertLocation(venueId, {
        name: uniqueName('Unlocked Deactivate B'),
        parentId: rootCId,
      });

      const parentReadBarrier = createBarrier('unlocked-parent-read');
      const parentUpdateBarrier = createBarrier('unlocked-subtree-before-parent-update');

      const unlockedMove = createLocationsService({
        repository: createUnlockedMoveRepository(
          createLocationsRepository({ pool: poolA }),
          parentReadBarrier,
          parentUpdateBarrier,
        ),
      });
      const unlockedDeactivate = createLocationsService({
        repository: createUnlockedDeactivateRepository(
          createLocationsRepository({ pool: poolB }),
          parentReadBarrier,
          parentUpdateBarrier,
        ),
      });

      const results = await Promise.allSettled([
        moveLocation(unlockedMove, venueId, rootAId, parentBId),
        deactivateLocation(unlockedDeactivate, venueId, rootCId),
      ]);

      expectAllFulfilled(results);

      const rows = await locationRows([rootAId, parentBId, rootCId]);
      expect(rows.get(rootCId)).toMatchObject({ is_active: false });
      expect(rows.get(parentBId)).toMatchObject({
        parent_id: rootCId,
        is_active: false,
      });
      expect(rows.get(rootAId)).toMatchObject({
        parent_id: parentBId,
        is_active: true,
      });
      expect(await activeUnderInactiveCount(venueId)).toBe(1);
    },
    5_000,
  );
});
