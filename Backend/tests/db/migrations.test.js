import { beforeAll, describe, expect, it } from 'vitest';

import {
  bootstrapTestDatabase,
  migrate,
  withAppClient,
  withTestClient,
} from './helpers/testDb.js';

const EXPECTED_TABLES = [
  'audit_log',
  'incident_comments',
  'incidents',
  'locations',
  'refresh_tokens',
  'team_members',
  'teams',
  'user_venues',
  'users',
  'venues',
];

describe('PRD 01, PRD 02, and PRD 03 migrations', () => {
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

  it('enforces incident constraints', async () => {
    await withTestClient(databaseUrl, async (client) => {
      const fixture = await insertIncidentFixtures(client, 'Incident Constraints');

      const inserted = await client.query(
        `INSERT INTO incidents
           (venue_id, location_id, type, severity, title, description, reporter_id)
         VALUES ($1, $2, 'fire_safety', 'high', 'Valid incident', 'Valid description', $3)
         RETURNING id, status`,
        [fixture.venueA, fixture.locationA, fixture.reporterA]
      );
      expect(inserted.rows[0].status).toBe('reported');
      const incidentId = inserted.rows[0].id;

      await expect(
        client.query(
          `INSERT INTO incidents
             (venue_id, location_id, type, severity, title, description, reporter_id)
           VALUES ($1, $2, 'invalid', 'high', 'Invalid type', 'Description', $3)`,
          [fixture.venueA, fixture.locationA, fixture.reporterA]
        )
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        client.query(
          `INSERT INTO incidents
             (venue_id, location_id, type, severity, title, description, reporter_id)
           VALUES ($1, $2, 'security', 'invalid', 'Invalid severity', 'Description', $3)`,
          [fixture.venueA, fixture.locationA, fixture.reporterA]
        )
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        client.query(
          `INSERT INTO incidents
             (venue_id, location_id, type, severity, status, title, description, reporter_id)
           VALUES ($1, $2, 'security', 'high', 'invalid', 'Invalid status', 'Description', $3)`,
          [fixture.venueA, fixture.locationA, fixture.reporterA]
        )
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        client.query(
          `INSERT INTO incidents
             (venue_id, location_id, type, severity, title, description, reporter_id)
           VALUES ($1, $2, 'security', 'high', '   ', 'Description', $3)`,
          [fixture.venueA, fixture.locationA, fixture.reporterA]
        )
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        client.query(
          `INSERT INTO incidents
             (venue_id, location_id, type, severity, title, description, reporter_id)
           VALUES ($1, $2, 'security', 'high', $3, 'Description', $4)`,
          [fixture.venueA, fixture.locationA, 'T'.repeat(121), fixture.reporterA]
        )
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        client.query(
          `INSERT INTO incidents
             (venue_id, location_id, type, severity, title, description, reporter_id)
           VALUES ($1, $2, 'security', 'high', 'Invalid description', '   ', $3)`,
          [fixture.venueA, fixture.locationA, fixture.reporterA]
        )
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        client.query(
          `INSERT INTO incidents
             (venue_id, location_id, type, severity, title, description, reporter_id)
           VALUES ($1, $2, 'security', 'high', 'Long description', $3, $4)`,
          [fixture.venueA, fixture.locationA, 'D'.repeat(4001), fixture.reporterA]
        )
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        client.query(
          `INSERT INTO incidents
             (venue_id, location_id, type, severity, title, description, reporter_id, idempotency_key)
           VALUES ($1, $2, 'security', 'high', 'Short key', 'Description', $3, $4)`,
          [fixture.venueA, fixture.locationA, fixture.reporterA, 'k'.repeat(7)]
        )
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        client.query(
          `INSERT INTO incidents
             (venue_id, location_id, type, severity, title, description, reporter_id, idempotency_key)
           VALUES ($1, $2, 'security', 'high', 'Long key', 'Description', $3, $4)`,
          [fixture.venueA, fixture.locationA, fixture.reporterA, 'k'.repeat(129)]
        )
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        client.query(
          `UPDATE incidents SET status = 'resolved' WHERE id = $1`,
          [incidentId]
        )
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        client.query(
          `UPDATE incidents SET status = 'closed' WHERE id = $1`,
          [incidentId]
        )
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        client.query(
          `UPDATE incidents SET status = 'cancelled' WHERE id = $1`,
          [incidentId]
        )
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        client.query(
          `INSERT INTO incidents
             (venue_id, location_id, type, severity, title, description, reporter_id, assigned_user_id)
           VALUES ($1, $2, 'security', 'high', 'Assignee without team', 'Description', $3, $3)`,
          [fixture.venueA, fixture.locationA, fixture.reporterA]
        )
      ).rejects.toMatchObject({ code: '23514' });

      const cancelled = await client.query(
        `INSERT INTO incidents
           (venue_id, location_id, type, severity, status, title, description, reporter_id, status_reason)
         VALUES ($1, $2, 'security', 'high', 'cancelled', 'Cancelled incident', 'Description', $3, 'duplicate')
         RETURNING id`,
        [fixture.venueA, fixture.locationA, fixture.reporterA]
      );

      const reopened = await client.query(
        `UPDATE incidents
         SET status = 'reported', status_reason = NULL
         WHERE id = $1
         RETURNING status, status_reason`,
        [cancelled.rows[0].id]
      );
      expect(reopened.rows[0]).toEqual({
        status: 'reported',
        status_reason: null,
      });
    });
  });

  it('enforces incident references and idempotency', async () => {
    await withTestClient(databaseUrl, async (client) => {
      const fixture = await insertIncidentFixtures(client, 'Incident References');
      const idempotencyKey = 'idem-references-001';

      await expect(
        client.query(
          `INSERT INTO incidents
             (venue_id, location_id, type, severity, title, description, reporter_id)
           VALUES ($1, $2, 'security', 'high', 'Cross venue location', 'Description', $3)`,
          [fixture.venueA, fixture.locationB, fixture.reporterA]
        )
      ).rejects.toMatchObject({ code: '23503' });

      await expect(
        client.query(
          `INSERT INTO incidents
             (venue_id, location_id, type, severity, title, description, reporter_id, assigned_team_id)
           VALUES ($1, $2, 'security', 'high', 'Cross venue team', 'Description', $3, $4)`,
          [fixture.venueA, fixture.locationA, fixture.reporterA, fixture.teamB]
        )
      ).rejects.toMatchObject({ code: '23503' });

      await client.query(
        `INSERT INTO incidents
           (venue_id, location_id, type, severity, title, description, reporter_id, idempotency_key)
         VALUES ($1, $2, 'security', 'high', 'Idempotent incident', 'Description', $3, $4)`,
        [fixture.venueA, fixture.locationA, fixture.reporterA, idempotencyKey]
      );

      await expect(
        client.query(
          `INSERT INTO incidents
             (venue_id, location_id, type, severity, title, description, reporter_id, idempotency_key)
           VALUES ($1, $2, 'security', 'high', 'Duplicate incident', 'Description', $3, $4)`,
          [fixture.venueA, fixture.locationA, fixture.reporterA, idempotencyKey]
        )
      ).rejects.toMatchObject({ code: '23505' });

      const differentReporter = await client.query(
        `INSERT INTO incidents
           (venue_id, location_id, type, severity, title, description, reporter_id, idempotency_key)
         VALUES ($1, $2, 'security', 'high', 'Different reporter', 'Description', $3, $4)`,
        [fixture.venueA, fixture.locationA, fixture.reporterB, idempotencyKey]
      );
      expect(differentReporter.rowCount).toBe(1);

      const nullKeys = await client.query(
        `INSERT INTO incidents
           (venue_id, location_id, type, severity, title, description, reporter_id)
         VALUES
           ($1, $2, 'security', 'high', 'Null key one', 'Description', $3),
           ($1, $2, 'security', 'high', 'Null key two', 'Description', $3)`,
        [fixture.venueA, fixture.locationA, fixture.reporterA]
      );
      expect(nullKeys.rowCount).toBe(2);
    });
  });

  it('creates incident indexes and uses the GIN search index', async () => {
    await withTestClient(databaseUrl, async (client) => {
      const fixture = await insertIncidentFixtures(client, 'Incident Indexes');

      await client.query(
        `INSERT INTO incidents
           (venue_id, location_id, type, severity, title, description, reporter_id)
         VALUES ($1, $2, 'medical', 'high', 'Searchable incident', 'Searchable description', $3)`,
        [fixture.venueA, fixture.locationA, fixture.reporterA]
      );

      const indexes = await client.query(
        `SELECT indexname, indexdef
         FROM pg_indexes
         WHERE schemaname = 'public'
           AND tablename IN ('incidents', 'incident_comments')`
      );
      const definitions = new Map(
        indexes.rows.map((row) => [row.indexname, row.indexdef])
      );

      expect(definitions.get('incidents_venue_status_created_at_idx')).toContain(
        '(venue_id, status, created_at, id)'
      );
      expect(definitions.get('incidents_assigned_team_status_idx')).toContain(
        '(assigned_team_id, status)'
      );
      expect(definitions.get('incidents_location_created_at_idx')).toContain(
        '(location_id, created_at)'
      );
      expect(definitions.get('incidents_reporter_id_idx')).toContain('(reporter_id)');
      expect(definitions.get('incidents_assigned_user_id_idx')).toContain(
        '(assigned_user_id)'
      );

      const idempotencyDefinition = definitions.get(
        'incidents_reporter_idempotency_key'
      );
      expect(idempotencyDefinition).toContain('CREATE UNIQUE INDEX');
      expect(idempotencyDefinition).toMatch(
        /WHERE .*idempotency_key IS NOT NULL/i
      );

      const searchDefinition = definitions.get('incidents_search_gin_idx');
      expect(searchDefinition).toContain('USING gin');
      expect(searchDefinition).toContain(
        "to_tsvector('simple'::regconfig, ((title || ' '::text) || description))"
      );

      expect(definitions.get('incident_comments_incident_created_at_idx')).toContain(
        '(incident_id, created_at, id)'
      );

      try {
        await client.query('SET enable_seqscan = off');
        const explain = await client.query(
          `EXPLAIN SELECT id
           FROM incidents
           WHERE to_tsvector('simple', title || ' ' || description)
             @@ plainto_tsquery('simple', 'searchable')`
        );
        const plan = explain.rows.map((row) => row['QUERY PLAN']).join('\n');
        expect(plan).toContain('incidents_search_gin_idx');
      } finally {
        await client.query('RESET enable_seqscan');
      }
    });
  });

  it('enforces comment constraints and bigint identity', async () => {
    await withTestClient(databaseUrl, async (client) => {
      const fixture = await insertIncidentFixtures(client, 'Incident Comments');
      const incident = await client.query(
        `INSERT INTO incidents
           (venue_id, location_id, type, severity, title, description, reporter_id)
         VALUES ($1, $2, 'security', 'high', 'Comment incident', 'Description', $3)
         RETURNING id`,
        [fixture.venueA, fixture.locationA, fixture.reporterA]
      );
      const incidentId = incident.rows[0].id;

      await expect(
        client.query(
          `INSERT INTO incident_comments (incident_id, author_id, body)
           VALUES ($1, $2, '   ')`,
          [incidentId, fixture.reporterA]
        )
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        client.query(
          `INSERT INTO incident_comments (incident_id, author_id, body)
           VALUES ($1, $2, $3)`,
          [incidentId, fixture.reporterA, 'C'.repeat(2001)]
        )
      ).rejects.toMatchObject({ code: '23514' });

      await expect(
        client.query(
          `INSERT INTO incident_comments (incident_id, author_id, body)
           VALUES ('00000000-0000-0000-0000-000000000000', $1, 'Body')`,
          [fixture.reporterA]
        )
      ).rejects.toMatchObject({ code: '23503' });

      const column = await client.query(`
        SELECT data_type, is_identity
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'incident_comments'
          AND column_name = 'id'
      `);
      expect(column.rows[0]).toEqual({
        data_type: 'bigint',
        is_identity: 'YES',
      });
    });
  });

  it('applies incident and comment grants to the app role', async () => {
    await withTestClient(databaseUrl, async (client) => {
      const privileges = await client.query(`
        SELECT
          has_table_privilege('venueops_app', 'incidents', 'SELECT') AS incidents_select,
          has_table_privilege('venueops_app', 'incidents', 'INSERT') AS incidents_insert,
          has_table_privilege('venueops_app', 'incidents', 'UPDATE') AS incidents_update,
          has_table_privilege('venueops_app', 'incidents', 'DELETE') AS incidents_delete,
          has_table_privilege('venueops_app', 'incident_comments', 'SELECT') AS comments_select,
          has_table_privilege('venueops_app', 'incident_comments', 'INSERT') AS comments_insert,
          has_table_privilege('venueops_app', 'incident_comments', 'UPDATE') AS comments_update,
          has_table_privilege('venueops_app', 'incident_comments', 'DELETE') AS comments_delete
      `);

      expect(privileges.rows[0]).toEqual({
        incidents_select: true,
        incidents_insert: true,
        incidents_update: true,
        incidents_delete: false,
        comments_select: true,
        comments_insert: true,
        comments_update: false,
        comments_delete: false,
      });
    });

    const updated = await withAppClient((client) =>
      client.query('UPDATE incidents SET title = title WHERE false')
    );
    expect(updated.rowCount).toBe(0);

    await expect(
      withAppClient((client) => client.query('DELETE FROM incidents WHERE false'))
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withAppClient((client) =>
        client.query('UPDATE incident_comments SET body = body WHERE false')
      )
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      withAppClient((client) =>
        client.query('DELETE FROM incident_comments WHERE false')
      )
    ).rejects.toMatchObject({ code: '42501' });
  });
});

