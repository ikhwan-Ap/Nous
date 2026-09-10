import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  handoffPath,
  readHostEndpointHandoff,
  writeHostEndpointHandoff,
} from '../host-endpoint-handoff.js';

function scratch(): string {
  return mkdtempSync(join(tmpdir(), 'nous-handoff-'));
}

describe('handoffPath', () => {
  test('the handoff lives under the supplied user directory, never the repository', () => {
    // The repository is shared, committed, and readable by anything that can
    // clone it. A credential written there would leak by the normal act of
    // pushing.
    const dir = scratch();
    try {
      assert.equal(handoffPath(dir), join(dir, 'nous', 'host-endpoint.json'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('writeHostEndpointHandoff', () => {
  test('a written handoff reads back exactly', () => {
    const dir = scratch();
    try {
      writeHostEndpointHandoff({ bind: '127.0.0.1', port: 4500, token: 'tok-abc' }, dir);
      assert.deepEqual(readHostEndpointHandoff(dir), {
        bind: '127.0.0.1', port: 4500, token: 'tok-abc',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a rewritten handoff replaces the previous token rather than appending', () => {
    // A restart mints a new session token. A file that accumulated both would
    // leave a stale credential readable on disk.
    const dir = scratch();
    try {
      writeHostEndpointHandoff({ bind: '127.0.0.1', port: 4500, token: 'first' }, dir);
      writeHostEndpointHandoff({ bind: '127.0.0.1', port: 4500, token: 'second' }, dir);
      assert.equal(readHostEndpointHandoff(dir)?.token, 'second');
      assert.doesNotMatch(readFileSync(handoffPath(dir), 'utf8'), /first/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the file is owner-only where the platform enforces mode bits', { skip: process.platform === 'win32' }, () => {
    const dir = scratch();
    try {
      writeHostEndpointHandoff({ bind: '127.0.0.1', port: 4500, token: 'tok' }, dir);
      assert.equal(statSync(handoffPath(dir)).mode & 0o777, 0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a non-loopback bind is refused rather than published', () => {
    // Publishing a token alongside a public bind would advertise a credential
    // reachable from the network. Refusing is the only safe answer.
    const dir = scratch();
    try {
      assert.throws(
        () => writeHostEndpointHandoff({ bind: '0.0.0.0', port: 4500, token: 'tok' }, dir),
        /loopback/i,
      );
      assert.equal(readHostEndpointHandoff(dir), null, 'nothing may be written on refusal');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an empty token is refused: an unauthenticated endpoint must not be advertised', () => {
    const dir = scratch();
    try {
      assert.throws(() => writeHostEndpointHandoff({ bind: '127.0.0.1', port: 4500, token: '' }, dir), /token/i);
      assert.equal(readHostEndpointHandoff(dir), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an out-of-range port is refused', () => {
    const dir = scratch();
    try {
      assert.throws(() => writeHostEndpointHandoff({ bind: '127.0.0.1', port: 0, token: 'tok' }, dir), /port/i);
      assert.throws(() => writeHostEndpointHandoff({ bind: '127.0.0.1', port: 70000, token: 'tok' }, dir), /port/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('readHostEndpointHandoff', () => {
  test('an absent handoff reads as null, not as an error', () => {
    // No handoff means the host has not started. That is an ordinary state at
    // boot, not a failure worth throwing over.
    const dir = scratch();
    try {
      assert.equal(readHostEndpointHandoff(dir), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a corrupt handoff reads as null rather than throwing', () => {
    const dir = scratch();
    try {
      mkdirSync(join(dir, 'nous'), { recursive: true });
      writeFileSync(handoffPath(dir), 'not json at all');
      assert.equal(readHostEndpointHandoff(dir), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a handoff naming a non-loopback bind is rejected on read, not only on write', () => {
    // The file is on disk and could have been edited after it was written.
    // Trusting it because we once wrote it correctly would trust an attacker's
    // edit just as readily.
    const dir = scratch();
    try {
      mkdirSync(join(dir, 'nous'), { recursive: true });
      writeFileSync(handoffPath(dir), JSON.stringify({ bind: '10.0.0.5', port: 4500, token: 'tok' }));
      assert.equal(readHostEndpointHandoff(dir), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a handoff missing its token is rejected', () => {
    const dir = scratch();
    try {
      mkdirSync(join(dir, 'nous'), { recursive: true });
      writeFileSync(handoffPath(dir), JSON.stringify({ bind: '127.0.0.1', port: 4500 }));
      assert.equal(readHostEndpointHandoff(dir), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
