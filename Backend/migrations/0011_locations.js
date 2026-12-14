export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE locations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      venue_id uuid NOT NULL REFERENCES venues(id) ON DELETE RESTRICT,
      parent_id uuid,
      name text NOT NULL,
      kind text NOT NULL,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT locations_name_not_blank CHECK (btrim(name) <> ''),
      CONSTRAINT locations_name_length_check
        CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
      CONSTRAINT locations_kind_check CHECK (
        kind IN (
          'area', 'gate', 'stand', 'concourse',
          'food_court', 'room', 'parking', 'other'
        )
      ),
      CONSTRAINT locations_venue_id_id_key UNIQUE (venue_id, id),
      CONSTRAINT locations_parent_same_venue_fk
        FOREIGN KEY (venue_id, parent_id)
        REFERENCES locations (venue_id, id)
        ON DELETE RESTRICT
    );

    CREATE UNIQUE INDEX locations_sibling_name_key
    ON locations (
      venue_id,
      COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid),
      lower(btrim(name))
    );

    CREATE INDEX locations_venue_parent_idx
    ON locations (venue_id, parent_id);

    CREATE TRIGGER locations_set_updated_at
    BEFORE UPDATE ON locations
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    DROP TRIGGER IF EXISTS locations_set_updated_at ON locations;
    DROP TABLE IF EXISTS locations;
  `);
};