async function insertIncidentFixtures(client, prefix) {
  const venues = await client.query(
    `INSERT INTO venues (name, timezone)
     VALUES ($1, 'UTC'), ($2, 'UTC')
     RETURNING id, name`,
    [`${prefix} Venue A`, `${prefix} Venue B`]
  );
  const venueA = venues.rows.find((row) => row.name === `${prefix} Venue A`).id;
  const venueB = venues.rows.find((row) => row.name === `${prefix} Venue B`).id;

  const locations = await client.query(
    `INSERT INTO locations (venue_id, name, kind)
     VALUES ($1, 'Gate A', 'gate'), ($2, 'Gate B', 'gate')
     RETURNING id, name`,
    [venueA, venueB]
  );
  const locationA = locations.rows.find((row) => row.name === 'Gate A').id;
  const locationB = locations.rows.find((row) => row.name === 'Gate B').id;

  const teams = await client.query(
    `INSERT INTO teams (venue_id, name, type)
     VALUES
       ($1, 'Response Team A', 'security'),
       ($2, 'Response Team B', 'security')
     RETURNING id, name`,
    [venueA, venueB]
  );
  const teamA = teams.rows.find((row) => row.name === 'Response Team A').id;
  const teamB = teams.rows.find((row) => row.name === 'Response Team B').id;

  const slug = prefix.toLowerCase().replaceAll(' ', '-');
  const users = await client.query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES
       ($1, $2, 'hash', 'reporter'),
       ($3, $4, 'hash', 'reporter')
     RETURNING id, email`,
    [
      `${prefix} Reporter A`,
      `${slug}-reporter-a@prd03.test`,
      `${prefix} Reporter B`,
      `${slug}-reporter-b@prd03.test`,
    ]
  );
  const reporterA = users.rows.find(
    (row) => row.email === `${slug}-reporter-a@prd03.test`
  ).id;
  const reporterB = users.rows.find(
    (row) => row.email === `${slug}-reporter-b@prd03.test`
  ).id;

  return {
    venueA,
    venueB,
    locationA,
    locationB,
    teamA,
    teamB,
    reporterA,
    reporterB,
  };
}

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
