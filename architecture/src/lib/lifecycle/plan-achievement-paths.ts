import { isAbsolute, relative, resolve } from 'path';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
} from 'fs';

// ── Plan lifecycle ──────────────────────────────────────────────

function planMovementPaths(
  nousRoot: string,
  projectSlug: string,
  planPath: string,
): { source: string; destination: string } | null {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(projectSlug)) return null;
  const plansRoot = resolve(
    nousRoot,
    'projects',
    projectSlug,
    'nous-workspace',
    'plans',
  );
  const source = isAbsolute(planPath)
    ? resolve(planPath)
    : resolve(nousRoot, planPath);
  const rel = relative(plansRoot, source);
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.includes('/') || rel.includes('\\')) {
    return null;
  }
  return {
    source,
    destination: resolve(
      nousRoot,
      'projects',
      projectSlug,
      'nous-workspace',
      'achieved',
      rel,
    ),
  };
}

export function movePlanToAchieved(
  nousRoot: string,
  projectSlug: string,
  planPath: string,
):
  | { ok: true; status: 'moved' | 'already_moved'; destination: string }
  | { ok: false; error: string } {
  const paths = planMovementPaths(nousRoot, projectSlug, planPath);
  if (!paths) return { ok: false, error: 'plan_path_outside_active_workspace' };
  if (!existsSync(paths.source)) {
    return existsSync(paths.destination)
      ? { ok: true, status: 'already_moved', destination: paths.destination }
      : { ok: false, error: 'active_plan_missing' };
  }
  if (existsSync(paths.destination)) {
    try {
      if (readFileSync(paths.source).equals(readFileSync(paths.destination))) {
        unlinkSync(paths.source);
        return { ok: true, status: 'already_moved', destination: paths.destination };
      }
    } catch {
      return { ok: false, error: 'achievement_destination_unreadable' };
    }
    return { ok: false, error: 'achievement_destination_conflict' };
  }
  mkdirSync(resolve(paths.destination, '..'), { recursive: true });
  try {
    renameSync(paths.source, paths.destination);
    return { ok: true, status: 'moved', destination: paths.destination };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function rollbackAchievedPlan(
  nousRoot: string,
  projectSlug: string,
  planPath: string,
): { ok: true } | { ok: false; error: string } {
  const paths = planMovementPaths(nousRoot, projectSlug, planPath);
  if (!paths) return { ok: false, error: 'plan_path_outside_active_workspace' };
  if (existsSync(paths.source)) return { ok: true };
  if (!existsSync(paths.destination)) {
    return { ok: false, error: 'achieved_plan_missing' };
  }
  mkdirSync(resolve(paths.source, '..'), { recursive: true });
  try {
    renameSync(paths.destination, paths.source);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
