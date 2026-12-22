export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE incident_comments (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      incident_id uuid NOT NULL REFERENCES incidents(id) ON DELETE RESTRICT,
      author_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      body text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT incident_comments_body_not_blank CHECK (btrim(body) <> ''),
      CONSTRAINT incident_comments_body_length_check
        CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000)
    );
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS incident_comments;
  `);
};
