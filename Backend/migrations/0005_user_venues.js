export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE user_venues (
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      venue_id uuid NOT NULL REFERENCES venues(id) ON DELETE RESTRICT,
      CONSTRAINT user_venues_pkey PRIMARY KEY (user_id, venue_id)
    );

    CREATE INDEX user_venues_venue_id_idx ON user_venues (venue_id);
  `);
};

export const down = (pgm) => {
  pgm.sql('DROP TABLE IF EXISTS user_venues;');
};
