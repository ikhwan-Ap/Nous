import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

function git(args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function optionalGit(args: string[]): string | null {
  try {
    const value = git(args);
    return value || null;
  } catch {
    return null;
  }
}

function isReleaseFile(path: string): boolean {
  const p = path.replace(/\\/g, '/');
  if (/^(Nous|\.nous|tmp|data|projects|logs|dist|coverage|node_modules|graphify-out)\//.test(p)) return false;
  if (/\.(log|db|db-shm|db-wal|bak|backup|tmp)$/i.test(p)) return false;
  if (/patch[_-]?backup|worker[_-]?(?:scratch|runs)|advisor-runs|executor-runs/i.test(p)) return false;
  return true;
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

const root = resolve('.');
const outArg = process.argv.find((arg) => arg.startsWith('--out='));
const outPath = resolve(root, outArg ? outArg.slice('--out='.length) : '.nous/release-manifest.json');
const files = git(['ls-files'])
  .split(/\r?\n/)
  .filter(Boolean)
  .filter(isReleaseFile);

const manifest = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  git: {
    commit: git(['rev-parse', 'HEAD']),
    tag: optionalGit(['describe', '--tags', '--exact-match']),
    dirty: optionalGit(['status', '--short']) !== '',
  },
  fileCount: files.length,
  files: files.map((path) => {
    const abs = resolve(root, path);
    const stat = statSync(abs);
    return {
      path: relative(root, abs).replace(/\\/g, '/'),
      size: stat.size,
      sha256: sha256(abs),
    };
  }),
};

if (!existsSync(dirname(outPath))) mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify({ out: relative(root, outPath).replace(/\\/g, '/'), fileCount: manifest.fileCount, dirty: manifest.git.dirty }, null, 2));
