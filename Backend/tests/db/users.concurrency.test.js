import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createUsersRepository } from '../../src/modules/users/users.repository.js';
import { createUsersService } from '../../src/modules/users/users.service.js';
import { bootstrapTestDatabase, migrate } from './helpers/testDb.js';

const { Pool } = pg;
const ROUNDS = Array.from({ length: 20 }, (_, index) => index + 1);
const PASSWORD = {
  generateTemporaryPassword: () => 'unused-temporary-password',
  hashPassword: async () => 'unused-password-hash',
};

let setupPool;
let poolA;
let poolB;
let serviceA;
let serviceB;
let venueId;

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
  poolA = new Pool({
    connectionString: process.env.TEST_APP_DATABASE_URL,
    max: 1,
  });
  poolB = new Pool({
    connectionString: process.env.TEST_APP_DATABASE_URL,
    max: 1,
  });

  const venue = await setupPool.query(
    `INSERT INTO venues (name, timezone, is_active)
     VALUES ('Concurrency Arena', 'UTC', true)
     RETURNING id`,
  );
  venueId = venue.rows[0].id;

  serviceA = createUsersService({
    repository: createUsersRepository({ pool: poolA }),
    password: PASSWORD,
  });
  serviceB = createUsersService({
    repository: createUsersRepository({ pool: poolB }),
    password: PASSWORD,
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

async function createFreshAdmins(label) {
  await setupPool.query(
    `UPDATE users
     SET is_active = false
     WHERE role = 'admin'`,
  );

  const emailA = `admin-${label}-a@example.com`;
  const emailB = `admin-${label}-b@example.com`;

  const users = await setupPool.query(
    `INSERT INTO users
       (name, email, password_hash, role, is_active, must_change_password, token_version)
     VALUES
       ($1, $2, 'test-hash', 'admin', true, false, 0),
       ($3, $4, 'test-hash', 'admin', true, false, 0)
     RETURNING id, email`,
    [`Admin A ${label}`, emailA, `Admin B ${label}`, emailB],
  );

  const idByEmail = new Map(users.rows.map((row) => [row.email, row.id]));
  const adminA = idByEmail.get(emailA);
  const adminB = idByEmail.get(emailB);

  await setupPool.query(
    `INSERT INTO user_venues (user_id, venue_id)
     VALUES ($1, $3), ($2, $3)`,
    [adminA, adminB, venueId],
  );

  return { adminA, adminB };
}

async function createFreshAdminsAndManagers(label) {
  const { adminA, adminB } = await createFreshAdmins(label);

  const emailC = `manager-${label}-c@example.com`;
  const emailD = `manager-${label}-d@example.com`;

  const managers = await setupPool.query(
    `INSERT INTO users
       (name, email, password_hash, role, is_active, must_change_password, token_version)
     VALUES
       ($1, $2, 'test-hash', 'manager', true, false, 0),
       ($3, $4, 'test-hash', 'manager', true, false, 0)
     RETURNING id, email`,
    [`Manager C ${label}`, emailC, `Manager D ${label}`, emailD],
  );

  const idByEmail = new Map(managers.rows.map((row) => [row.email, row.id]));
  const managerC = idByEmail.get(emailC);
  const managerD = idByEmail.get(emailD);

  await setupPool.query(
    `INSERT INTO user_venues (user_id, venue_id)
     VALUES ($1, $3), ($2, $3)`,
    [managerC, managerD, venueId],
  );

  return { adminA, adminB, managerC, managerD };
}

async function activeAdminCount() {
  const { rows } = await setupPool.query(
    `SELECT count(*)::int AS count
     FROM users
     WHERE role = 'admin' AND is_active = true`,
  );
  return rows[0].count;
}

function expectOneLastAdmin(results) {
  const fulfilled = results.filter((result) => result.status === 'fulfilled');
  const rejected = results.filter((result) => result.status === 'rejected');

  expect(fulfilled).toHaveLength(1);
  expect(rejected).toHaveLength(1);
  expect(rejected[0].reason).toMatchObject({
    status: 409,
    code: 'LAST_ADMIN',
  });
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
      error.code = `${label.toUpperCase().replace(/-/g, '_')}_BARRIER_TIMEOUT`;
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

function expectBothFulfilled(results) {
  const rejected = results.filter((result) => result.status === 'rejected');
  if (rejected.length > 0) {
    const summary = results
      .map((result, index) => {
        if (result.status === 'fulfilled') {
          return `result[${index}]: fulfilled`;
        }
        const code = result.reason?.code ?? 'NO_CODE';
        return `result[${index}]: rejected code=${String(code)}`;
      })
      .join('; ');
    throw new Error(`Expected both requests to fulfill. ${summary}`);
  }

  expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
}

function demote(service, actorId, userId) {
  return service.updateUser({
    actorId,
    userId,
    input: { role: 'manager' },
    ip: '127.0.0.1',
  });
}

function deactivate(service, actorId, userId) {
  return service.updateUser({
    actorId,
    userId,
    input: { isActive: false },
    ip: '127.0.0.1',
  });
}

describe('admin role mutation concurrency through the app role', () => {
  it.each(ROUNDS)(
    'round %i serializes two admins demoting each other',
    async (round) => {
      const { adminA, adminB } = await createFreshAdmins(`s1-${round}`);

      const results = await Promise.allSettled([
        demote(serviceA, adminA, adminB),
        demote(serviceB, adminB, adminA),
      ]);

      expectOneLastAdmin(results);
      expect(await activeAdminCount()).toBe(1);
    },
  );

  it.each(ROUNDS)(
    'round %i serializes a demotion and a deactivation of the two active admins',
    async (round) => {
      const { adminA, adminB } = await createFreshAdmins(`s2-${round}`);

      const results = await Promise.allSettled([
        demote(serviceA, adminA, adminB),
        deactivate(serviceB, adminB, adminA),
      ]);

      expectOneLastAdmin(results);
      expect(await activeAdminCount()).toBe(1);
    },
  );

  it('negative control: without the advisory lock, two non-target managers can demote both active admins', async () => {
    const { adminA, adminB, managerC, managerD } =
      await createFreshAdminsAndManagers('unlocked');

    const preCountBarrier = createBarrier('pre-count');
    const postCountBarrier = createBarrier('post-count');

    function withoutLock(repository) {
      let preCountReached = false;
      return {
        ...repository,
        acquireRoleMutationLock: async () => {},
        findActiveVenueIds: async (...args) => {
          const venueIds = await repository.findActiveVenueIds(...args);
          if (!preCountReached) {
            preCountReached = true;
            await preCountBarrier();
          }
          return venueIds;
        },
        countOtherActiveAdmins: async (...args) => {
          const count = await repository.countOtherActiveAdmins(...args);
          await postCountBarrier();
          return count;
        },
      };
    }

    const unlockedA = createUsersService({
      repository: withoutLock(createUsersRepository({ pool: poolA })),
      password: PASSWORD,
    });
    const unlockedB = createUsersService({
      repository: withoutLock(createUsersRepository({ pool: poolB })),
      password: PASSWORD,
    });

    const results = await Promise.allSettled([
      demote(unlockedA, managerC, adminB),
      demote(unlockedB, managerD, adminA),
    ]);

    expectBothFulfilled(results);
    expect(await activeAdminCount()).toBe(0);
  });
});
