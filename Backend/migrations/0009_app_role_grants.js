export const up = (pgm) => {
  pgm.sql(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'venueops_app') THEN
        CREATE ROLE venueops_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
      END IF;
    END;
    $$;

    REVOKE ALL ON audit_log FROM PUBLIC;

    GRANT USAGE ON SCHEMA public TO venueops_app;

    GRANT SELECT, INSERT, UPDATE ON users TO venueops_app;
    GRANT SELECT, INSERT, UPDATE ON venues TO venueops_app;
    GRANT SELECT, INSERT, DELETE ON user_venues TO venueops_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON refresh_tokens TO venueops_app;
    GRANT SELECT, INSERT ON audit_log TO venueops_app;
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    REVOKE ALL ON audit_log FROM venueops_app;
    REVOKE ALL ON refresh_tokens FROM venueops_app;
    REVOKE ALL ON user_venues FROM venueops_app;
    REVOKE ALL ON venues FROM venueops_app;
    REVOKE ALL ON users FROM venueops_app;
    REVOKE USAGE ON SCHEMA public FROM venueops_app;
  `);
};
