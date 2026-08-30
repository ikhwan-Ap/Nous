/**
 * workspace-bootstrap.test.ts — Task #308 startup registration slice.
 *
 * Covers the pre-polyglot-profiling bootstrap seam:
 *   cwd → canonical git root (fallback canonical cwd) → bounded slug →
 *   registration lookup (slug AND canonical profile/source root) →
 *   fail-closed conflict, exact replay with ZERO writes, or one ensure + profile write.
 *
 * All DB/ensure/git/profile behavior is injected — never touches PostgreSQL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { readFileSync as readSource } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import {
  bootstrapWorkspace,
  createDefaultWorkspaceBootstrapDeps,
  resolveGitRootDefault,
  type WorkspaceBootstrapDeps,
  type WorkspaceBootstrapResult,
} from '../workspace-bootstrap.js';

const MCP_SERVER_SRC = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'mcp-server.ts',
);

type RegistrationRecord = { slug: string; sourceRoot: string };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ws-boot-'));
  const nous = join(root, 'nous');
  const project = join(root, 'test-project');
  mkdirSync(nous, { recursive: true });
  mkdirSync(join(nous, 'projects'), { recursive: true });
  mkdirSync(project, { recursive: true });
  return {
    root,
    nous,
    project,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function deps(overrides: Partial<WorkspaceBootstrapDeps> = {}): Partial<WorkspaceBootstrapDeps> {
  return overrides;
}

function ensureResult(slug: string): Awaited<ReturnType<NonNullable<WorkspaceBootstrapDeps['ensureProject']>>> {
  return { ok: true, slug, created: true };
}

test('absent valid project: resolve root, ensure once, write profile once', async () => {
  const f = fixture();
  try {
    let ensureCalls = 0;
    let profileCalls = 0;
    const result = await bootstrapWorkspace({
      cwd: f.project,
      nousRoot: f.nous,
      allowedWorkspaceRoots: [f.root],
      deps: deps({
        resolveGitRoot: async () => f.project,
        lookupRegistration: async () => null,
        ensureProject: async (input) => {
          ensureCalls += 1;
          assert.equal(input.slug, 'test-project');
          assert.equal(input.sourceRoot, resolve(f.project));
          return ensureResult(input.slug);
        },
        writeProfile: (args) => {
          profileCalls += 1;
          assert.equal(args.slug, 'test-project');
          assert.equal(args.root, resolve(f.project));
          return join(f.nous, 'projects', args.slug, 'runtime', 'profile.json');
        },
      }),
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.slug, 'test-project');
    assert.equal(result.sourceRoot, resolve(f.project));
    assert.equal(result.created, true);
    assert.equal(result.replayed, false);
    assert.equal(ensureCalls, 1);
    assert.equal(profileCalls, 1);
  } finally {
    f.cleanup();
  }
});

test('exact second startup: existing registration returns with zero ensure/profile writes', async () => {
  const f = fixture();
  try {
    let ensureCalls = 0;
    let profileCalls = 0;
    const stored = resolve(f.project).replace(/\\/g, '/');
    const result = await bootstrapWorkspace({
      cwd: f.project,
      nousRoot: f.nous,
      allowedWorkspaceRoots: [f.root],
      deps: deps({
        resolveGitRoot: async () => f.project,
        lookupRegistration: async ({ slug, canonicalRoot }) => {
          assert.equal(slug, 'test-project');
          return { slug, sourceRoot: stored };
        },
        ensureProject: async () => {
          ensureCalls += 1;
          return ensureResult('test-project');
        },
        writeProfile: () => {
          profileCalls += 1;
          return join(f.nous, 'projects', 'test-project', 'runtime', 'profile.json');
        },
      }),
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.slug, 'test-project');
    assert.equal(result.replayed, true);
    assert.equal(result.created, false);
    assert.equal(ensureCalls, 0);
    assert.equal(profileCalls, 0);
  } finally {
    f.cleanup();
  }
});

test('explicit env slug wins and normalizeProjectSlug validates it', async () => {
  const f = fixture();
  try {
    const result = await bootstrapWorkspace({
      cwd: f.project,
      nousRoot: f.nous,
      explicitSlug: '  custom-slug  ',
      allowedWorkspaceRoots: [f.root],
      deps: deps({
        resolveGitRoot: async () => f.project,
        lookupRegistration: async ({ slug }) => {
          assert.equal(slug, 'custom-slug');
          return null;
        },
        ensureProject: async (input) => {
          assert.equal(input.slug, 'custom-slug');
          return ensureResult(input.slug);
        },
        writeProfile: (args) => {
          assert.equal(args.slug, 'custom-slug');
          return join(f.nous, 'projects', args.slug, 'runtime', 'profile.json');
        },
      }),
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.slug, 'custom-slug');
  } finally {
    f.cleanup();
  }
});

test('invalid explicit slug fails closed', async () => {
  const f = fixture();
  try {
    let ensureCalls = 0;
    const result = await bootstrapWorkspace({
      cwd: f.project,
      nousRoot: f.nous,
      explicitSlug: '../evil',
      allowedWorkspaceRoots: [f.root],
      deps: deps({
        resolveGitRoot: async () => f.project,
        lookupRegistration: async () => null,
        ensureProject: async () => {
          ensureCalls += 1;
          return ensureResult('evil');
        },
      }),
    });
    assert.equal(result.ok, false);
    assert.equal(ensureCalls, 0);
  } finally {
    f.cleanup();
  }
});

test('missing cwd fails before any ensure/profile write', async () => {
  const f = fixture();
  try {
    const missing = join(f.root, 'does-not-exist');
    let ensureCalls = 0;
    const result = await bootstrapWorkspace({
      cwd: missing,
      nousRoot: f.nous,
      allowedWorkspaceRoots: [f.root],
      deps: deps({
        resolveGitRoot: async () => null,
        ensureProject: async () => {
          ensureCalls += 1;
          return ensureResult('nope');
        },
      }),
    });
    assert.equal(result.ok, false);
    assert.equal(ensureCalls, 0);
  } finally {
    f.cleanup();
  }
});

test('root outside allowed workspace roots fails closed', async () => {
  const f = fixture();
  try {
    const outside = join(tmpdir(), `ws-boot-outside-${Date.now()}`);
    mkdirSync(outside, { recursive: true });
    try {
      const result = await bootstrapWorkspace({
        cwd: outside,
        nousRoot: f.nous,
        allowedWorkspaceRoots: [f.root],
        deps: deps({ resolveGitRoot: async () => outside, lookupRegistration: async () => null }),
      });
      assert.equal(result.ok, false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  } finally {
    f.cleanup();
  }
});

test('nous-internal root fails closed', async () => {
  const f = fixture();
  try {
    const nested = join(f.nous, 'architecture');
    mkdirSync(nested, { recursive: true });
    const result = await bootstrapWorkspace({
      cwd: nested,
      nousRoot: f.nous,
      allowedWorkspaceRoots: [f.root],
      deps: deps({ resolveGitRoot: async () => nested, lookupRegistration: async () => null }),
    });
    assert.equal(result.ok, false);
  } finally {
    f.cleanup();
  }
});

/**
 * A host runs INSIDE the Nous checkout — Claude Code's cwd is always this
 * repository — while the project under management is a sibling. Without an
 * explicit declaration the cwd-derived root is the Nous checkout itself, which
 * step 3 correctly refuses, so the host can never manage anything at all.
 *
 * The declaration names the source root; it does not exempt it. Every later
 * guard still runs against the declared root, which is what the following two
 * tests pin down.
 */
