import { createToolHandlers } from '../architecture/scripts/hermes/mcp/tool-handlers.js';

const ctx = {
  hermesRoot: 'C:/fake',
  projectSlug: 'hermes',
  getEvidenceDir: () => 'C:/fake/evidence',
  projectsRoot: 'C:/fake/projects',
  resolveProjectRoot: (slug) => `C:/fake/projects/${slug}`,
  flowAliases: {},
  getActiveProjectSlug: () => 'hermes',
};

const handlers = createToolHandlers(ctx);
const keys = Object.keys(handlers);
console.log('Handlers:', keys.length, keys);
console.log('SMOKE OK');