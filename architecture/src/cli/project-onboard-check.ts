#!/usr/bin/env tsx
import { existsSync, readdirSync, statSync } from 'fs';
import { join, resolve } from 'path';
import { isKnownProject, listKnownProjects, projectLabel } from '../lib/core/domain.js';
import { DEFAULTS } from '../lib/core/runtime-config.js';

function countDirs(path: string): number {
  if (!existsSync(path)) return 0;
  try {
    return readdirSync(path).map((name) => join(path, name)).filter((entry) => {
      try { return statSync(entry).isDirectory(); } catch { return false; }
    }).length;
  } catch {
    return 0;
  }
}

function bool(value: boolean): string {
  return value ? 'yes' : 'no';
}

const slug = process.argv[2] || process.env.HERMES_PROJECT_SLUG || DEFAULTS.PROJECT_SLUG;
const hermesRoot = resolve(process.env.HERMES_ROOT || process.cwd());
const monorepoRoot = resolve(process.argv[3] || join(hermesRoot, '..', slug));
const checks = [
  { name: 'known_project_profile', ok: isKnownProject(slug), detail: isKnownProject(slug) ? projectLabel(slug) : `missing from config/project-profiles.json or lib/domain.ts` },
  { name: 'project_root_exists', ok: existsSync(monorepoRoot), detail: monorepoRoot },
  { name: 'final_agent_tasks', ok: countDirs(join(monorepoRoot, 'final_agent', 'tasks')) > 0, detail: `${countDirs(join(monorepoRoot, 'final_agent', 'tasks'))} dirs` },
  { name: 'root_tasks', ok: countDirs(join(monorepoRoot, 'tasks')) > 0, detail: `${countDirs(join(monorepoRoot, 'tasks'))} dirs` },
  { name: 'project_state', ok: existsSync(join(monorepoRoot, 'final_agent', 'project', 'state')), detail: join(monorepoRoot, 'final_agent', 'project', 'state') },
  { name: 'final_decision', ok: existsSync(join(monorepoRoot, 'final_decision')), detail: join(monorepoRoot, 'final_decision') },
];

const ready = checks.filter((check) => check.name !== 'root_tasks').every((check) => check.ok);
console.log(JSON.stringify({
  slug,
  label: isKnownProject(slug) ? projectLabel(slug) : null,
  hermesRoot,
  monorepoRoot,
  readyForReadOnlyChat: ready,
  knownProjects: listKnownProjects(),
  checks: checks.map((check) => ({ ...check, okText: bool(check.ok) })),
  next: ready
    ? ['run npm run registry:build', 'run npm run task:index', 'smoke /api/project and task_index', 'switch /api/project with confirm=true']
    : ['add project profile', 'verify project path', 'run metadata/task indexing after PM approval'],
}, null, 2));
