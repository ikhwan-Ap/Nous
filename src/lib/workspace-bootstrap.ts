import {
  commitWorkspaceIdentity,
  failWorkspaceBootstrap,
  loadWorkspaceIdentity,
  setWorkspaceBootstrapLoading,
} from './api';

let pending: Promise<void> | null = null;

export function bootstrapWorkspace(): Promise<void> {
  if (pending) return pending;
  setWorkspaceBootstrapLoading();
  pending = loadWorkspaceIdentity()
    .then(commitWorkspaceIdentity)
    .catch((error: unknown) => {
      failWorkspaceBootstrap();
      throw error;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}
