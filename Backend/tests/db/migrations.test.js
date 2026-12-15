import { beforeAll, describe, expect, it } from 'vitest';

import { bootstrapTestDatabase, migrate, withTestClient } from './helpers/testDb.js';

const EXPECTED_TABLES = [
  'audit_log',
  'locations',
  'refresh_tokens',
  'team_members',
  'teams',
  'user_venues',
  'users',
  'venues',
];

describe('PRD 01 and PRD 02 migrations', () => {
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
  }, 60000);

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

  it('enforces case-insensitive venue names and venue length checks', async () => {
    await withTestClient(databaseUrl, async (client) => {
      await client.query(
        `INSERT INTO venues (name, timezone)
         VALUES ('Venue Case', 'UTC')`
      );

      await expect(
        client.query(
          `INSERT INTO venues (name, timezone)
           VALUES ('  venue case  ', 'UTC')`
        )
      ).rejects.toMatchObject({ code: '23505' });

      await expect(
        client.query(
          `INSERT INTO venues (name, timezone)
           VALUES ('   ', 'UTC')`
        )
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        client.query(
          `INSERT INTO venues (name, timezone)
           VALUES ($1, 'UTC')`,
          ['V'.repeat(121)]
        )
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        client.query(
          `INSERT INTO venues (name, timezone)
           VALUES ('Venue Timezone', '   ')`
        )
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        client.query(
          `INSERT INTO venues (name, address, timezone)
           VALUES ('Venue Address', $1, 'UTC')`,
          ['A'.repeat(301)]
        )
      ).rejects.toMatchObject({ code: '23514' });
    });
  });

  it('enforces sibling location names and same-venue parents', async () => {
    await withTestClient(databaseUrl, async (client) => {
      const venues = await client.query(
        `INSERT INTO venues (name, timezone)
         VALUES
           ('Location Venue A', 'UTC'),
           ('Location Venue B', 'UTC')
         RETURNING id, name`
      );
      const venueA = venues.rows.find((row) => row.name === 'Location Venue A').id;
      const venueB = venues.rows.find((row) => row.name === 'Location Venue B').id;

      await client.query(
        `INSERT INTO locations (venue_id, name, kind)
         VALUES ($1, 'Gate 1', 'gate')`,
        [venueA]
      );

      await expect(
        client.query(
          `INSERT INTO locations (venue_id, name, kind)
           VALUES ($1, 'gate 1', 'gate')`,
          [venueA]
        )
      ).rejects.toMatchObject({ code: '23505' });

      await client.query(
        `INSERT INTO locations (venue_id, name, kind)
         VALUES ($1, 'Gate 1', 'gate')`,
        [venueB]
      );

      const parent = await client.query(
        `INSERT INTO locations (venue_id, name, kind)
         VALUES ($1, 'Stand A', 'stand')
         RETURNING id`,
        [venueA]
      );

      await client.query(
        `INSERT INTO locations (venue_id, parent_id, name, kind)
         VALUES ($1, $2, 'Gate 1', 'gate')`,
        [venueA, parent.rows[0].id]
      );

      await expect(
        client.query(
          `INSERT INTO locations (venue_id, parent_id, name, kind)
           VALUES ($1, $2, 'Gate 1', 'gate')`,
          [venueB, parent.rows[0].id]
        )
      ).rejects.toMatchObject({ code: '23503' });

      await expect(
        client.query(
          `INSERT INTO locations (venue_id, name, kind)
           VALUES ($1, 'Bad Kind', 'invalid')`,
          [venueA]
        )
      ).rejects.toMatchObject({ code: '23514' });
    });
  });

  it('enforces team names and team types within a venue', async () => {
    await withTestClient(databaseUrl, async (client) => {
      const venues = await client.query(
        `INSERT INTO venues (name, timezone)
         VALUES
           ('Team Venue A', 'UTC'),
           ('Team Venue B', 'UTC')
         RETURNING id, name`
      );
      const venueA = venues.rows.find((row) => row.name === 'Team Venue A').id;
      const venueB = venues.rows.find((row) => row.name === 'Team Venue B').id;

      await client.query(
        `INSERT INTO teams (venue_id, name, type)
         VALUES ($1, 'Security North', 'security')`,
        [venueA]
      );

      await expect(
        client.query(
          `INSERT INTO teams (venue_id, name, type)
           VALUES ($1, 'security north', 'security')`,
          [venueA]
        )
      ).rejects.toMatchObject({ code: '23505' });

      await client.query(
        `INSERT INTO teams (venue_id, name, type)
         VALUES ($1, 'Security North', 'security')`,
        [venueB]
      );

      await expect(
        client.query(
          `INSERT INTO teams (venue_id, name, type)
           VALUES ($1, 'Bad Team', 'invalid')`,
          [venueA]
        )
      ).rejects.toMatchObject({ code: '23514' });
    });
  });

  it('allows one lead per team', async () => {
    await withTestClient(databaseUrl, async (client) => {
      const venue = await client.query(
        `INSERT INTO venues (name, timezone)
         VALUES ('Lead Venue', 'UTC')
         RETURNING id`
      );
      const team = await client.query(
        `INSERT INTO teams (venue_id, name, type)
         VALUES ($1, 'Medical Team', 'medical')
         RETURNING id`,
        [venue.rows[0].id]
      );
      const users = await client.query(
        `INSERT INTO users (name, email, password_hash, role)
         VALUES
           ('Lead One', 'lead-one@prd02.test', 'hash', 'responder'),
           ('Lead Two', 'lead-two@prd02.test', 'hash', 'responder')
         RETURNING id, email`
      );
      const first = users.rows.find((row) => row.email === 'lead-one@prd02.test').id;
      const second = users.rows.find((row) => row.email === 'lead-two@prd02.test').id;

      await client.query(
        `INSERT INTO team_members (team_id, user_id, is_lead)
         VALUES ($1, $2, false), ($1, $3, false)`,
        [team.rows[0].id, first, second]
      );

      await client.query(
        `UPDATE team_members
         SET is_lead = true
         WHERE team_id = $1 AND user_id = $2`,
        [team.rows[0].id, first]
      );

      await expect(
        client.query(
          `UPDATE team_members
           SET is_lead = true
           WHERE team_id = $1 AND user_id = $2`,
          [team.rows[0].id, second]
        )
      ).rejects.toMatchObject({ code: '23505' });
    });
  });

  it('sets updated_at on location and team updates', async () => {
    await withTestClient(databaseUrl, async (client) => {
      const venue = await client.query(
        `INSERT INTO venues (name, timezone)
         VALUES ('Trigger PRD02 Venue', 'UTC')
         RETURNING id`
      );
      const location = await client.query(
        `INSERT INTO locations (venue_id, name, kind)
         VALUES ($1, 'Trigger Location', 'room')
         RETURNING id, updated_at`,
        [venue.rows[0].id]
      );
      const updatedLocation = await client.query(
        `UPDATE locations
         SET name = 'Trigger Location Updated'
         WHERE id = $1
         RETURNING updated_at`,
        [location.rows[0].id]
      );
      expect(new Date(updatedLocation.rows[0].updated_at).getTime()).toBeGreaterThanOrEqual(
        new Date(location.rows[0].updated_at).getTime()
      );

      const team = await client.query(
        `INSERT INTO teams (venue_id, name, type)
         VALUES ($1, 'Trigger Team', 'operations')
         RETURNING id, updated_at`,
        [venue.rows[0].id]
      );
      const updatedTeam = await client.query(
        `UPDATE teams
         SET name = 'Trigger Team Updated'
         WHERE id = $1
         RETURNING updated_at`,
        [team.rows[0].id]
      );
      expect(new Date(updatedTeam.rows[0].updated_at).getTime()).toBeGreaterThanOrEqual(
        new Date(team.rows[0].updated_at).getTime()
      );
    });
  });

  it('accepts the demo seed venue values under the new checks', async () => {
    await withTestClient(databaseUrl, async (client) => {
      await client.query(
        `INSERT INTO venues (name, address, timezone)
         VALUES
           ('Stadium Alpha', '1 Alpha Way', 'UTC'),
           ('Arena Beta', '2 Beta Way', 'UTC')`
      );

      const { rows } = await client.query(
        `SELECT name, timezone
         FROM venues
         WHERE name IN ('Stadium Alpha', 'Arena Beta')
         ORDER BY name`
      );

      expect(rows).toEqual([
        { name: 'Arena Beta', timezone: 'UTC' },
        { name: 'Stadium Alpha', timezone: 'UTC' },
      ]);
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
