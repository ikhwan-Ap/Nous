/**
 * Barrel: re-exports from split modules.
 * All existing callers continue to import from './lib/executor-persistence'.
 */

// Types (from internal)
export type {
  ExecutorJobStatus,
  ArtifactLifecycleState,
  ArtifactEventType,
  PersistResult,
  PersistedExecutorJobSummary,
  PersistedExecutorJobDetail,
  ArtifactListItem,
  ArtifactDetail,
} from './executor-persistence-internal.js';

// Pool lifecycle
export { closePool as closeExecutorPersistencePool, closePool } from './executor-persistence-internal.js';

// Executor job persistence
export {
  persistExecutorJobQueued,
  persistExecutorJobRunning,
  persistExecutorJobFinished,
  persistExecutorJobFailed,
  listPersistedExecutorJobs,
  getPersistedExecutorJob,
  persistExecutorPoolRun,
} from './executor-job-persistence.js';

// Artifact lifecycle
export {
  promoteArtifact,
  expireArtifact,
  registerPatchBackups,
  registerAdvisorArtifacts,
  promoteToKnowledge,
  canPromoteToKnowledge,
} from './artifact-lifecycle.js';

// Artifact query
export { listArtifacts, getArtifactDetail, resolveProjectIdForArtifact } from './artifact-query.js';

// Artifact retention
export {
  batchExpireArtifacts,
  purgeArchivedArtifacts,
  backfillRetention,
  expireStaleArtifacts,
  expireOrphanedPatchBackups,
} from './artifact-retention.js';
