export const up = (pgm) => {
  pgm.sql(`
    REVOKE ALL ON locations, teams, team_members FROM PUBLIC;

    GRANT SELECT, INSERT, UPDATE ON locations TO venueops_app;
    GRANT SELECT, INSERT, UPDATE ON teams TO venueops_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON team_members TO venueops_app;
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    REVOKE ALL ON team_members FROM venueops_app;
    REVOKE ALL ON teams FROM venueops_app;
    REVOKE ALL ON locations FROM venueops_app;
  `);
};
