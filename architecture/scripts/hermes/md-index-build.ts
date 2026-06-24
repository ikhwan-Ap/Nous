import 'dotenv/config';
import { buildMdIndex, resolveProjectRoot } from './lib/md-index.js';

const hermesRoot = process.env.HERMES_ROOT || process.cwd();
const projectSlug = process.argv.find((arg) => arg.startsWith('--project='))?.slice('--project='.length)
  || process.env.HERMES_PROJECT_SLUG
  || 'my-monorepo';
const projectRoot = process.argv.find((arg) => arg.startsWith('--project-root='))?.slice('--project-root='.length)
  || resolveProjectRoot(hermesRoot, projectSlug);

const index = buildMdIndex({ hermesRoot, projectSlug, projectRoot, write: true });
console.log(JSON.stringify({
  status: 'MD_INDEX_BUILT',
  projectSlug,
  projectRoot,
  output: `${hermesRoot}/Hermes/registry/md-index.${projectSlug}.json`,
  counts: index.counts,
}, null, 2));
