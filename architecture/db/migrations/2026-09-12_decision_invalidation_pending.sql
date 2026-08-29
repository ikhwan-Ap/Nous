-- E5 resumable `invalidation_pending` frontier (NOUS_EVIDENCE_SPEC §6).
--
-- Forward-only. Alters no already-applied file. It extends the lane created by
-- 2026-08-14_decision_invalidation.sql, and follows the two files that already
-- extended its cursor row (2026-08-26 dead letters + watermark, 2026-08-31 halt
-- escalation), none of which this migration touches.
--
-- WHAT §6 REQUIRES, AND WHY EXISTING STATE COULD NOT CARRY IT.
--
-- "Transitive traversal is allowlisted and bounded by active project, edge
-- type, maximum depth, maximum nodes per batch, visited identity set, cycle
-- detection, stable cursor, and lease/generation. Reaching a bound records
-- `invalidation_pending` and resumes in a later invocation; affected dependents
-- cannot remain current merely because traversal is incomplete."
--
-- The load-bearing words are VISITED IDENTITY SET. A resumable traversal needs
-- to distinguish the frontier not yet expanded from everything already
-- expanded, or a later pass either rescans from the root (re-walking work every
-- pass, which never terminates for a radius wider than the bound) or silently
-- drops the unreached remainder (leaving those dependents readable as current,
-- the exact failure §6 exists to prevent). Every existing table was audited
-- against that requirement and each one fails it:
--
--   decision_invalidation_cursor
--     Holds ONE bigint position in the EVENT stream plus the settled xid8
--     watermark and the halt-escalation triple. A ledger position is a scalar;
--     a traversal frontier is a set of decision ids with per-node progress. The
--     halt columns are the closest analogue and are deliberately not reused:
--     `halted_event_id` means "this lane is WAITING for a predecessor that is
--     not visible yet" and is cleared the moment the lane advances, whereas an
--     open radius means "this event WAS applied and its blast radius is still
--     being walked". Overloading one column with two opposite meanings would
--     make the existing attempt/age escalation fire against a healthy resumable
--     traversal and dead-letter a perfectly good event.
--
--   decision_dependency_edges
--     Carries the edges themselves, keyed (project, kind, dependent, decision)
--     with an `active` / `stale_requires_revalidation` state. It records WHICH
--     dependents are non-current, never WHICH DECISIONS have been expanded. A
--     stale edge does not imply its dependent decision's own children were
--     walked, so the visited set cannot be inferred from it. Adding a third
--     edge state would also change the vocabulary two other lanes read
--     (freshness reconciliation and resolution both branch on exactly these two
--     values), turning a worker-internal traversal detail into a semantic state
--     every consumer must learn.
--
--   decision_invalidation_dead_letters
--     Terminal quarantine for poison events, keyed (project, event). An open
--     radius is the opposite of terminal: it is healthy work in progress that
--     must resume, not a refusal that must stop. Writing one here would make a
--     bounded traversal indistinguishable from a poison event in every audit.
--
--   knowledge_freshness_state
--     Belongs to K3 and is a disposable PROJECTION of dependency state, not
--     authority over traversal. It is also scoped per knowledge record, while a
--     blast radius spans every dependent kind.
--
-- So this is two new tables plus one coherence guard on the existing edge
-- table. Earlier builds and out-of-band writers could leave an id outside the
-- 1..160-character ingest contract because that column had no length CHECK.
-- Such a row must not remain CURRENT and later become an unrecordable keyset:
-- migration preserves it as stale history, then prevents only an out-of-bound
-- ACTIVE row. PostgreSQL length(TEXT) and the JavaScript guard both count Unicode
-- code points; neither uses UTF-16 units.
--
-- WHY NORMALIZED ROWS RATHER THAN ID ARRAYS.
--
-- The obvious shape is one row per project holding `pending_decision_ids` and
-- `visited_decision_ids` as bounded TEXT[] columns. It is wrong, and wrong in a
-- way that is worse than the problem it solves.
--
-- The frontier is a per-PASS quantity but the visited set is CUMULATIVE over
-- the whole radius. Capping both at one array ceiling therefore caps the total
-- reachable radius at that ceiling, and a project whose dependency graph is
-- legitimately deeper than the cap can never finish: the pass that first
-- exceeds it refuses, its transaction rolls back, the cursor stays pinned below
-- the event, and every later event in that project is blocked FOREVER — with no
-- dead letter and no escalation, because a legitimate wide graph is not a
-- poison event. A bounded worker that cannot finish a finite graph is worse
-- than an unbounded one.
--
-- §6 bounds "maximum nodes per BATCH", not the radius. One row per frontier
-- node keeps every pass's read and write set bounded while letting the radius
-- itself be any finite size: the bound now applies to how much is done at once,
-- which is what it was always supposed to mean. It also makes the state
-- inspectable — an operator can see which decisions remain, rather than reading
-- a packed array — and removes the array-element CHECK gymnastics entirely,
-- since each id is an ordinary column value with an ordinary CHECK.
--
-- ONE OPEN RADIUS PER PROJECT. The lane consumes a project's events serially
-- under pg_advisory_xact_lock and refuses to advance its cursor past an event
-- whose radius is still open, so two open radii cannot coexist for one project.
-- The root table's primary key states that invariant rather than trusting the
-- worker to hold it, and the node table cascades from it so closing a radius
-- cannot leave orphan frontier rows behind.
--
-- NO RAW SINK. Between both tables: a project slug, a ledger id, decision ids,
-- a traversal state enum, a two-column edge keyset, and timestamps. There is no
-- column for a payload, prompt, transcript, rationale, stdout/stderr, body,
-- path, or secret, and none can be added without editing this file.

