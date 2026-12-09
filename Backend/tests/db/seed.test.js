import argon2 from 'argon2';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { seedDemoUsers } from '../../scripts/seed.js';
import { bootstrapTestDatabase, migrate } from './helpers/testDb.js';

const { Pool } = pg;
const PASSWORD = 'demo-password-123';

describe('demo seed', () => {
  let databaseUrl;
  let pool;

  beforeAll(async () => {
    ({ databaseUrl } = await bootstrapTestDatabase());
    await migrate('up', databaseUrl);
    pool = new Pool({ connectionString: databaseUrl });
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('is idempotent and creates the demo data', async () => {
    await seedDemoUsers({ password: PASSWORD, pool });
    const first = await readSummary(pool);

    await seedDemoUsers({ password: PASSWORD, pool });
    const second = await readSummary(pool);

    expect(second).toEqual(first);
    expect(first).toEqual({
      venues: 2,
      users: 4,
      memberships: 6,
      admins: 1,
    });
  });

  it('stores argon2id hashes and never stores the password', async () => {
    const { rows } = await pool.query('SELECT email, password_hash FROM users ORDER BY email');

    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row.password_hash).not.toBe(PASSWORD);
      await expect(argon2.verify(row.password_hash, PASSWORD)).resolves.toBe(true);
    }

    expect(JSON.stringify(rows)).not.toContain(PASSWORD);
  });

  it('rejects short passwords and production', async () => {
    await expect(seedDemoUsers({ password: 'short', pool })).rejects.toThrow(/at least 10/);

    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await expect(seedDemoUsers({ password: PASSWORD, pool })).rejects.toThrow(/production/);
    } finally {
      if (previous === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previous;
      }
    }
  });
});

async function readSummary(pool) {
  const { rows } = await pool.query(`
    SELECT
      (SELECT count(*)::int FROM venues) AS venues,
      (SELECT count(*)::int FROM users) AS users,
      (SELECT count(*)::int FROM user_venues) AS memberships,
      (SELECT count(*)::int FROM users WHERE role = 'admin') AS admins
  `);
  return rows[0];
}
