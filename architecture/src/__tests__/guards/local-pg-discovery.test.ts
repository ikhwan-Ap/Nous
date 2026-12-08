import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pgBinDir, pgCtlServerOptions } from '../../../../scripts/acceptance/local-pg.js';

const BINARIES = ['initdb', 'pg_ctl', 'createdb', 'postgres'];

function installed(dirs: string[], suffix = ''): (path: string) => boolean {
  const files = new Set(dirs.flatMap((dir) => BINARIES.map((bin) => join(dir, bin + suffix))));
  return (path) => files.has(path);
}

for (const prefix of ['/opt/homebrew', '/usr/local']) {
  for (const version of ['18', '17', '16']) {
    test(`discovers Homebrew PostgreSQL ${version} under ${prefix} without an override`, () => {
      const dir = join(prefix, 'opt', `postgresql@${version}`, 'bin');
      assert.equal(pgBinDir({ platform: 'darwin', override: '', isExecutable: installed([dir]) }), dir);
    });
  }
}

test('explicit PostgreSQL directory wins over automatic discovery, including spaces', () => {
  const override = join(tmpdir(), 'PostgreSQL installation', 'bin');
  const automatic = '/opt/homebrew/opt/postgresql@18/bin';
  assert.equal(pgBinDir({
    platform: 'darwin', override, isExecutable: installed([override, automatic]),
  }), override);
});

test('invalid explicit override fails instead of silently choosing another installation', () => {
  assert.throws(() => pgBinDir({
    platform: 'darwin', override: '/missing/bin', isExecutable: installed(['/usr/local/bin']),
  }), /NOUS_PG_BIN.*initdb.*pg_ctl.*createdb.*postgres/);
});

test('skips incomplete installations and selects a complete Homebrew installation', () => {
  const incomplete = join('/opt/homebrew', 'opt', 'postgresql@18', 'bin');
  const complete = join('/opt/homebrew', 'opt', 'postgresql@17', 'bin');
  const present = installed([incomplete, complete]);
  assert.equal(pgBinDir({
    platform: 'darwin', override: '',
    isExecutable: (path) => path !== join(incomplete, 'pg_ctl') && present(path),
  }), complete);
});

test('prefers the newest supported version within a Homebrew prefix', () => {
  const newest = join('/opt/homebrew', 'opt', 'postgresql@18', 'bin');
  assert.equal(pgBinDir({
    platform: 'darwin', override: '',
    isExecutable: installed(['/opt/homebrew/opt/postgresql@16/bin', newest]),
  }), newest);
});

test('retains linked /usr/local/bin discovery on macOS', () => {
  assert.equal(pgBinDir({
    platform: 'darwin', override: '', isExecutable: installed(['/usr/local/bin']),
  }), '/usr/local/bin');
});

test('preserves Windows installation discovery and the .exe suffix', () => {
  const dir = 'C:/Program Files/PostgreSQL/17/bin';
  assert.equal(pgBinDir({ platform: 'win32', override: '', isExecutable: installed([dir], '.exe') }), dir);
});

test('preserves the existing Linux installation location', () => {
  const dir = '/usr/lib/postgresql/16/bin';
  assert.equal(pgBinDir({ platform: 'linux', override: '', isExecutable: installed([dir]) }), dir);
});

for (const version of ['18', '17', '16']) {
  test(`discovers Linux PostgreSQL ${version} under /usr/lib/postgresql without an override`, () => {
    const dir = `/usr/lib/postgresql/${version}/bin`;
    assert.equal(pgBinDir({ platform: 'linux', override: '', isExecutable: installed([dir]) }), dir);
  });
}

test('prefers the newest Linux PostgreSQL under /usr/lib/postgresql', () => {
  const newest = '/usr/lib/postgresql/18/bin';
  const older = ['/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin'];
  assert.equal(pgBinDir({
    platform: 'linux', override: '', isExecutable: installed([newest, ...older]),
  }), newest);
  assert.equal(pgBinDir({
    platform: 'linux', override: '', isExecutable: installed(older),
  }), older[0]);
});

