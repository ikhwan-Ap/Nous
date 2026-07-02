#!/usr/bin/env tsx
/**
 * project-bootstrap.ts — Generate minimal projects/ structure for fresh clones.
 *
 * Usage:
 *   npx tsx scripts/project-bootstrap.ts [slug]
 *   npm run project:bootstrap -- my-monorepo
 *
 * Creates:
 *   projects/<slug>/PROJECT_CONTEXT.md
 *   projects/<slug>/business_flow_briefs/.gitkeep
 *   projects/<slug>/md_validation/clean_summaries/.gitkeep
 */

import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';

const HERMES_ROOT = process.env.HERMES_ROOT || process.cwd();
const DEFAULT_SLUG = process.env.HERMES_PROJECT_SLUG || 'my-monorepo';

const slug = process.argv[2] || DEFAULT_SLUG;
const projectRoot = join(HERMES_ROOT, 'projects', slug);

const DIRS = [
  '',
  'business_flow_briefs',
  'md_validation',
  'md_validation/clean_summaries',
];

const PROJECT_CONTEXT_TEMPLATE = `# Project Context: ${slug}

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

function bootstrap(projectSlug: string): void {
  const root = join(HERMES_ROOT, 'projects', projectSlug);

  for (const dir of DIRS) {
    const path = join(root, dir);
    if (!existsSync(path)) {
      mkdirSync(path, { recursive: true });
      console.log(`created: projects/${projectSlug}/${dir || '(root)'}`);
    }
  }

  const contextPath = join(root, 'PROJECT_CONTEXT.md');
  if (!existsSync(contextPath)) {
    writeFileSync(contextPath, PROJECT_CONTEXT_TEMPLATE.replace(/\${slug}/g, projectSlug), 'utf8');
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

// Also bootstrap _hermes if not exists
function bootstrapHermes(): void {
  const hermesProject = join(HERMES_ROOT, 'projects', '_hermes');
  if (!existsSync(hermesProject)) {
    mkdirSync(join(hermesProject, 'business_flow_briefs'), { recursive: true });
    writeFileSync(
      join(hermesProject, 'PROJECT_CONTEXT.md'),
      `# Project Context: _hermes\n\nHermes governance framework self-project.\n\nbootstrapped: ${new Date().toISOString().slice(0, 10)}\n`,
      'utf8'
    );
    writeFileSync(join(hermesProject, 'business_flow_briefs', '.gitkeep'), '', 'utf8');
    console.log('created: projects/_hermes/ (hermes self-project)');
  }
}

bootstrapHermes();
bootstrap(slug);