-- Close the remaining storage/traversal mismatch before any frontier can name
-- one of these rows. Historical identifiers are retained byte-for-byte and made
-- non-current; the state-aware CHECK prevents any writer from resurrecting one
-- as active. It deliberately does not delete or rewrite external identities.
UPDATE decision_dependency_edges
   SET state = 'stale_requires_revalidation', updated_at = NOW()
 WHERE state = 'active' AND length(dependent_id) NOT BETWEEN 1 AND 160;

DO $decision_dependency_edge_contract$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'chk_decision_dependency_edges_active_dependent_id'
       AND conrelid = 'decision_dependency_edges'::regclass
  ) THEN
    ALTER TABLE decision_dependency_edges
      ADD CONSTRAINT chk_decision_dependency_edges_active_dependent_id
      CHECK (state <> 'active' OR length(dependent_id) BETWEEN 1 AND 160);
  END IF;
END;
$decision_dependency_edge_contract$;

-- The root of ONE open blast radius: which event, and which decision it is
-- rooted at. Its existence is what tells the worker a radius is still open.
CREATE TABLE IF NOT EXISTS decision_invalidation_pending (
  -- TEXT slug, matching decision_invalidation_cursor.project_id and
  -- decision_dependency_edges.project_id. NOT the uuid lifecycle identity: this
  -- table joins the E5 identifier space, and mixing the two is how a
  -- project-scoped predicate silently matches nothing.
  project_id TEXT PRIMARY KEY,
  -- The event whose radius is open. BIGINT to match nous_events.id. No foreign
  -- key, for the same reason the dead-letter table has none: the frontier must
  -- stay resumable even if the source event is later aged out.
  event_id BIGINT NOT NULL,
  -- The superseded decision the radius is rooted at.
  decision_id TEXT NOT NULL CHECK (decision_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per decision in the radius. `state` is the §6 visited identity set:
-- 'pending' rows are the frontier, 'visited' rows are already expanded and are
-- never expanded again. Keeping visited rows (rather than deleting them) is
-- what makes a resumed pass distinguishable from a rescan, and is what breaks
-- cycles across pass boundaries — a decision reachable by two paths is admitted
-- once and skipped thereafter.
CREATE TABLE IF NOT EXISTS decision_invalidation_pending_nodes (
  project_id TEXT NOT NULL,
  -- Denormalized from the root row so the (project, event, decision) key §6
  -- names is complete in this table, and so a stale frontier belonging to a
  -- DIFFERENT event can never be mistaken for this radius.
  event_id BIGINT NOT NULL,
  -- Strict, and deliberately NOT the permissive dependent rule that
  -- cursor_dependent_id carries below. The asymmetry is the point: this column
  -- names a decision to EXPAND, and expansion queries decision_dependency_edges
  -- by `decision_id`, a column every writer fills with an id Nous minted. A
  -- permissive id can therefore never match an edge — its adjacency is empty by
  -- construction — so admitting one here would buy nothing and cost the pass.
  --
  -- That is exactly the wedge this CHECK once caused. Ingest bounds a DEPENDENT
  -- id by length alone, so `{kind:'decision', id:'docs/a b.md'}` is storable
  -- today; the traversal discovered it, inserted it here as an authority, took
  -- 23514, and rolled the pass back. The radius could never close and the cursor
  -- pinned forever with no dead letter and no halt escalation — fail-stuck, not
  -- fail-closed. The fix belongs at the discovery site (planFrontierStep skips
  -- expanding a provable leaf while still marking the edge stale), so this
  -- constraint stays strict as the durable proof of that invariant.
  decision_id TEXT NOT NULL CHECK (decision_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'visited')),
  -- Keyset position INSIDE this node's adjacency, for a decision whose edge set
  -- is larger than one pass budget. NULL means "not started". Both columns move
  -- together: they are the (dependent_kind, dependent_id) prefix of
  -- decision_dependency_edges' primary key, in that exact order, so the resume
  -- predicate is an index-ordered keyset rather than an OFFSET. An OFFSET would
  -- silently skip or repeat edges when a concurrent producer inserts a
  -- lower-sorting dependent between two passes.
  cursor_dependent_kind TEXT
    CHECK (cursor_dependent_kind IS NULL
       OR cursor_dependent_kind IN ('plan', 'checkpoint', 'capsule', 'decision', 'evidence', 'knowledge')),
  -- Bounded by the DEPENDENT id rule, not the decision-id charset. A dependent
  -- id names something that already exists elsewhere (a file, a plan, a
  -- knowledge record), so ingest bounds only its length and
  -- decision_dependency_edges.dependent_id carries no charset CHECK: ids like
  -- 'docs/reports/q3.md' are legitimately durable today. Pinning the stricter
  -- charset here would make a keyset position unstorable for exactly those
  -- rows, so a radius crossing the pass budget could never record where it
  -- stopped — fail-stuck, not fail-closed.
  --
  -- That argument covers CONTROL characters too, so none are excluded. Base
  -- ingest bounded dependent ids by length alone and the edge table has no
  -- charset CHECK, so rows carrying TAB or newline are already durable, written
  -- by an earlier build or an out-of-band writer. Refusing such a value here
  -- would not delete those rows, it would only make the keyset position of the
  -- row that reads them unstorable — the same wedge in a different column. The
  -- constraint therefore matches the ACTIVE edge rule: 1..160 Unicode code
  -- points over anything TEXT can hold. Migration above preserves older
  -- out-of-bound rows as stale history and prevents their reactivation.
  --
  -- NUL needs no clause. PostgreSQL rejects it inside TEXT at the UTF8 decode
  -- layer (SQLSTATE 22021) before any CHECK is evaluated, so it is already
  -- unrepresentable in both this column and decision_dependency_edges. That is
  -- what makes it safe for the worker to use NUL as its internal composite-key
  -- separator: no storable id can contain the separator and collide.
  --
  -- Keyset safety over this wider space was verified against a live cluster,
  -- not assumed: the collation is deterministic, control characters compare
  -- unequal, and a full page-through using the worker's own
  -- (dependent_kind, dependent_id) > (...) predicate visited every row exactly
  -- once. Permissiveness is not a raw sink either — every read and write of
  -- this column goes through a parameterized placeholder.
  cursor_dependent_id TEXT
    CHECK (cursor_dependent_id IS NULL
       OR length(cursor_dependent_id) BETWEEN 1 AND 160),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- One row per decision per radius. The worker's ON CONFLICT target.
  PRIMARY KEY (project_id, event_id, decision_id),
  -- A half-set keyset is not a position. Either both columns name an edge or
  -- neither does, so a partially-written cursor cannot resume from a forged
  -- boundary.
  CONSTRAINT chk_decision_invalidation_pending_nodes_cursor
    CHECK ((cursor_dependent_kind IS NULL) = (cursor_dependent_id IS NULL)),
  -- Closing a radius deletes the root row; the frontier must go with it rather
  -- than linger as an orphan a later event's traversal could pick up.
  CONSTRAINT fk_decision_invalidation_pending_nodes_root
    FOREIGN KEY (project_id) REFERENCES decision_invalidation_pending (project_id)
    ON DELETE CASCADE
);

-- The frontier read: the worker claims the next 'pending' node for one project
-- and event on every pass, so this is the lane's hot path.
CREATE INDEX IF NOT EXISTS idx_decision_invalidation_pending_nodes_frontier
  ON decision_invalidation_pending_nodes (project_id, event_id, state, decision_id);