test('skips an incomplete Linux PostgreSQL install and selects the next complete one', () => {
  const incomplete = '/usr/lib/postgresql/18/bin';
  const complete = '/usr/lib/postgresql/17/bin';
  const present = installed([incomplete, complete, '/usr/local/bin']);
  assert.equal(pgBinDir({
    platform: 'linux', override: '',
    isExecutable: (path) => path !== join(incomplete, 'postgres') && present(path),
  }), complete);
});

test('explicit NOUS_PG_BIN wins over a newer Linux installation', () => {
  const override = '/opt/pinned/postgresql/bin';
  const newer = '/usr/lib/postgresql/18/bin';
  assert.equal(pgBinDir({
    platform: 'linux', override, isExecutable: installed([override, newer]),
  }), override);
});

test('an incomplete NOUS_PG_BIN fails closed on Linux instead of falling through', () => {
  assert.throws(() => pgBinDir({
    platform: 'linux',
    override: '/opt/incomplete/bin',
    isExecutable: installed(['/usr/lib/postgresql/17/bin']),
  }), /NOUS_PG_BIN.*initdb.*pg_ctl.*createdb.*postgres/);
});

test('falls through to /usr/local/bin on Linux when versioned installs are absent', () => {
  assert.equal(pgBinDir({
    platform: 'linux', override: '', isExecutable: installed(['/usr/local/bin']),
  }), '/usr/local/bin');
});

test('Linux pg_ctl options keep TCP on 127.0.0.1 and the unix socket in the data dir', () => {
  const options = pgCtlServerOptions('/tmp/nous-acceptance-pg', 'linux');
  assert.equal(
    options,
    "-p 55433 -c listen_addresses=127.0.0.1 -c unix_socket_directories='/tmp/nous-acceptance-pg'",
  );
  const spaced = pgCtlServerOptions("/tmp/nous data/it's-pg", 'linux');
  assert.equal(
    spaced,
    "-p 55433 -c listen_addresses=127.0.0.1 -c unix_socket_directories='/tmp/nous data/it'\\''s-pg'",
  );
  assert.equal(spaced.includes('/var/run/postgresql'), false);
  const localPg = readFileSync(new URL('../../../../scripts/acceptance/local-pg.ts', import.meta.url), 'utf8');
  assert.match(localPg, /'-h', ACCEPTANCE_TARGET\.host, '-p'/);
});

test('Windows pg_ctl options stay on TCP and omit the POSIX unix socket directory', () => {
  const options = pgCtlServerOptions('C:/Users/Nous/AppData/Local/Temp/nous-acceptance-pg', 'win32');
  assert.equal(options, '-p 55433 -c listen_addresses=127.0.0.1');
  assert.equal(options.includes('unix_socket_directories'), false);
});

test('missing binaries report the manual override and macOS installation hint', () => {
  assert.throws(() => pgBinDir({ platform: 'darwin', override: '', isExecutable: () => false }),
    /NOUS_PG_BIN.*initdb.*pg_ctl.*createdb.*postgres.*brew install postgresql@18/);
});

test('the real filesystem probe rejects directories and non-executable files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nous-pg-discovery-'));
  try {
    for (const bin of BINARIES) mkdirSync(join(dir, bin));
    assert.throws(() => pgBinDir({ platform: 'darwin', override: dir }), /NOUS_PG_BIN/);
    for (const bin of BINARIES) {
      rmSync(join(dir, bin), { recursive: true });
      writeFileSync(join(dir, bin), '', { mode: 0o644 });
    }
    if (process.platform !== 'win32') {
      assert.throws(() => pgBinDir({ platform: 'darwin', override: dir }), /NOUS_PG_BIN/);
    }
    for (const bin of BINARIES) chmodSync(join(dir, bin), 0o755);
    assert.equal(pgBinDir({ platform: 'darwin', override: dir }), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
