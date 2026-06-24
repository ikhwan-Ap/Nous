-- Migration: Add compression_cache table for Hermes v2 Context Compression Layer
-- Date: 2026-06-16
-- Author: opencode (PM)
-- Status: DRAFT

CREATE TABLE IF NOT EXISTS compression_cache (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  input_hash TEXT NOT NULL UNIQUE,
  original_size INT NOT NULL,
  compressed_size INT NOT NULL,
  compressed_content TEXT NOT NULL,
  project_slug TEXT,
  session_token TEXT,
  source_type TEXT CHECK (source_type IN ('user_input', 'evidence', 'hybrid')),
  use_count INT DEFAULT 0,
  last_used_at TIMESTAMP,
  created_at TIMESTAMP DEFAULT now(),
  expires_at TIMESTAMP DEFAULT (now() + interval '24 hours')
);

CREATE INDEX IF NOT EXISTS idx_compression_hash ON compression_cache(input_hash);
CREATE INDEX IF NOT EXISTS idx_compression_project ON compression_cache(project_slug);
CREATE INDEX IF NOT EXISTS idx_compression_session ON compression_cache(session_token);
CREATE INDEX IF NOT EXISTS idx_compression_expiry ON compression_cache(expires_at);
CREATE INDEX IF NOT EXISTS idx_compression_source ON compression_cache(source_type);

-- Compression Stats (optional, for monitoring)
CREATE TABLE IF NOT EXISTS compression_stats (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  cache_id UUID REFERENCES compression_cache(id),
  hit_count INT DEFAULT 0,
  miss_count INT DEFAULT 0,
  token_saved INT DEFAULT 0,
  created_at TIMESTAMP DEFAULT now()
);

-- Add comment for documentation
COMMENT ON TABLE compression_cache IS 'Hermes v2 context compression cache: stores compressed essences of large inputs to avoid repeated token burn';
COMMENT ON TABLE compression_stats IS 'Hermes v2 compression metrics: tracks hit/miss rates and token savings';
