export const up = (pgm) => {
  pgm.sql(`
    REVOKE ALL ON incidents, incident_comments FROM PUBLIC;

    GRANT SELECT, INSERT, UPDATE ON incidents TO venueops_app;
    GRANT SELECT, INSERT ON incident_comments TO venueops_app;
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    REVOKE ALL ON incident_comments FROM venueops_app;
    REVOKE ALL ON incidents FROM venueops_app;
  `);
};
