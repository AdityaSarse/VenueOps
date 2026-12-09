export const up = (pgm) => {
  pgm.sql(`
    CREATE FUNCTION set_updated_at()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      NEW.updated_at = now();
      RETURN NEW;
    END;
    $$;
  `);
};

export const down = (pgm) => {
  pgm.sql('DROP FUNCTION IF EXISTS set_updated_at();');
};
