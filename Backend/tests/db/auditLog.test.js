import { beforeAll, describe, expect, it } from 'vitest';

import { bootstrapTestDatabase, migrate, withAppClient, withTestClient } from './helpers/testDb.js';

describe('audit_log privileges and append-only behavior', () => {
  let databaseUrl;

  beforeAll(async () => {
    ({ databaseUrl } = await bootstrapTestDatabase());
    await migrate('up', databaseUrl);
  });

  it('grants only the approved privileges to the app role', async () => {
    await withTestClient(databaseUrl, async (client) => {
      const { rows } = await client.query(`
        SELECT
          has_table_privilege('venueops_app', 'users', 'SELECT') AS users_select,
          has_table_privilege('venueops_app', 'users', 'INSERT') AS users_insert,
          has_table_privilege('venueops_app', 'users', 'UPDATE') AS users_update,
          has_table_privilege('venueops_app', 'users', 'DELETE') AS users_delete,
          has_table_privilege('venueops_app', 'venues', 'DELETE') AS venues_delete,
          has_table_privilege('venueops_app', 'locations', 'SELECT') AS locations_select,
          has_table_privilege('venueops_app', 'locations', 'INSERT') AS locations_insert,
          has_table_privilege('venueops_app', 'locations', 'UPDATE') AS locations_update,
          has_table_privilege('venueops_app', 'locations', 'DELETE') AS locations_delete,
          has_table_privilege('venueops_app', 'teams', 'SELECT') AS teams_select,
          has_table_privilege('venueops_app', 'teams', 'INSERT') AS teams_insert,
          has_table_privilege('venueops_app', 'teams', 'UPDATE') AS teams_update,
          has_table_privilege('venueops_app', 'teams', 'DELETE') AS teams_delete,
          has_table_privilege('venueops_app', 'team_members', 'SELECT') AS team_members_select,
          has_table_privilege('venueops_app', 'team_members', 'INSERT') AS team_members_insert,
          has_table_privilege('venueops_app', 'team_members', 'UPDATE') AS team_members_update,
          has_table_privilege('venueops_app', 'team_members', 'DELETE') AS team_members_delete,
          has_table_privilege('venueops_app', 'user_venues', 'UPDATE') AS user_venues_update,
          has_table_privilege('venueops_app', 'user_venues', 'DELETE') AS user_venues_delete,
          has_table_privilege('venueops_app', 'refresh_tokens', 'DELETE') AS refresh_tokens_delete,
          has_table_privilege('venueops_app', 'audit_log', 'SELECT') AS audit_select,
          has_table_privilege('venueops_app', 'audit_log', 'INSERT') AS audit_insert,
          has_table_privilege('venueops_app', 'audit_log', 'UPDATE') AS audit_update,
          has_table_privilege('venueops_app', 'audit_log', 'DELETE') AS audit_delete,
          has_table_privilege('venueops_app', 'audit_log', 'TRUNCATE') AS audit_truncate,
          has_table_privilege('venueops_app', 'pgmigrations', 'SELECT') AS migrations_select
      `);

      expect(rows[0]).toEqual({
        users_select: true,
        users_insert: true,
        users_update: true,
        users_delete: false,
        venues_delete: false,
        locations_select: true,
        locations_insert: true,
        locations_update: true,
        locations_delete: false,
        teams_select: true,
        teams_insert: true,
        teams_update: true,
        teams_delete: false,
        team_members_select: true,
        team_members_insert: true,
        team_members_update: true,
        team_members_delete: true,
        user_venues_update: false,
        user_venues_delete: true,
        refresh_tokens_delete: true,
        audit_select: true,
        audit_insert: true,
        audit_update: false,
        audit_delete: false,
        audit_truncate: false,
        migrations_select: false,
      });
    });
  });

  it('returns bigint audit ids as strings and rejects app-role writes', async () => {
    await withAppClient(async (client) => {
      const inserted = await client.query(
        `INSERT INTO audit_log (action, details)
         VALUES ('test.insert', '{}'::jsonb)
         RETURNING id`
      );

      expect(typeof inserted.rows[0].id).toBe('string');
      expect(inserted.rows[0].id).toMatch(/^\d+$/);

      await expect(
        client.query(`UPDATE audit_log SET action = 'test.update' WHERE id = $1`, [inserted.rows[0].id])
      ).rejects.toThrow(/permission denied/i);

      await expect(
        client.query(`DELETE FROM audit_log WHERE id = $1`, [inserted.rows[0].id])
      ).rejects.toThrow(/permission denied/i);

      await expect(client.query('TRUNCATE audit_log')).rejects.toThrow(/permission denied/i);

      await expect(client.query('DELETE FROM locations WHERE false')).rejects.toThrow(
        /permission denied/i
      );

      await expect(client.query('DELETE FROM teams WHERE false')).rejects.toThrow(
        /permission denied/i
      );

      await expect(client.query('DELETE FROM team_members WHERE false')).resolves.toMatchObject({
        rowCount: 0,
      });

      await expect(client.query('DELETE FROM users WHERE false')).rejects.toThrow(/permission denied/i);
    });
  });

  it('blocks owner updates, deletes, and truncates with triggers', async () => {
    await withTestClient(databaseUrl, async (client) => {
      const inserted = await client.query(
        `INSERT INTO audit_log (action)
         VALUES ('trigger.test')
         RETURNING id`
      );

      await expect(
        client.query(`UPDATE audit_log SET action = 'trigger.update' WHERE id = $1`, [inserted.rows[0].id])
      ).rejects.toThrow(/append-only/);

      await expect(
        client.query(`DELETE FROM audit_log WHERE id = $1`, [inserted.rows[0].id])
      ).rejects.toThrow(/append-only/);

      await expect(client.query('TRUNCATE audit_log')).rejects.toThrow(/append-only/);
    });
  });
});
