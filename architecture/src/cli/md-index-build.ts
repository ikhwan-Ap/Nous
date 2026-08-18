import 'dotenv/config';
import { buildMdIndex, mdIndexOutputPath, resolveProjectRoot } from '../lib/search/md-index.js';
import { DEFAULTS } from '../lib/core/runtime-config.js';

const nousRoot = process.env.NOUS_ROOT || process.cwd();
const projectSlug = process.argv.find((arg) => arg.startsWith('--project='))?.slice('--project='.length)
  || process.env.NOUS_PROJECT_SLUG
  || DEFAULTS.PROJECT_SLUG;
const projectRoot = process.argv.find((arg) => arg.startsWith('--project-root='))?.slice('--project-root='.length)
  || resolveProjectRoot(nousRoot, projectSlug);

const index = buildMdIndex({ nousRoot, projectSlug, projectRoot, write: true });
console.log(JSON.stringify({
  status: 'MD_INDEX_BUILT',
  projectSlug,
  projectRoot,
  output: mdIndexOutputPath(nousRoot, projectSlug),
  counts: index.counts,
}, null, 2));
