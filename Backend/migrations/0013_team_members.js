export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE team_members (
      team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      is_lead boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT team_members_pkey PRIMARY KEY (team_id, user_id)
    );

    CREATE UNIQUE INDEX team_members_one_lead_key
    ON team_members (team_id)
    WHERE is_lead;

    CREATE INDEX team_members_user_id_idx
    ON team_members (user_id);
  `);
};

export const down = (pgm) => {
  pgm.sql('DROP TABLE IF EXISTS team_members;');
};
