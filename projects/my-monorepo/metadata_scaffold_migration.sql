CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  type TEXT,
  lifecycle_stage TEXT,
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_slug_unique ON projects(slug);

CREATE TABLE IF NOT EXISTS document_metadata (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID REFERENCES projects(id),
  path TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT DEFAULT 'unknown',
  freshness TEXT DEFAULT 'unknown',
  trust_level TEXT DEFAULT 'unverified',
  authority_tier INT DEFAULT 9,
  retrieval_policy TEXT DEFAULT 'block_default',
  sensitivity TEXT DEFAULT 'internal',
  status TEXT DEFAULT 'active',
  source_layer TEXT DEFAULT 'metadata_scaffold',
  content_hash TEXT,
  summary_pointer TEXT,
  raw_content_ingested BOOLEAN DEFAULT false,
  metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now(),
  UNIQUE(project_id, path)
);

CREATE INDEX IF NOT EXISTS idx_document_metadata_project_policy ON document_metadata(project_id, retrieval_policy);
CREATE INDEX IF NOT EXISTS idx_document_metadata_authority ON document_metadata(authority_tier, trust_level, freshness);
CREATE INDEX IF NOT EXISTS idx_document_metadata_status ON document_metadata(status, category);

CREATE TABLE IF NOT EXISTS authority_edges (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID REFERENCES projects(id),
  source_path TEXT NOT NULL,
  target_path TEXT,
  authority_tier INT NOT NULL,
  relation TEXT NOT NULL,
  reason TEXT,
  evidence JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMP DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_authority_edges_project_source ON authority_edges(project_id, source_path);
CREATE INDEX IF NOT EXISTS idx_authority_edges_tier ON authority_edges(authority_tier, relation);

CREATE TABLE IF NOT EXISTS conflict_refs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID REFERENCES projects(id),
  conflict_id TEXT NOT NULL,
  source_path TEXT NOT NULL,
  conflict_type TEXT,
  status TEXT NOT NULL,
  authority TEXT,
  mitigation TEXT,
  evidence JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMP DEFAULT now(),
  UNIQUE(project_id, conflict_id, source_path)
);

CREATE INDEX IF NOT EXISTS idx_conflict_refs_project_status ON conflict_refs(project_id, status);
CREATE INDEX IF NOT EXISTS idx_conflict_refs_conflict_id ON conflict_refs(conflict_id);

CREATE TABLE IF NOT EXISTS retrieval_allowlist (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID REFERENCES projects(id),
  path TEXT NOT NULL,
  policy TEXT NOT NULL,
  reason TEXT,
  topic TEXT,
  constraints JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now(),
  UNIQUE(project_id, path, policy)
);

CREATE INDEX IF NOT EXISTS idx_retrieval_allowlist_project_policy ON retrieval_allowlist(project_id, policy);
CREATE INDEX IF NOT EXISTS idx_retrieval_allowlist_topic ON retrieval_allowlist(topic);
