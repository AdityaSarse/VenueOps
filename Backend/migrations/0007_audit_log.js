export const up = (pgm) => {
  pgm.sql(`
    -- pg returns int8/bigint as strings; convert only at the API boundary.
    CREATE TABLE audit_log (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      actor_id uuid REFERENCES users(id) ON DELETE RESTRICT,
      action text NOT NULL,
      entity_type text,
      entity_id uuid,
      details jsonb NOT NULL DEFAULT '{}'::jsonb,
      ip inet,
      created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT audit_log_action_not_blank CHECK (btrim(action) <> '')
    );

    CREATE INDEX audit_log_actor_created_at_idx ON audit_log (actor_id, created_at);
    CREATE INDEX audit_log_entity_created_at_idx ON audit_log (entity_type, entity_id, created_at);
    CREATE INDEX audit_log_action_created_at_idx ON audit_log (action, created_at);
  `);
};

export const down = (pgm) => {
  pgm.sql('DROP TABLE IF EXISTS audit_log;');
};
