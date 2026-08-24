-- K1 eligible-event durable quarantine (dead letter).
--
-- Forward-only. Alters no already-applied file, adds no column to a table it
-- does not own, and changes no existing constraint surface.
--
-- THE DEFECT THIS CLOSES. The knowledge lane selects pending eligible events by
-- anti-join against knowledge_jobs: an event is pending exactly while no job
-- row exists for its identity. That is correct for work that CAN eventually be
-- enqueued, and it is what makes a late-committing event recoverable without a
-- cursor. But it is a permanent trap for an event that can NEVER be enqueued.
--
-- The SELECT prefilter can exclude structurally malformed payloads (wrong
-- jsonb type, wrong event version, non-canonical digest). It cannot exclude
-- RESIDUAL poison — an event whose payload is a well-formed object with the
-- right version and a valid digest, but which the reader still refuses:
--
--   * an ineligible sourceClass (not one of the five K1 classes);
--   * a size outside the bounded ceiling;
--   * an extra or missing payload key (a possible raw sink);
--   * a trusted project_id that disagrees with the lane's resolved scope.
--
-- Expressing that whole set in SQL would duplicate the reader's closed-key
-- validation in a second, drifting dialect — and any gap would be silent. So
-- residual poison is recorded HERE instead: refused once, remembered forever,
-- and excluded from every later selection by a second anti-join. Without this
-- table such an event is reselected on every pass, occupies the bounded batch
-- window, and starves valid work behind it — a live starvation bug, not a
-- theoretical one, because the window is LIMIT-bounded.
--
-- WHAT IS DELIBERATELY NOT QUARANTINED. A TRANSIENT enqueue failure never
-- lands here. Transient failure means nothing durable was written, so the
-- anti-join correctly re-offers the event next pass; recording it would
-- silently discard real work. Only a SETTLED refusal — one that re-running
-- cannot change — is durable.
--
-- ZERO RAW DATA. This table stores the event id, the trusted project, a bounded
-- reason from a closed set, and a timestamp. It has NO column for the payload,
-- a prompt, transcript, stdout, stderr, source body, digest, or filesystem
-- path. The offending payload stays where it already is (nous_events, itself
-- redacted and capped); copying it here would create a second raw sink for
-- exactly the data most likely to be malformed.

CREATE TABLE IF NOT EXISTS knowledge_eligible_quarantine (
  -- The nous_events.id that was refused. It is the identity, not a surrogate:
  -- one event is quarantined at most once, so a replay storm cannot inflate
  -- this table, and the anti-join needs no DISTINCT.
  event_id BIGINT PRIMARY KEY,

  -- Trusted scope. Recorded so quarantine is per-project observable and so a
  -- project's dead letters can be inspected or drained independently.
  -- Deliberately NOT a foreign key to projects(id): a cross-project forged
  -- event is one of the things being quarantined, and its claimed project must
  -- remain recordable rather than raising and stalling the lane.
  project_id UUID NOT NULL,

  -- Closed vocabulary, mirroring the reader's refusal branches. A CHECK rather
  -- than a lookup table: the set is small, closed, and changes only with the
  -- reader, so a constraint keeps them provably in step.
  --
  -- There is deliberately NO `cross_project` reason. The lane's selection binds
  -- `e.project_id = $1` and the reader echoes that same trusted column, so an
  -- event belonging to another project is never selected and could never be
  -- recorded under such a label. Admitting the value would create vocabulary
  -- nothing can write — a standing invitation to misread isolation as being
  -- enforced here rather than by the query and the composite FK on
  -- knowledge_jobs. A forged event naming a binding outside its own project is
  -- refused by the durable K1 gate and lands as `evidence_ineligible`.
  reason TEXT NOT NULL CHECK (reason IN (
    -- The reader refused the payload shape/version/class/size outright.
    'event_ineligible',
    -- The durable K1 gate refused: the evidence itself moved on (superseded,
    -- revoked, digest changed, or bound to another project). Settled, so
    -- retrying cannot change it.
    'evidence_ineligible'
  )),

  quarantined_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The lane's exclusion probe is `NOT EXISTS (... WHERE q.event_id = e.id)`,
-- which the primary key already serves. This index instead serves per-project
-- inspection and any future bounded drain, both of which filter by project and
-- want the newest first.
CREATE INDEX IF NOT EXISTS idx_knowledge_eligible_quarantine_project
  ON knowledge_eligible_quarantine (project_id, quarantined_at DESC);

COMMENT ON TABLE knowledge_eligible_quarantine IS
  'K1 eligible-event dead letter: settled refusals, excluded from reselection. Never stores payloads or raw data.';
