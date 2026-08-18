#!/usr/bin/env tsx
/**
 * project-bootstrap.ts — Generate minimal projects/ structure for fresh clones.
 *
 * Usage:
 *   npx tsx scripts/project-bootstrap.ts <slug>
 *   npm run project:bootstrap -- <slug>
 *
 * Project binding is explicit: the slug must come from a CLI argument or
 * NOUS_PROJECT_SLUG. Missing both fails closed — no compiled project name.
 *
 * Creates:
 *   projects/<slug>/PROJECT_CONTEXT.md
 *   projects/<slug>/business_flow_briefs/.gitkeep
 *   projects/<slug>/md_validation/clean_summaries/.gitkeep
 */

import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';

const NOUS_ROOT = process.env.NOUS_ROOT || process.cwd();

const PROJECT_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Shared project ID shape: letters/digits + dash/underscore/dot; no traversal, no leading separator. */
export function isValidProjectSlug(slug: string): boolean {
  return PROJECT_SLUG_RE.test(slug);
}

/**
 * Resolve project binding from the positional CLI argument (argv[0]) or
 * NOUS_PROJECT_SLUG. Fails closed: an invalid supplied slug never falls
 * back silently, and flag values are never mistaken for a slug.
 */
export function resolveProjectSlug(argv: string[], env: Record<string, string | undefined>): string | null {
  const positional = argv[0];
  if (positional !== undefined && !positional.startsWith('-')) {
    const candidate = positional.trim();
    return isValidProjectSlug(candidate) ? candidate : null;
  }
  const envSlug = env.NOUS_PROJECT_SLUG;
  if (envSlug !== undefined) {
    const candidate = envSlug.trim();
    return isValidProjectSlug(candidate) ? candidate : null;
  }
  return null;
}

function usage(): never {
  console.error('Usage: npx tsx scripts/project-bootstrap.ts <slug>');
  console.error('       or set NOUS_PROJECT_SLUG=<slug>');
  console.error('Error: missing or invalid project slug — refusing to bootstrap an unbound project.');
  process.exit(1);
}

const DIRS = [
  '',
  'business_flow_briefs',
  'md_validation',
  'md_validation/clean_summaries',
];

function projectContextTemplate(slug: string): string {
  return `# Project Context: ${slug}

## Overview
<!-- Brief description of the project -->

## Stack
<!-- Tech stack: Next.js, TypeScript, PostgreSQL, etc. -->

## Key Domains
<!-- List main business domains: stock, rbac, payment, etc. -->

## Evidence Sources
- \`business_flow_briefs/\` — curated domain briefs
- \`md_validation/clean_summaries/\` — validated MD summaries

## Status
bootstrapped: ${new Date().toISOString().slice(0, 10)}
`;
}

function bootstrap(projectSlug: string): void {
  const root = join(NOUS_ROOT, 'projects', projectSlug);

  for (const dir of DIRS) {
    const path = join(root, dir);
    if (!existsSync(path)) {
      mkdirSync(path, { recursive: true });
      console.log(`created: projects/${projectSlug}/${dir || '(root)'}`);
    }
  }

  const contextPath = join(root, 'PROJECT_CONTEXT.md');
  if (!existsSync(contextPath)) {
    writeFileSync(contextPath, projectContextTemplate(projectSlug), 'utf8');
    console.log(`created: projects/${projectSlug}/PROJECT_CONTEXT.md`);
  }

  const gitkeeps = [
    'business_flow_briefs/.gitkeep',
    'md_validation/clean_summaries/.gitkeep',
  ];
  for (const gk of gitkeeps) {
    const gkPath = join(root, gk);
    if (!existsSync(gkPath)) {
      writeFileSync(gkPath, '', 'utf8');
      console.log(`created: projects/${projectSlug}/${gk}`);
    }
  }

  console.log(`\nBootstrap complete for: ${projectSlug}`);
  console.log(`Next: populate business_flow_briefs/ and md_validation/clean_summaries/`);
}

// Also bootstrap _nous if not exists
function bootstrapNous(): void {
  const nousProject = join(NOUS_ROOT, 'projects', '_nous');
  if (!existsSync(nousProject)) {
    mkdirSync(join(nousProject, 'business_flow_briefs'), { recursive: true });
    writeFileSync(
      join(nousProject, 'PROJECT_CONTEXT.md'),
      `# Project Context: _nous\n\nNous governance framework self-project.\n\nbootstrapped: ${new Date().toISOString().slice(0, 10)}\n`,
      'utf8'
    );
    writeFileSync(join(nousProject, 'business_flow_briefs', '.gitkeep'), '', 'utf8');
    console.log('created: projects/_nous/ (nous self-project)');
  }
}

const isMain = process.argv[1] ? process.argv[1].replace(/\\/g, '/').endsWith('/scripts/project-bootstrap.ts') : false;

if (isMain) {
  const slug = resolveProjectSlug(process.argv.slice(2), process.env);
  if (!slug) usage();
  bootstrapNous();
  bootstrap(slug);
}
