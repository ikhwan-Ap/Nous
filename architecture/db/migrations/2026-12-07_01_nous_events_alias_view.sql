-- Migration 48: forward-only non-breaking view alias over canonical nous_events (WP-09).
CREATE OR REPLACE VIEW lifecycle_events AS SELECT * FROM nous_events;
