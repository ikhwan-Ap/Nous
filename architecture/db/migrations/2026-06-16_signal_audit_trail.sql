-- Signal Audit Trail Migration
-- Tracks signal detection decisions for governance and analytics
-- Status: DRAFT
-- Date: 2026-06-16

CREATE TABLE IF NOT EXISTS signal_audit_trail (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type TEXT NOT NULL,
  signal_tier TEXT,
  question TEXT NOT NULL,
  project_slug TEXT NOT NULL,
  session_token TEXT NOT NULL,
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_signal_audit_trail_project_slug ON signal_audit_trail(project_slug);
CREATE INDEX IF NOT EXISTS idx_signal_audit_trail_event_type ON signal_audit_trail(event_type);
CREATE INDEX IF NOT EXISTS idx_signal_audit_trail_signal_tier ON signal_audit_trail(signal_tier);
CREATE INDEX IF NOT EXISTS idx_signal_audit_trail_created_at ON signal_audit_trail(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_signal_audit_trail_session_token ON signal_audit_trail(session_token);

COMMENT ON TABLE signal_audit_trail IS 'Tracks signal detection decisions, cache events, compression, role assignments, and PM gate triggers';
COMMENT ON COLUMN signal_audit_trail.event_type IS 'signal_detected | compression_applied | cache_hit | cache_miss | role_assigned | pm_gate_triggered | pm_override_event | execution_blocked';
COMMENT ON COLUMN signal_audit_trail.signal_tier IS 'SIGNAL_LIGHT | SIGNAL_MEDIUM | SIGNAL_HEAVY | SIGNAL_CRITICAL | SIGNAL_CACHED';
