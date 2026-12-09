import { beforeAll, describe, expect, it } from 'vitest';

import { bootstrapTestDatabase, migrate, withTestClient } from './helpers/testDb.js';

const EXPECTED_TABLES = ['audit_log', 'refresh_tokens', 'user_venues', 'users', 'venues'];

describe('PRD 01 migrations', () => {
  let databaseUrl;

  beforeAll(async () => {
    ({ databaseUrl } = await bootstrapTestDatabase());
  });

  it('runs up, down, and up cleanly', async () => {
    await migrate('up', databaseUrl);
    await expectTables(databaseUrl, true);

    await migrate('down', databaseUrl);
    await expectTables(databaseUrl, false);

    await migrate('up', databaseUrl);
    await expectTables(databaseUrl, true);
  });

  it('uses citext for email and enforces the role check', async () => {
    await withTestClient(databaseUrl, async (client) => {
      const columns = await client.query(`
        SELECT data_type, udt_name
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'email'
      `);
      expect(columns.rows[0]).toEqual({ data_type: 'USER-DEFINED', udt_name: 'citext' });

      await client.query(
        `INSERT INTO users (name, email, password_hash, role)
         VALUES ('One', 'One@Example.com', 'hash', 'admin')`
      );

      await expect(
        client.query(
          `INSERT INTO users (name, email, password_hash, role)
           VALUES ('Two', 'one@example.com', 'hash', 'admin')`
        )
      ).rejects.toMatchObject({ code: '23505' });

      await expect(
        client.query(
          `INSERT INTO users (name, email, password_hash, role)
           VALUES ('Three', 'three@example.com', 'hash', 'owner')`
        )
      ).rejects.toMatchObject({ code: '23514' });
    });
  });

  it('sets updated_at on update', async () => {
    await withTestClient(databaseUrl, async (client) => {
      const inserted = await client.query(
        `INSERT INTO venues (name, timezone)
         VALUES ('Trigger Venue', 'UTC')
         RETURNING id, updated_at`
      );
      const venue = inserted.rows[0];

      const updated = await client.query(
        `UPDATE venues SET name = 'Trigger Venue Updated' WHERE id = $1 RETURNING updated_at`,
        [venue.id]
      );

      expect(new Date(updated.rows[0].updated_at).getTime()).toBeGreaterThanOrEqual(
        new Date(venue.updated_at).getTime()
      );
    });
  });

  it('uses a bigint identity for audit_log.id', async () => {
    await withTestClient(databaseUrl, async (client) => {
      const column = await client.query(`
        SELECT data_type, is_identity
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'audit_log' AND column_name = 'id'
      `);
      expect(column.rows[0]).toEqual({ data_type: 'bigint', is_identity: 'YES' });
    });
  });
});

async function expectTables(databaseUrl, present) {
  await withTestClient(databaseUrl, async (client) => {
    const result = await client.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
      [EXPECTED_TABLES]
    );
    const names = result.rows.map((row) => row.table_name).sort();
    expect(names).toEqual(present ? [...EXPECTED_TABLES].sort() : []);
  });
}