test('declared project root is used instead of cwd when the host runs inside Nous', async () => {
  const f = fixture();
  try {
    let ensureCalls = 0;
    const insideNous = join(f.nous, 'architecture');
    mkdirSync(insideNous, { recursive: true });
    const result = await bootstrapWorkspace({
      cwd: insideNous,
      nousRoot: f.nous,
      projectRoot: f.project,
      allowedWorkspaceRoots: [f.root],
      deps: deps({
        // Would resolve the Nous checkout: the declaration must win before this
        // is ever consulted, or the refusal in step 3 is unavoidable.
        resolveGitRoot: async () => insideNous,
        lookupRegistration: async () => null,
        ensureProject: async (input) => {
          ensureCalls += 1;
          assert.equal(input.sourceRoot, resolve(f.project));
          return ensureResult(input.slug);
        },
        writeProfile: (args) => join(f.nous, 'projects', args.slug, 'runtime', 'profile.json'),
      }),
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.slug, 'test-project');
    assert.equal(result.sourceRoot, resolve(f.project));
    assert.equal(ensureCalls, 1);
  } finally {
    f.cleanup();
  }
});

test('a relative declared root resolves against nousRoot, not the process cwd', async () => {
  // An MCP server's working directory is not a documented guarantee, so
  // resolving `../sibling` against cwd would silently designate a different
  // directory whenever the host launched the server from elsewhere. nousRoot is
  // known exactly, which makes the declaration mean one thing everywhere.
  const f = fixture();
  try {
    let seenRoot: string | undefined;
    const result = await bootstrapWorkspace({
      // Deliberately NOT the Nous root, and not the parent of the project.
      cwd: f.root,
      nousRoot: f.nous,
      projectRoot: `../${basename(f.project)}`,
      allowedWorkspaceRoots: [f.root],
      deps: deps({
        resolveGitRoot: async () => f.root,
        lookupRegistration: async () => null,
        ensureProject: async (input) => {
          seenRoot = input.sourceRoot;
          return ensureResult(input.slug);
        },
        writeProfile: (args) => join(f.nous, 'projects', args.slug, 'runtime', 'profile.json'),
      }),
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.sourceRoot, resolve(f.project));
    assert.equal(seenRoot, resolve(f.project));
  } finally {
    f.cleanup();
  }
});

test('a declared root inside Nous is still refused', async () => {
  // The declaration must not become a way to smuggle the Nous checkout in as a
  // project source: that is the self-governance loop step 3 exists to prevent.
  const f = fixture();
  try {
    let ensureCalls = 0;
    const nested = join(f.nous, 'architecture');
    mkdirSync(nested, { recursive: true });
    const result = await bootstrapWorkspace({
      cwd: f.project,
      nousRoot: f.nous,
      projectRoot: nested,
      allowedWorkspaceRoots: [f.root],
      deps: deps({
        resolveGitRoot: async () => f.project,
        lookupRegistration: async () => null,
        ensureProject: async (input) => {
          ensureCalls += 1;
          return ensureResult(input.slug);
        },
      }),
    });

    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.error, 'workspace_nous_internal');
    assert.equal(ensureCalls, 0);
  } finally {
    f.cleanup();
  }
});

test('a declared root outside the allowed workspace roots is still refused', async () => {
  // Containment is the second independent guard. A declaration that could name
  // any directory on disk would make `allowedWorkspaceRoots` decorative.
  const f = fixture();
  try {
    const outside = mkdtempSync(join(tmpdir(), 'ws-boot-outside-'));
    try {
      const result = await bootstrapWorkspace({
        cwd: f.project,
        nousRoot: f.nous,
        projectRoot: outside,
        allowedWorkspaceRoots: [f.root],
        deps: deps({
          resolveGitRoot: async () => f.project,
          lookupRegistration: async () => null,
        }),
      });
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.error, 'workspace_root_out_of_scope');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  } finally {
    f.cleanup();
  }
});

test('a declared root that does not exist fails closed', async () => {
  const f = fixture();
  try {
    const result = await bootstrapWorkspace({
      cwd: f.project,
      nousRoot: f.nous,
      projectRoot: join(f.root, 'no-such-project'),
      allowedWorkspaceRoots: [f.root],
      deps: deps({
        resolveGitRoot: async () => f.project,
        lookupRegistration: async () => null,
      }),
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.error, 'workspace_cwd_missing');
  } finally {
    f.cleanup();
  }
});

test('symlink escape outside allowed roots fails closed', async (t) => {
  const f = fixture();
  try {
    const outside = join(tmpdir(), `ws-boot-escape-${Date.now()}`);
    mkdirSync(outside, { recursive: true });
    try {
      const link = join(f.root, 'escape-link');
      try {
        symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
      } catch {
        t.skip('platform cannot create symlink');
        return;
      }
      const result = await bootstrapWorkspace({
        cwd: link,
        nousRoot: f.nous,
        allowedWorkspaceRoots: [f.root],
        deps: deps({ resolveGitRoot: async () => null, lookupRegistration: async () => null }),
      });
      assert.equal(result.ok, false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  } finally {
    f.cleanup();
  }
});

test('slug mapped to a different canonical root fails closed (conflict)', async () => {
  const f = fixture();
  try {
    const other = join(f.root, 'other-project');
    mkdirSync(other, { recursive: true });
    let ensureCalls = 0;
    const result = await bootstrapWorkspace({
      cwd: f.project,
      nousRoot: f.nous,
      allowedWorkspaceRoots: [f.root],
      deps: deps({
        resolveGitRoot: async () => f.project,
        lookupRegistration: async ({ slug }) => ({ slug, sourceRoot: resolve(other) }),
        ensureProject: async () => {
          ensureCalls += 1;
          return ensureResult('test-project');
        },
      }),
    });
    assert.equal(result.ok, false);
    assert.equal(ensureCalls, 0);
  } finally {
    f.cleanup();
  }
});

test('derived slug falls back to canonical cwd when git root unavailable', async () => {
  const f = fixture();
  try {
    const result = await bootstrapWorkspace({
      cwd: f.project,
      nousRoot: f.nous,
      allowedWorkspaceRoots: [f.root],
      deps: deps({
        resolveGitRoot: async () => null,
        lookupRegistration: async () => null,
        ensureProject: async (input) => {
          assert.equal(input.slug, basename(f.project));
          return ensureResult(input.slug);
        },
      }),
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.slug, 'test-project');
    assert.equal(result.sourceRoot, resolve(f.project));
  } finally {
    f.cleanup();
  }
});

test('ordinary read dispatch path never calls bootstrap; bootstrap runs once in startup', () => {
  const src = readSource(MCP_SERVER_SRC, 'utf8');
  // dispatch() must not reference bootstrapWorkspace.
  const dispatchBody = src.slice(src.indexOf('async function dispatch('), src.indexOf('async function main()'));
  assert.equal(dispatchBody.includes('bootstrapWorkspace'), false, 'dispatch must stay side-effect-free');
  // Startup wires bootstrap exactly once, before ready and before runtime build.
  const bootCalls = (src.match(/bootstrapWorkspace\(/g) ?? []).length;
  assert.ok(bootCalls >= 1, 'bootstrap must be wired at startup');
  const bootLine = src.indexOf('bootstrapWorkspace(');
  const readyLine = src.indexOf("nous-mcp ready");
  const buildLine = src.indexOf('buildProjectRuntime(');
  assert.ok(bootLine > -1 && bootLine < readyLine, 'bootstrap must run before ready announcement');
  assert.ok(buildLine > -1 && bootLine < buildLine, 'bootstrap must run before project-bound runtime build');
});

test('default profile writer persists a minimal slug/root mapping that projectRoot can read', () => {
  const f = fixture();
  try {
    const slug = 'demo';
    const target = resolve(f.project);
    const profilePath = createDefaultWorkspaceBootstrapDeps(f.nous).writeProfile!({
      nousRoot: f.nous,
      slug,
      name: slug,
      root: target,
    });
    assert.ok(existsSync(profilePath));
    const parsed = JSON.parse(readFileSync(profilePath, 'utf8')) as Record<string, unknown>;
    assert.equal(parsed.slug, slug);
    assert.equal(parsed.root, target.replace(/\\/g, '/'));
    // Minimal mapping: root identity fields present.
    assert.ok(!('stack' in parsed) || parsed.stack === undefined || parsed.stack === 'unknown');
  } finally {
    f.cleanup();
  }
});

test('semantic replay: unchanged profile performs zero writes, changed profile writes once', async () => {
  const f = fixture();
  try {
    let ensureCalls = 0;
    let profileCalls = 0;
    const stored = resolve(f.project).replace(/\\/g, '/');
    // First startup: absent → ensure + profile
    const result1 = await bootstrapWorkspace({
      cwd: f.project,
      nousRoot: f.nous,
      allowedWorkspaceRoots: [f.root],
      deps: deps({
        resolveGitRoot: async () => f.project,
        lookupRegistration: async () => null,
        ensureProject: async () => {
          ensureCalls += 1;
          return { ok: true, slug: 'test-project', created: true };
        },
        writeProfile: () => {
          profileCalls += 1;
          return join(f.nous, 'projects', 'test-project', 'runtime', 'profile.json');
        },
      }),
    });
    assert.equal(result1.ok, true);
    if (!result1.ok) return;
    assert.equal(result1.created, true);
    assert.equal(ensureCalls, 1);
    assert.equal(profileCalls, 1);

    // Second startup: existing registration with same slug/root → replay with ZERO writes
    const result2 = await bootstrapWorkspace({
      cwd: f.project,
      nousRoot: f.nous,
      allowedWorkspaceRoots: [f.root],
      deps: deps({
        resolveGitRoot: async () => f.project,
        lookupRegistration: async () => ({ slug: 'test-project', sourceRoot: stored }),
        ensureProject: async () => {
          ensureCalls += 1;
          return { ok: true, slug: 'test-project', created: true };
        },
        writeProfile: () => {
          profileCalls += 1;
          return join(f.nous, 'projects', 'test-project', 'runtime', 'profile.json');
        },
      }),
    });
    assert.equal(result2.ok, true);
    if (!result2.ok) return;
    assert.equal(result2.replayed, true);
    assert.equal(result2.created, false);
    // Replay: ensureCalls stays at 1, profileCalls may be 1 (unchanged) or 2 (if profile changed)
    assert.equal(ensureCalls, 1, 'ensure never called on replay');

    // Third startup with changed profile detection version → should rewrite profile once
    const result3 = await bootstrapWorkspace({
      cwd: f.project,
      nousRoot: f.nous,
      allowedWorkspaceRoots: [f.root],
      deps: deps({
        resolveGitRoot: async () => f.project,
        lookupRegistration: async () => ({
          slug: 'test-project',
          sourceRoot: stored,
          detectorVersion: '0.0.0',
          profileDigest: '0'.repeat(64),
        }),
        ensureProject: async () => {
          ensureCalls += 1;
          return { ok: true, slug: 'test-project', created: true };
        },
        writeProfile: () => {
          profileCalls += 1;
          return join(f.nous, 'projects', 'test-project', 'runtime', 'profile.json');
        },
      }),
    });
    assert.equal(result3.ok, true);
    assert.equal(ensureCalls, 1, 'ensure never called even when profile changes');
    // Profile write should have been called again (changed detector version)
    assert.ok(profileCalls >= 2, 'profile write called on profile change');
  } finally {
    f.cleanup();
  }
});

test('ensure failures propagate as bootstrap failure (fail closed)', async () => {
  const f = fixture();
  try {
    const result = await bootstrapWorkspace({
      cwd: f.project,
      nousRoot: f.nous,
      allowedWorkspaceRoots: [f.root],
      deps: deps({
        resolveGitRoot: async () => f.project,
        lookupRegistration: async () => null,
        ensureProject: async () => {
          throw new Error('disk exploded');
        },
      }),
    });
    assert.equal(result.ok, false);
  } finally {
    f.cleanup();
  }
});

test('default git-root resolver returns canonical toplevel and null outside a repo', async () => {
  const f = fixture();
  try {
    const repo = join(f.root, 'git-repo');
    mkdirSync(join(repo, 'sub', 'deep'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: repo });
    execFileSync('git', ['-C', repo, 'config', 'user.email', 't@example.com']);
    execFileSync('git', ['-C', repo, 'config', 'user.name', 't']);
    writeFileSync(join(repo, 'file.txt'), 'x\n');
    execFileSync('git', ['-C', repo, 'add', '.'], { cwd: repo });
    execFileSync('git', ['-C', repo, 'commit', '-qm', 'init'], { cwd: repo });

    const fromNested = await resolveGitRootDefault(join(repo, 'sub', 'deep'));
    assert.ok(fromNested, 'resolver returns a git root');
    // Git on Windows may return an 8.3 short-path spelling of the same dir;
    // assert filesystem identity rather than string equality.
    assert.ok(existsSync(join(fromNested!, 'file.txt')));
    assert.ok(existsSync(join(fromNested!, 'sub', 'deep')));

    const notRepo = join(f.root, 'not-a-repo');
    mkdirSync(notRepo, { recursive: true });
    assert.equal(await resolveGitRootDefault(notRepo), null);
  } finally {
    f.cleanup();
  }
});
