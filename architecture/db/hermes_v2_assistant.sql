CREATE TABLE IF NOT EXISTS assistant_knowledge (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  topic TEXT NOT NULL,
  domain TEXT,
  question TEXT NOT NULL,
  question_fingerprint TEXT NOT NULL,
  answer TEXT NOT NULL,
  evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
  sources JSONB NOT NULL DEFAULT '[]'::jsonb,
  confidence NUMERIC(5,2) NOT NULL DEFAULT 0.0,
  trust_label TEXT NOT NULL DEFAULT 'assistant_draft',
  llm_model TEXT,
  llm_iterations INT NOT NULL DEFAULT 0,
  reused_count INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'rejected')),
  created_at TIMESTAMP DEFAULT now(),
  updated_at TIMESTAMP DEFAULT now(),
  UNIQUE(project_id, question_fingerprint)
);

CREATE INDEX IF NOT EXISTS idx_assistant_knowledge_topic ON assistant_knowledge(project_id, topic);
CREATE INDEX IF NOT EXISTS idx_assistant_knowledge_domain ON assistant_knowledge(project_id, domain);
CREATE INDEX IF NOT EXISTS idx_assistant_knowledge_status ON assistant_knowledge(project_id, status);

CREATE TABLE IF NOT EXISTS assistant_feedback (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  knowledge_id UUID REFERENCES assistant_knowledge(id) ON DELETE SET NULL,
  question TEXT NOT NULL,
  prior_answer TEXT,
  feedback_type TEXT NOT NULL CHECK (feedback_type IN ('challenge', 'correction', 'confirmation', 'reuse', 'reject')),
  signal TEXT,
  detail TEXT,
  created_at TIMESTAMP DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_assistant_feedback_knowledge ON assistant_feedback(knowledge_id);
CREATE INDEX IF NOT EXISTS idx_assistant_feedback_type ON assistant_feedback(project_id, feedback_type);

-- Topic-lock columns (non-destructive). Default 'unknown' so existing rows fall back gracefully.
ALTER TABLE assistant_knowledge ADD COLUMN IF NOT EXISTS conversation_topic TEXT DEFAULT 'unknown';
ALTER TABLE assistant_feedback  ADD COLUMN IF NOT EXISTS conversation_topic TEXT DEFAULT 'unknown';
CREATE INDEX IF NOT EXISTS idx_assistant_knowledge_conversation_topic ON assistant_knowledge(project_id, conversation_topic);
CREATE INDEX IF NOT EXISTS idx_assistant_feedback_conversation_topic ON assistant_feedback(project_id, conversation_topic);
