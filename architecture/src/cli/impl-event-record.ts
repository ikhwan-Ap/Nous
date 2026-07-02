import 'dotenv/config';
import { recordImplementationEvent } from '../lib/reporting/impl-events.js';
import { DEFAULTS } from '../lib/core/runtime-config.js';

function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((item) => item.startsWith(prefix))?.slice(prefix.length);
}

const hermesRoot = process.env.HERMES_ROOT || process.cwd();
const projectSlug = arg('project') || process.env.HERMES_PROJECT_SLUG || DEFAULTS.PROJECT_SLUG;
const title = arg('title') || '';
if (!title.trim()) {
  console.error('Missing required --title=...');
  process.exit(2);
}
const kindRaw = arg('kind') || 'implementation';
const kind = ['implementation', 'milestone', 'fix', 'audit', 'decision'].includes(kindRaw) ? kindRaw as 'implementation' | 'milestone' | 'fix' | 'audit' | 'decision' : 'implementation';
const files = (arg('files') || '').split(',').map((v) => v.trim()).filter(Boolean);
const commands = (arg('commands') || '').split(',').map((v) => v.trim()).filter(Boolean);
const verify = arg('verify');
const runId = arg('runId');

const event = recordImplementationEvent(hermesRoot, {
  projectSlug,
  kind,
  title: title.trim(),
  files: files.length ? files : undefined,
  commands: commands.length ? commands : undefined,
  verify,
  runId,
  source: 'cli',
});
console.log(JSON.stringify({ status: 'IMPLEMENTATION_EVENT_RECORDED', event }, null, 2));
