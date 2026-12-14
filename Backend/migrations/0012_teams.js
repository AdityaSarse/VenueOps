export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE teams (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      venue_id uuid NOT NULL REFERENCES venues(id) ON DELETE RESTRICT,
      name text NOT NULL,
      type text NOT NULL,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT teams_name_not_blank CHECK (btrim(name) <> ''),
      CONSTRAINT teams_name_length_check
        CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
      CONSTRAINT teams_type_check CHECK (
        type IN ('security', 'medical', 'maintenance', 'operations')
      ),
      CONSTRAINT teams_venue_id_id_key UNIQUE (venue_id, id)
    );

    CREATE UNIQUE INDEX teams_venue_name_key
    ON teams (venue_id, lower(btrim(name)));

    CREATE INDEX teams_venue_type_active_idx
    ON teams (venue_id, type, is_active);

    CREATE TRIGGER teams_set_updated_at
    BEFORE UPDATE ON teams
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    DROP TRIGGER IF EXISTS teams_set_updated_at ON teams;
    DROP TABLE IF EXISTS teams;
  `);
};
