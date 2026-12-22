export const up = (pgm) => {
  pgm.sql(`
    CREATE INDEX incidents_venue_status_created_at_idx
    ON incidents (venue_id, status, created_at, id);

    CREATE INDEX incidents_assigned_team_status_idx
    ON incidents (assigned_team_id, status);

    CREATE INDEX incidents_location_created_at_idx
    ON incidents (location_id, created_at);

    CREATE INDEX incidents_reporter_id_idx
    ON incidents (reporter_id);

    CREATE INDEX incidents_assigned_user_id_idx
    ON incidents (assigned_user_id);

    CREATE UNIQUE INDEX incidents_reporter_idempotency_key
    ON incidents (reporter_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

    CREATE INDEX incidents_search_gin_idx
    ON incidents
    USING gin (to_tsvector('simple', title || ' ' || description));

    CREATE INDEX incident_comments_incident_created_at_idx
    ON incident_comments (incident_id, created_at, id);
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    DROP INDEX IF EXISTS incident_comments_incident_created_at_idx;
    DROP INDEX IF EXISTS incidents_search_gin_idx;
    DROP INDEX IF EXISTS incidents_reporter_idempotency_key;
    DROP INDEX IF EXISTS incidents_assigned_user_id_idx;
    DROP INDEX IF EXISTS incidents_reporter_id_idx;
    DROP INDEX IF EXISTS incidents_location_created_at_idx;
    DROP INDEX IF EXISTS incidents_assigned_team_status_idx;
    DROP INDEX IF EXISTS incidents_venue_status_created_at_idx;
  `);
};
