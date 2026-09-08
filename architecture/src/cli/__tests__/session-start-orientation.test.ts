import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { isDirectCliEntry } from '../session-start-orientation.js';

const CLI_PATH = fileURLToPath(new URL('../session-start-orientation.ts', import.meta.url));

/**
 * A directory whose name carries BOTH a space and a non-ASCII character — the
 * two cases that break naive `import.meta.url.endsWith(argv[1])` comparison,
 * because import.meta.url percent-encodes them and process.argv[1] does not.
 */
function makeAwkwardDir(): string {
  return mkdtempSync(join(tmpdir(), 'nous cli héllo-'));
}

function aliasDirectory(target: string, alias: string): void {
  // Windows junctions exercise realpath without requiring symlink privileges.
  symlinkSync(resolve(target), alias, process.platform === 'win32' ? 'junction' : 'dir');
}

test('isDirectCliEntry matches a plain path with no spaces or non-ASCII', () => {
  const plain = resolve(tmpdir(), 'plain', 'session-start-orientation.ts');
  assert.equal(isDirectCliEntry(pathToFileURL(plain).href, plain), true);
});

test('isDirectCliEntry matches a path containing spaces', () => {
  const spaced = resolve(tmpdir(), 'test dir with spaces', 'session-start-orientation.ts');
  assert.equal(isDirectCliEntry(pathToFileURL(spaced).href, spaced), true);
});

test('isDirectCliEntry matches a path containing non-ASCII characters', () => {
  const unicode = resolve(tmpdir(), 'héllo-wörld', 'session-start-orientation.ts');
  assert.equal(isDirectCliEntry(pathToFileURL(unicode).href, unicode), true);
});

test('isDirectCliEntry rejects a different module and a missing argv entry', () => {
  const mine = resolve(tmpdir(), 'a b', 'session-start-orientation.ts');
  const other = resolve(tmpdir(), 'a b', 'some-other-cli.ts');
  assert.equal(isDirectCliEntry(pathToFileURL(mine).href, other), false);
  assert.equal(isDirectCliEntry(pathToFileURL(mine).href, undefined), false);
  assert.equal(isDirectCliEntry(pathToFileURL(mine).href, ''), false);
});

test('isDirectCliEntry does not match a mere path suffix', () => {
  // The naive endsWith comparison also accepts an unrelated deeper module whose
  // path merely ends with the same characters.
  const mine = resolve(tmpdir(), 'nous', 'session-start-orientation.ts');
  const suffix = resolve(tmpdir(), 'other', 'nested-session-start-orientation.ts');
  assert.equal(isDirectCliEntry(pathToFileURL(mine).href, suffix), false);
});

test('isDirectCliEntry resolves symlinked argv but rejects URL variants and unrelated modules', () => {
  const dir = makeAwkwardDir();
  try {
    const targetDir = join(dir, 'target');
    const aliasDir = join(dir, 'alias');
    mkdirSync(targetDir);
    const target = join(targetDir, 'entry.mts');
    const alias = join(aliasDir, 'entry.mts');
    const other = join(dir, 'other.mts');
    writeFileSync(target, '', 'utf8');
    writeFileSync(other, '', 'utf8');
    aliasDirectory(targetDir, aliasDir);
    const moduleUrl = pathToFileURL(realpathSync(target)).href;
    assert.equal(isDirectCliEntry(moduleUrl, alias), true);
    assert.equal(isDirectCliEntry(pathToFileURL(alias).href, alias), true);
    assert.equal(isDirectCliEntry(`${moduleUrl}?imported`, alias), false);
    assert.equal(isDirectCliEntry(`${moduleUrl}#imported`, alias), false);
    assert.equal(isDirectCliEntry(moduleUrl, other), false);
    assert.equal(isDirectCliEntry(moduleUrl, join(dir, 'missing.mts')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a real spawn from a spaced non-ASCII directory reports direct CLI entry', () => {
  // Real percent-encoded import.meta.url vs real un-encoded process.argv[1],
  // produced by an actual node process — not synthesized strings.
  const dir = makeAwkwardDir();
  try {
    // .mts: the probe lives outside the repo, so there is no package.json
    // "type": "module" to inherit — the explicit ESM extension is required.
    const probe = join(dir, 'entry-probe.mts');
    writeFileSync(
      probe,
      [
        `const mod = await import(${JSON.stringify(pathToFileURL(CLI_PATH).href)});`,
        'process.stdout.write(JSON.stringify({',
        '  direct: mod.isDirectCliEntry(import.meta.url, process.argv[1]),',
        '  encodedUrl: import.meta.url,',
        '  rawArgv: process.argv[1],',
        '}));',
      ].join('\n'),
      'utf8',
    );

    const run = spawnSync(process.execPath, ['--import', 'tsx', probe], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout) as { direct: boolean; encodedUrl: string; rawArgv: string };
    // Prove the awkward path really did survive into both values differently.
    assert.match(out.encodedUrl, /%20/);
    assert.match(out.rawArgv, / /);
    assert.equal(out.direct, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const symlinked of [false, true]) {
  test(`the real CLI emits SessionStart hook JSON via ${symlinked ? 'a symlink' : 'its direct path'}`, () => {
    const nousRoot = mkdtempSync(join(tmpdir(), 'nous-cli-entry-'));
    try {
      const aliasDir = join(nousRoot, 'cli héllo');
      const entryPath = symlinked ? join(aliasDir, basename(CLI_PATH)) : CLI_PATH;
      if (symlinked) aliasDirectory(dirname(CLI_PATH), aliasDir);
      const run = spawnSync(
        process.execPath,
        ['--import', 'tsx', entryPath, '--nous-root', nousRoot, '--project-slug', 'entry-probe'],
        {
          encoding: 'utf8',
          input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's-1', cwd: nousRoot }),
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );
      assert.equal(run.status, 0, run.stderr);
      const parsed = JSON.parse(run.stdout) as {
        hookSpecificOutput?: { hookEventName?: string; additionalContext?: string };
      };
      assert.equal(parsed.hookSpecificOutput?.hookEventName, 'SessionStart');
      // No projection published under this empty root: safe fallback, never optimistic.
      assert.match(String(parsed.hookSpecificOutput?.additionalContext), /^orientation_missing:/);
    } finally {
      rmSync(nousRoot, { recursive: true, force: true });
    }
  });
}
