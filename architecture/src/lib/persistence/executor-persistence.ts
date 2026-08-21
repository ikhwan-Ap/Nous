/**
 * Barrel: re-exports from split modules.
 * All existing callers continue to import from './lib/executor-persistence'.
 */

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

export { closePool as closeExecutorPersistencePool, closePool } from './executor-persistence-internal.js';

export {
  promoteArtifact,
  expireArtifact,
  registerPatchBackups,
} from './artifact-lifecycle.js';

export { listArtifacts, getArtifactDetail, resolveProjectIdForArtifact } from './artifact-query.js';
