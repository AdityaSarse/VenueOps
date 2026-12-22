export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE incidents (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      venue_id uuid NOT NULL REFERENCES venues(id) ON DELETE RESTRICT,
      location_id uuid NOT NULL,
      type text NOT NULL,
      severity text NOT NULL,
      status text NOT NULL DEFAULT 'reported',
      title text NOT NULL,
      description text NOT NULL,
      reporter_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      assigned_team_id uuid,
      assigned_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      idempotency_key text,
      resolution_note text,
      status_reason text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      resolved_at timestamptz,
      closed_at timestamptz,
      cancelled_at timestamptz,
      CONSTRAINT incidents_type_check CHECK (
        type IN (
          'fire_safety', 'equipment', 'security',
          'medical', 'maintenance'
        )
      ),
      CONSTRAINT incidents_severity_check CHECK (
        severity IN ('low', 'medium', 'high', 'critical')
      ),
      CONSTRAINT incidents_status_check CHECK (
        status IN (
          'reported', 'assigned', 'in_progress',
          'resolved', 'closed', 'cancelled'
        )
      ),
      CONSTRAINT incidents_title_not_blank CHECK (btrim(title) <> ''),
      CONSTRAINT incidents_title_length_check
        CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
      CONSTRAINT incidents_description_not_blank CHECK (btrim(description) <> ''),
      CONSTRAINT incidents_description_length_check
        CHECK (char_length(btrim(description)) BETWEEN 1 AND 4000),
      CONSTRAINT incidents_idempotency_key_not_blank CHECK (
        idempotency_key IS NULL OR btrim(idempotency_key) <> ''
      ),
      CONSTRAINT incidents_idempotency_key_length_check CHECK (
        idempotency_key IS NULL
        OR char_length(idempotency_key) BETWEEN 8 AND 128
      ),
      CONSTRAINT incidents_resolution_note_required CHECK (
        status NOT IN ('resolved', 'closed')
        OR (resolution_note IS NOT NULL AND btrim(resolution_note) <> '')
      ),
      CONSTRAINT incidents_status_reason_required CHECK (
        status <> 'cancelled'
        OR (status_reason IS NOT NULL AND btrim(status_reason) <> '')
      ),
      CONSTRAINT incidents_assignee_requires_team CHECK (
        assigned_user_id IS NULL OR assigned_team_id IS NOT NULL
      ),
      CONSTRAINT incidents_location_same_venue_fk
        FOREIGN KEY (venue_id, location_id)
        REFERENCES locations (venue_id, id)
        ON DELETE RESTRICT,
      CONSTRAINT incidents_assigned_team_same_venue_fk
        FOREIGN KEY (venue_id, assigned_team_id)
        REFERENCES teams (venue_id, id)
        ON DELETE RESTRICT
    );

    CREATE TRIGGER incidents_set_updated_at
    BEFORE UPDATE ON incidents
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    DROP TRIGGER IF EXISTS incidents_set_updated_at ON incidents;
    DROP TABLE IF EXISTS incidents;
  `);
};
