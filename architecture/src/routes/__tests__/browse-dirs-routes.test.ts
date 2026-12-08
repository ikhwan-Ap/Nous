import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { routeBrowseDirs, type BrowseDirsRouteContext } from '../browse-dirs-routes.js';

class MockResponse {
  statusCode = 0;
  headers: Record<string, string> = {};
  body = '';

  writeHead(statusCode: number, headers: Record<string, string> = {}) {
    this.statusCode = statusCode;
    this.headers = headers;
  }

  end(body = '') {
    this.body += String(body);
  }
}

function mockRequest(method: string, url: string) {
  return { method, url, headers: {} } as never;
}

async function callBrowseDirs(
  url: string,
  ctx: BrowseDirsRouteContext,
  method = 'GET',
) {
  const res = new MockResponse();
  const handled = await routeBrowseDirs(mockRequest(method, url), res as never, ctx);
  return {
    handled,
    status: res.statusCode,
    bodyText: res.body,
    body: res.body ? (JSON.parse(res.body) as Record<string, unknown>) : null,
  };
}

async function withProjectsSandbox(
  fn: (paths: {
    sandbox: string;
    projectsDir: string;
    outsideDir: string;
    siblingPrefixDir: string;
    nousRoot: string;
  }) => Promise<void>,
) {
  const sandbox = mkdtempSync(join(tmpdir(), 'nous-browse-dirs-sec02-'));
  const projectsDir = join(sandbox, 'projects');
  const outsideDir = join(sandbox, 'outside');
  const siblingPrefixDir = join(sandbox, 'projects-outside');
  const nousRoot = join(projectsDir, 'org', 'nous');
  const prevProjectsRoot = process.env.NOUS_PROJECTS_ROOT;
  try {
    mkdirSync(nousRoot, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    mkdirSync(siblingPrefixDir, { recursive: true });
    process.env.NOUS_PROJECTS_ROOT = projectsDir;
    await fn({ sandbox, projectsDir, outsideDir, siblingPrefixDir, nousRoot });
  } finally {
    if (prevProjectsRoot === undefined) {
      delete process.env.NOUS_PROJECTS_ROOT;
    } else {
      process.env.NOUS_PROJECTS_ROOT = prevProjectsRoot;
    }
    rmSync(sandbox, { recursive: true, force: true });
  }
}

test('browse-dirs rejects inside symlink pointing to outside directory with 403 before stat/readdir', async () => {
  await withProjectsSandbox(async ({ projectsDir, outsideDir, siblingPrefixDir, nousRoot }) => {
    mkdirSync(join(outsideDir, 'nested'));
    writeFileSync(join(outsideDir, 'secret.txt'), 'secret\n', 'utf8');
    symlinkSync(outsideDir, join(projectsDir, 'escape-link'), 'dir');
    symlinkSync(join(outsideDir, 'secret.txt'), join(projectsDir, 'escape-file-link'), 'file');
    symlinkSync(siblingPrefixDir, join(projectsDir, 'sibling-prefix-link'), 'dir');
    symlinkSync(join(projectsDir, 'escape-link'), join(projectsDir, 'chained-escape'), 'dir');

    let readdirCalled = false;
    const ctx: BrowseDirsRouteContext = {
      allowedOrigins: [],
      nousRoot,
      readdirSync: () => {
        readdirCalled = true;
        return [];
      },
    };

    for (const target of [
      'escape-link',
      'escape-link/nested',
      'escape-file-link',
      'sibling-prefix-link',
      'chained-escape',
      '../outside',
      'org/../../outside',
    ]) {
      const reply = await callBrowseDirs(`/api/browse-dirs?path=${encodeURIComponent(target)}`, ctx);
      assert.equal(reply.handled, true, target);
      assert.equal(reply.status, 403, `${target} must return 403`);
      assert.deepEqual(reply.body, { error: 'path must be inside projects root' }, target);
      assert.equal(readdirCalled, false, `${target} must not reach readdirSync`);
    }
  });
});

test('browse-dirs 200 response omits workspaceRoot and skips escaping/broken/file symlinks', async () => {
  await withProjectsSandbox(async ({ projectsDir, outsideDir, siblingPrefixDir, nousRoot }) => {
    mkdirSync(join(projectsDir, 'app', 'sub'), { recursive: true });
    mkdirSync(join(projectsDir, '.hidden'));
    mkdirSync(join(projectsDir, 'node_modules'));
    writeFileSync(join(projectsDir, 'readme.txt'), 'hello\n', 'utf8');

    symlinkSync(outsideDir, join(projectsDir, 'escape-link'), 'dir');
    symlinkSync(siblingPrefixDir, join(projectsDir, 'sibling-escape'), 'dir');
    symlinkSync(join(outsideDir, 'does-not-exist'), join(projectsDir, 'dangling-escape'), 'dir');
    symlinkSync(join(projectsDir, 'app'), join(projectsDir, 'inside-dir-link'), 'dir');
    symlinkSync(join(projectsDir, 'readme.txt'), join(projectsDir, 'inside-file-link'), 'file');

    const rootReply = await callBrowseDirs('/api/browse-dirs', { allowedOrigins: [], nousRoot });
    assert.equal(rootReply.handled, true);
    assert.equal(rootReply.status, 200);
    assert.equal(Object.hasOwn(rootReply.body ?? {}, 'workspaceRoot'), false);
    assert.deepEqual(Object.keys(rootReply.body ?? {}).sort(), ['current', 'entries', 'parent']);
    assert.equal(rootReply.body?.current, '.');
    assert.equal(rootReply.body?.parent, null);
    assert.deepEqual(rootReply.body?.entries, ['app', 'inside-dir-link', 'org']);
    assert.equal(rootReply.bodyText.includes(projectsDir), false);

    const subReply = await callBrowseDirs('/api/browse-dirs?path=app/sub', { allowedOrigins: [], nousRoot });
    assert.equal(subReply.status, 200);
    assert.equal(Object.hasOwn(subReply.body ?? {}, 'workspaceRoot'), false);
    assert.equal(subReply.body?.current, 'app/sub');
    assert.equal(subReply.body?.parent, 'app');
    assert.deepEqual(subReply.body?.entries, []);
  });
});

test('browse-dirs works when workspaceRoot itself is a symlink and still blocks escapes', async () => {
  await withProjectsSandbox(async ({ sandbox, projectsDir, outsideDir, nousRoot }) => {
    mkdirSync(join(projectsDir, 'app'));
    symlinkSync(outsideDir, join(projectsDir, 'escape-link'), 'dir');
    const symlinkedRoot = join(sandbox, 'projects-root-link');
    symlinkSync(projectsDir, symlinkedRoot, 'dir');
    process.env.NOUS_PROJECTS_ROOT = symlinkedRoot;

    const okReply = await callBrowseDirs('/api/browse-dirs?path=app', { allowedOrigins: [], nousRoot });
    assert.equal(okReply.status, 200);
    assert.equal(Object.hasOwn(okReply.body ?? {}, 'workspaceRoot'), false);
    assert.equal(okReply.body?.current, 'app');

    const escapeReply = await callBrowseDirs('/api/browse-dirs?path=escape-link', { allowedOrigins: [], nousRoot });
    assert.equal(escapeReply.status, 403);
    assert.deepEqual(escapeReply.body, { error: 'path must be inside projects root' });
  });
});

test('browse-dirs returns 400 when workspaceRoot, target, or directory check fails', async () => {
  await withProjectsSandbox(async ({ sandbox, projectsDir, outsideDir, nousRoot }) => {
    writeFileSync(join(projectsDir, 'plain.txt'), 'x\n', 'utf8');
    symlinkSync(join(outsideDir, 'missing'), join(projectsDir, 'dangling-link'), 'dir');

    for (const target of ['missing-dir', 'plain.txt', 'dangling-link']) {
      const reply = await callBrowseDirs(`/api/browse-dirs?path=${encodeURIComponent(target)}`, {
        allowedOrigins: [],
        nousRoot,
      });
      assert.equal(reply.status, 400, target);
      assert.deepEqual(reply.body, { error: 'path must be an existing directory' }, target);
    }

    const nullByteReply = await callBrowseDirs('/api/browse-dirs?path=app%00evil', {
      allowedOrigins: [],
      nousRoot,
    });
    assert.equal(nullByteReply.status, 400);
    assert.deepEqual(nullByteReply.body, { error: 'path must be an existing directory' });

    process.env.NOUS_PROJECTS_ROOT = join(sandbox, 'missing-workspace-root');
    const missingRootReply = await callBrowseDirs('/api/browse-dirs', {
      allowedOrigins: [],
      nousRoot,
    });
    assert.equal(missingRootReply.status, 400);
    assert.deepEqual(missingRootReply.body, { error: 'path must be an existing directory' });
  });
});

test('browse-dirs simulated readdirSync failure returns 500 with fixed error and no leaked path or message', async () => {
  await withProjectsSandbox(async ({ projectsDir, nousRoot }) => {
    const internalPath = join(projectsDir, 'secret-internal-segment');
    const rawMessage = `EACCES: permission denied, scandir '${internalPath}'`;

    const reply = await callBrowseDirs('/api/browse-dirs', {
      allowedOrigins: [],
      nousRoot,
      readdirSync: () => {
        throw new Error(rawMessage);
      },
    });

    assert.equal(reply.handled, true);
    assert.equal(reply.status, 500);
    assert.deepEqual(reply.body, { error: 'directory_browse_failed' });
    assert.equal(reply.bodyText.includes(internalPath), false);
    assert.equal(reply.bodyText.includes(projectsDir), false);
    assert.equal(reply.bodyText.includes('EACCES'), false);
    assert.equal(reply.bodyText.includes('permission denied'), false);
    assert.equal(reply.bodyText.includes('scandir'), false);
  });
});

test('browse-dirs real unreadable directory returns redacted 500 on non-root POSIX', {
  skip: process.platform === 'win32' || (typeof process.getuid === 'function' && process.getuid() === 0),
}, async () => {
  await withProjectsSandbox(async ({ projectsDir, nousRoot }) => {
    const lockedDir = join(projectsDir, 'locked-secret-dir');
    mkdirSync(lockedDir);
    chmodSync(lockedDir, 0o000);
    try {
      const reply = await callBrowseDirs('/api/browse-dirs?path=locked-secret-dir', {
        allowedOrigins: [],
        nousRoot,
      });
      assert.equal(reply.status, 500);
      assert.deepEqual(reply.body, { error: 'directory_browse_failed' });
      assert.equal(reply.bodyText.includes(lockedDir), false);
      assert.equal(reply.bodyText.includes('EACCES'), false);
    } finally {
      chmodSync(lockedDir, 0o700);
    }
  });
});

test('browse-dirs ignores non-GET methods and prefix-neighbor routes', async () => {
  await withProjectsSandbox(async ({ nousRoot }) => {
    const postReply = await callBrowseDirs('/api/browse-dirs', { allowedOrigins: [], nousRoot }, 'POST');
    assert.equal(postReply.handled, false);

    const otherReply = await callBrowseDirs('/api/browse-dirs-extra', { allowedOrigins: [], nousRoot }, 'GET');
    assert.equal(otherReply.handled, false);
  });
});
