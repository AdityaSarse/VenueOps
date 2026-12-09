export const up = (pgm) => {
  pgm.sql('CREATE EXTENSION IF NOT EXISTS citext;');
};

export const down = (pgm) => {
  pgm.sql('DROP EXTENSION IF EXISTS citext;');
};
