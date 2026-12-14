export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE venues DROP CONSTRAINT venues_name_key;

    CREATE UNIQUE INDEX venues_name_lower_key
    ON venues (lower(btrim(name)));

    ALTER TABLE venues
      ADD CONSTRAINT venues_name_not_blank
        CHECK (btrim(name) <> ''),
      ADD CONSTRAINT venues_name_length_check
        CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
      ADD CONSTRAINT venues_address_length_check
        CHECK (address IS NULL OR char_length(address) <= 300),
      ADD CONSTRAINT venues_timezone_not_blank
        CHECK (btrim(timezone) <> '');
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    ALTER TABLE venues
      DROP CONSTRAINT IF EXISTS venues_timezone_not_blank,
      DROP CONSTRAINT IF EXISTS venues_address_length_check,
      DROP CONSTRAINT IF EXISTS venues_name_length_check,
      DROP CONSTRAINT IF EXISTS venues_name_not_blank;

    DROP INDEX IF EXISTS venues_name_lower_key;

    ALTER TABLE venues
      ADD CONSTRAINT venues_name_key UNIQUE (name);
  `);
};
