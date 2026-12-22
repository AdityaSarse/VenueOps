export const up = (pgm) => {
  pgm.sql(`
    CREATE EXTENSION IF NOT EXISTS pg_trgm;

    CREATE INDEX incidents_title_trgm_idx
    ON incidents USING gin (title gin_trgm_ops);

    CREATE INDEX incidents_description_trgm_idx
    ON incidents USING gin (description gin_trgm_ops);
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    DROP INDEX IF EXISTS incidents_title_trgm_idx;
    DROP INDEX IF EXISTS incidents_description_trgm_idx;

    DROP EXTENSION IF EXISTS pg_trgm RESTRICT;
  `);
};
