-- Metadata-only receipt for orientation projection.
-- Contains project identity, authority generation, and digests only.
-- Raw markdown/body/source is NEVER stored here.

CREATE TABLE IF NOT EXISTS orientation_projection_receipts (
  project_id TEXT PRIMARY KEY CHECK (project_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  project_slug TEXT NOT NULL CHECK (project_slug ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  authority_generation INTEGER NOT NULL DEFAULT 0 CHECK (authority_generation >= 0),
  input_digest VARCHAR(80) NOT NULL CHECK (input_digest ~ '^sha256:[0-9a-f]{64}$'),
  markdown_digest VARCHAR(80) NOT NULL CHECK (markdown_digest ~ '^sha256:[0-9a-f]{64}$'),
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
