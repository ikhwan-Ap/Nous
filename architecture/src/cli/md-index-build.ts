import 'dotenv/config';
import { buildMdIndex, mdIndexOutputPath, resolveProjectRoot } from '../lib/search/md-index.js';
import { DEFAULTS } from '../lib/core/runtime-config.js';

const hermesRoot = process.env.HERMES_ROOT || process.cwd();
const projectSlug = process.argv.find((arg) => arg.startsWith('--project='))?.slice('--project='.length)
  || process.env.HERMES_PROJECT_SLUG
  || DEFAULTS.PROJECT_SLUG;
const projectRoot = process.argv.find((arg) => arg.startsWith('--project-root='))?.slice('--project-root='.length)
  || resolveProjectRoot(hermesRoot, projectSlug);

const index = buildMdIndex({ hermesRoot, projectSlug, projectRoot, write: true });
console.log(JSON.stringify({
  status: 'MD_INDEX_BUILT',
  projectSlug,
  projectRoot,
  output: mdIndexOutputPath(hermesRoot, projectSlug),
  counts: index.counts,
}, null, 2));
