export const up = (pgm) => {
  pgm.sql(`
    CREATE FUNCTION audit_log_block_modify()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      RAISE EXCEPTION 'audit_log is append-only';
    END;
    $$;

    CREATE TRIGGER audit_log_no_update_or_delete
    BEFORE UPDATE OR DELETE ON audit_log
    FOR EACH ROW EXECUTE FUNCTION audit_log_block_modify();

    CREATE TRIGGER audit_log_no_truncate
    BEFORE TRUNCATE ON audit_log
    FOR EACH STATEMENT EXECUTE FUNCTION audit_log_block_modify();
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    DROP TRIGGER IF EXISTS audit_log_no_update_or_delete ON audit_log;
    DROP TRIGGER IF EXISTS audit_log_no_truncate ON audit_log;
    DROP FUNCTION IF EXISTS audit_log_block_modify();
  `);
};
