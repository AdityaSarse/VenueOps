export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL,
      email citext NOT NULL,
      password_hash text NOT NULL,
      role text NOT NULL,
      is_active boolean NOT NULL DEFAULT true,
      must_change_password boolean NOT NULL DEFAULT true,
      token_version integer NOT NULL DEFAULT 0,
      last_login_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT users_name_not_blank CHECK (btrim(name) <> ''),
      CONSTRAINT users_email_key UNIQUE (email),
      CONSTRAINT users_role_check CHECK (role IN ('admin', 'manager', 'responder', 'reporter')),
      CONSTRAINT users_token_version_check CHECK (token_version >= 0)
    );

    CREATE TRIGGER users_set_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    DROP TRIGGER IF EXISTS users_set_updated_at ON users;
    DROP TABLE IF EXISTS users;
  `);
};
