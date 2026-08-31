import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  loadOrientationManifest,
  validateOrientationManifest,
  formatOrientationContext,
  parseOrientationCliArgs,
  runSessionStartOrientationCli,
  ORIENTATION_KNOWLEDGE_SUMMARY_KEYS,
  ORIENTATION_KNOWLEDGE_ATTENTION_STATES,
  ORIENTATION_KNOWLEDGE_TRUNCATION_REASONS,
  ORIENTATION_KNOWLEDGE_CONTRACT,
  type OrientationKnowledgeSummary,
  type OrientationManifest,
} from '../session-start-orientation.js';
import {
  OVERVIEW_ANSWER_CEILING,
  OVERVIEW_BODY_MAX_BYTES,
} from '../../lifecycle/orientation-projection-worker.js';

function sha256(content: string | Buffer): string {
  return 'sha256:' + createHash('sha256').update(content).digest('hex');
}

function makeValidManifest(opts: Partial<OrientationManifest> = {}): OrientationManifest {
  const md = '# Orientation\n\nState: active\nNext safe action: test';
  const rawJsonDigest = 'sha256:' + 'a'.repeat(64);
  const mdDigest = sha256(Buffer.from(md, 'utf8'));

  const projectId = opts.projectId ?? 'p-123';

  return {
    schemaVersion: 'nous-orientation/v1',
    owner: 'nous:orientation-projection-worker',
    projectId,
    projectSlug: 'hermes',
    authorityGeneration: 1,
    checkpointSha: '0123456789abcdef0123456789abcdef01234567',
    state: 'active',
    activeLane: 'lane-1',
    blockerCodes: ['BL-01'],
    nextSafeAction: 'run test',
    mutationAllowed: true,
    evidencePointers: ['nous://evidence/1'],
    inputDigest: rawJsonDigest,
    markdownDigest: mdDigest,
    generatedAt: new Date().toISOString(),
    // The bounded knowledge overview summary is part of the manifest contract.
    // A fixture that omitted it would be asserting against a manifest the
    // producer can no longer write.
    knowledgeOverview: makeValidKnowledgeSummary(),
    // The compiled mandatory orientation is equally part of the contract, and
    // equally required to be PRESENT. `null` is the honest default here: these
    // fixtures describe a deployment whose K5 lane is switched off.
    mandatoryOrientation: null,
    ...opts,
  };
}

/**
 * A bounded knowledge overview summary in the exact shape the orientation
 * projection worker publishes: counts, one attention word, and a digest.
 * Deliberately carries no record identity, statement, label, or key.
 */
function makeValidKnowledgeSummary(
  overrides: Partial<OrientationKnowledgeSummary> = {},
): OrientationKnowledgeSummary {
  return {
    contractVersion: 'knowledge_overview/v2',
    attention: 'review',
    consideredCount: 4,
    authoritativeCount: 3,
    degradedCount: 1,
    truncated: false,
    truncationReason: null,
    listingTruncated: false,
    overviewDigest: 'sha256:' + 'c'.repeat(64),
    ...overrides,
  };
}

function withTempNousDir(fn: (dir: string) => void) {
  const testDir = join(tmpdir(), `nous-test-orient-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(testDir, { recursive: true });
  try {
    fn(testDir);
  } finally {
    rmSync(testDir, { recursive: true, force: true });
  }
}

test('valid manifest and markdown return camelCase SessionStart hook payload', () => {
  withTempNousDir((testDir) => {
    const viewsDir = join(testDir, 'projects', 'hermes', 'views', 'orientation');
    mkdirSync(viewsDir, { recursive: true });

    const mdContent = '# Current Orientation\n\n- Active: true';
    const mdDigest = sha256(Buffer.from(mdContent, 'utf8'));
    const manifest = makeValidManifest({
      markdownDigest: mdDigest,
      projectId: 'hermes-proj',
      projectSlug: 'hermes',
    });

    writeFileSync(join(viewsDir, 'current.json'), JSON.stringify(manifest), 'utf8');
    writeFileSync(join(viewsDir, 'current.md'), mdContent, 'utf8');

    const result = loadOrientationManifest({
      nousRoot: testDir,
      projectSlug: 'hermes',
      projectId: 'hermes-proj',
    });

    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.manifest.projectSlug, 'hermes');
      assert.equal(result.markdown, mdContent);
      const formatted = formatOrientationContext(result);
      assert.deepEqual(formatted, {
        hookSpecificOutput: {
          hookEventName: 'SessionStart',
          additionalContext: mdContent,
        },
      });
    }
  });
});

test('missing manifest or markdown fails with missing reason and safe fallback context', () => {
  withTempNousDir((testDir) => {
    const result = loadOrientationManifest({
      nousRoot: testDir,
      projectSlug: 'hermes',
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, 'missing');
      const formatted = formatOrientationContext(result);
      assert.deepEqual(formatted, {
        hookSpecificOutput: {
          hookEventName: 'SessionStart',
          additionalContext: 'orientation_missing: mutation authority not established, inspect live repository/lifecycle authority before mutation;',
        },
      });
    }
  });
});

test('stale manifest (>24h) and future skew (>5m) are rejected safely', () => {
  const now = 1_700_000_000_000;

  // Stale by 25h
  const staleManifest = makeValidManifest({
    generatedAt: new Date(now - 25 * 60 * 60 * 1000).toISOString(),
  });
  const staleRes = validateOrientationManifest(staleManifest, 'hermes', undefined, now);
  assert.equal(staleRes.ok, false);
  if (!staleRes.ok) {
    assert.equal(staleRes.reason, 'stale');
  }

  // Future skew by 6m
  const futureManifest = makeValidManifest({
    generatedAt: new Date(now + 6 * 60 * 1000).toISOString(),
  });
  const futureRes = validateOrientationManifest(futureManifest, 'hermes', undefined, now);
  assert.equal(futureRes.ok, false);
  if (!futureRes.ok) {
    assert.equal(futureRes.reason, 'future_skew');
  }

  // Permitted future skew by 3m
  const okFutureManifest = makeValidManifest({
    generatedAt: new Date(now + 3 * 60 * 1000).toISOString(),
  });
  const okFutureRes = validateOrientationManifest(okFutureManifest, 'hermes', undefined, now);
  assert.equal(okFutureRes.ok, true);
});

test('corrupt JSON or digest mismatch fails with safe reason', () => {
  withTempNousDir((testDir) => {
    const viewsDir = join(testDir, 'projects', 'hermes', 'views', 'orientation');
    mkdirSync(viewsDir, { recursive: true });

    // Corrupt JSON
    writeFileSync(join(viewsDir, 'current.json'), '{ not valid json', 'utf8');
    writeFileSync(join(viewsDir, 'current.md'), 'test', 'utf8');

    const corruptRes = loadOrientationManifest({ nousRoot: testDir, projectSlug: 'hermes' });
    assert.equal(corruptRes.ok, false);
    if (!corruptRes.ok) assert.equal(corruptRes.reason, 'corrupt');

    // Digest mismatch
    const manifest = makeValidManifest({
      markdownDigest: 'sha256:' + 'f'.repeat(64),
    });
    writeFileSync(join(viewsDir, 'current.json'), JSON.stringify(manifest), 'utf8');
    writeFileSync(join(viewsDir, 'current.md'), 'some different content', 'utf8');

    const mismatchRes = loadOrientationManifest({ nousRoot: testDir, projectSlug: 'hermes' });
    assert.equal(mismatchRes.ok, false);
    if (!mismatchRes.ok) assert.equal(mismatchRes.reason, 'digest_mismatch');
  });
});

test('projectSlug or projectId mismatch fails with project_mismatch', () => {
  withTempNousDir((testDir) => {
    const viewsDir = join(testDir, 'projects', 'hermes', 'views', 'orientation');
    mkdirSync(viewsDir, { recursive: true });

    const mdContent = 'ok';
    const manifest = makeValidManifest({
      markdownDigest: sha256(Buffer.from(mdContent, 'utf8')),
      projectSlug: 'other-proj',
      projectId: 'p-123',
    });
    writeFileSync(join(viewsDir, 'current.json'), JSON.stringify(manifest), 'utf8');
    writeFileSync(join(viewsDir, 'current.md'), mdContent, 'utf8');

    const slugRes = loadOrientationManifest({ nousRoot: testDir, projectSlug: 'hermes' });
    assert.equal(slugRes.ok, false);
    if (!slugRes.ok) assert.equal(slugRes.reason, 'project_mismatch');

    // Matching slug, mismatched projectId
    manifest.projectSlug = 'hermes';
    writeFileSync(join(viewsDir, 'current.json'), JSON.stringify(manifest), 'utf8');

    const idRes = loadOrientationManifest({
      nousRoot: testDir,
      projectSlug: 'hermes',
      projectId: 'expected-id',
    });
    assert.equal(idRes.ok, false);
    if (!idRes.ok) assert.equal(idRes.reason, 'project_mismatch');
  });
});

test('oversize json (>64KiB) or markdown (>10,000 bytes) fails with oversize and never emits partial projection', () => {
  withTempNousDir((testDir) => {
    const viewsDir = join(testDir, 'projects', 'hermes', 'views', 'orientation');
    mkdirSync(viewsDir, { recursive: true });

    // Oversize JSON
    const bigPad = 'x'.repeat(65 * 1024);
    writeFileSync(join(viewsDir, 'current.json'), `{"pad":"${bigPad}"}`, 'utf8');
    writeFileSync(join(viewsDir, 'current.md'), 'test', 'utf8');

    const bigJsonRes = loadOrientationManifest({ nousRoot: testDir, projectSlug: 'hermes' });
    assert.equal(bigJsonRes.ok, false);
    if (!bigJsonRes.ok) assert.equal(bigJsonRes.reason, 'oversize');

    // Oversize MD by bytes (> 10,000 bytes)
    const bigMd = 'y'.repeat(10_001);
    const manifest = makeValidManifest({
      markdownDigest: sha256(Buffer.from(bigMd, 'utf8')),
    });
    writeFileSync(join(viewsDir, 'current.json'), JSON.stringify(manifest), 'utf8');
    writeFileSync(join(viewsDir, 'current.md'), bigMd, 'utf8');

    const bigMdRes = loadOrientationManifest({ nousRoot: testDir, projectSlug: 'hermes' });
    assert.equal(bigMdRes.ok, false);
    if (!bigMdRes.ok) {
      assert.equal(bigMdRes.reason, 'oversize');
      const formatted = formatOrientationContext(bigMdRes);
      assert.equal(
        formatted.hookSpecificOutput?.additionalContext,
        'orientation_oversize: mutation authority not established, inspect live repository/lifecycle authority before mutation;',
      );
    }
  });
});

test('oversize markdown > 10,000 chars (e.g. multibyte 10,001 chars) fails closed without slicing', () => {
  withTempNousDir((testDir) => {
    const viewsDir = join(testDir, 'projects', 'hermes', 'views', 'orientation');
    mkdirSync(viewsDir, { recursive: true });

    // 10,001 single-byte characters
    const chars10001 = 'a'.repeat(10_001);
    const manifest = makeValidManifest({
      markdownDigest: sha256(Buffer.from(chars10001, 'utf8')),
    });
    writeFileSync(join(viewsDir, 'current.json'), JSON.stringify(manifest), 'utf8');
    writeFileSync(join(viewsDir, 'current.md'), chars10001, 'utf8');

    const res = loadOrientationManifest({ nousRoot: testDir, projectSlug: 'hermes' });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.reason, 'oversize');
      const formatted = formatOrientationContext(res);
      assert.equal(
        formatted.hookSpecificOutput?.additionalContext,
        'orientation_oversize: mutation authority not established, inspect live repository/lifecycle authority before mutation;',
      );
    }
  });
});

test('symlink/junction escape on orientation directory or files is rejected', () => {
  withTempNousDir((testDir) => {
    const outsideDir = join(tmpdir(), `nous-outside-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(outsideDir, { recursive: true });

    const mdContent = '# Outside Orientation';
    const manifest = makeValidManifest({
      markdownDigest: sha256(Buffer.from(mdContent, 'utf8')),
      projectSlug: 'hermes',
    });
    writeFileSync(join(outsideDir, 'current.json'), JSON.stringify(manifest), 'utf8');
    writeFileSync(join(outsideDir, 'current.md'), mdContent, 'utf8');

    const viewsDirParent = join(testDir, 'projects', 'hermes', 'views');
    mkdirSync(viewsDirParent, { recursive: true });
    const orientationLink = join(viewsDirParent, 'orientation');

    try {
      symlinkSync(outsideDir, orientationLink, 'junction');
      const res = loadOrientationManifest({ nousRoot: testDir, projectSlug: 'hermes' });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.reason, 'symlink_escape');
      }
    } catch (e: any) {
      // If OS permissions prevent symlink creation in unprivileged environment, test passes trivially
      if (e.code !== 'EPERM') throw e;
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});

test('symlink/junction escape on projectBase (projects/<slug>) is rejected', () => {
  withTempNousDir((testDir) => {
    const outsideProjectDir = join(tmpdir(), `nous-proj-outside-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const outsideViewsDir = join(outsideProjectDir, 'views', 'orientation');
    mkdirSync(outsideViewsDir, { recursive: true });

    const mdContent = '# Project Junction Escape';
    const manifest = makeValidManifest({
      markdownDigest: sha256(Buffer.from(mdContent, 'utf8')),
      projectSlug: 'hermes',
    });
    writeFileSync(join(outsideViewsDir, 'current.json'), JSON.stringify(manifest), 'utf8');
    writeFileSync(join(outsideViewsDir, 'current.md'), mdContent, 'utf8');

    const projectsDir = join(testDir, 'projects');
    mkdirSync(projectsDir, { recursive: true });
    const projectLink = join(projectsDir, 'hermes');

    try {
      symlinkSync(outsideProjectDir, projectLink, 'junction');
      const res = loadOrientationManifest({ nousRoot: testDir, projectSlug: 'hermes' });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.reason, 'symlink_escape');
      }
    } catch (e: any) {
      if (e.code !== 'EPERM') throw e;
    } finally {
      rmSync(outsideProjectDir, { recursive: true, force: true });
    }
  });
});

test('manifest validator enforces bounded contract fields', () => {
  // activeLane invalid ID_RE
  const invalidLane = makeValidManifest({ activeLane: 'lane with spaces' });
  const laneRes = validateOrientationManifest(invalidLane, 'hermes');
  assert.equal(laneRes.ok, false);
  if (!laneRes.ok) assert.equal(laneRes.reason, 'invalid_schema');

  // blockerCodes > 32
  const tooManyBlockers = makeValidManifest({
    blockerCodes: Array.from({ length: 33 }, (_, i) => `B-${i}`),
  });
  const blockerRes = validateOrientationManifest(tooManyBlockers, 'hermes');
  assert.equal(blockerRes.ok, false);
  if (!blockerRes.ok) assert.equal(blockerRes.reason, 'invalid_schema');

  // blockerCode invalid ID_RE
  const badBlocker = makeValidManifest({ blockerCodes: ['invalid blocker!'] });
  const badBlockerRes = validateOrientationManifest(badBlocker, 'hermes');
  assert.equal(badBlockerRes.ok, false);
  if (!badBlockerRes.ok) assert.equal(badBlockerRes.reason, 'invalid_schema');

  // evidencePointers > 32
  const tooManyEvidence = makeValidManifest({
    evidencePointers: Array.from({ length: 33 }, (_, i) => `nous://evidence/${i}`),
  });
  const evRes = validateOrientationManifest(tooManyEvidence, 'hermes');
  assert.equal(evRes.ok, false);
  if (!evRes.ok) assert.equal(evRes.reason, 'invalid_schema');

  // nextSafeAction empty or > 500 chars
  const emptyAction = makeValidManifest({ nextSafeAction: '   ' });
  const emptyRes = validateOrientationManifest(emptyAction, 'hermes');
  assert.equal(emptyRes.ok, false);
  if (!emptyRes.ok) assert.equal(emptyRes.reason, 'invalid_schema');

  const longAction = makeValidManifest({ nextSafeAction: 'a'.repeat(501) });
  const longRes = validateOrientationManifest(longAction, 'hermes');
  assert.equal(longRes.ok, false);
  if (!longRes.ok) assert.equal(longRes.reason, 'invalid_schema');

  // projectId invalid ID_RE
  const badId = makeValidManifest({ projectId: 'bad id / with / slashes' });
  const badIdRes = validateOrientationManifest(badId, 'hermes');
  assert.equal(badIdRes.ok, false);
  if (!badIdRes.ok) assert.equal(badIdRes.reason, 'invalid_schema');
});

test('secret-like markdown is rejected or redacted without echo', () => {
  withTempNousDir((testDir) => {
    const viewsDir = join(testDir, 'projects', 'hermes', 'views', 'orientation');
    mkdirSync(viewsDir, { recursive: true });

    const secretMd = 'My api_key is sk-ant-api03-abcdefghijklmnop123456789';
    const manifest = makeValidManifest({
      markdownDigest: sha256(Buffer.from(secretMd, 'utf8')),
    });
    writeFileSync(join(viewsDir, 'current.json'), JSON.stringify(manifest), 'utf8');
    writeFileSync(join(viewsDir, 'current.md'), secretMd, 'utf8');

    const res = loadOrientationManifest({ nousRoot: testDir, projectSlug: 'hermes' });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.reason, 'secret_detected');
      const formatted = formatOrientationContext(res);
      assert.ok(!formatted.hookSpecificOutput?.additionalContext.includes('sk-ant-api03'));
      assert.equal(
        formatted.hookSpecificOutput?.additionalContext,
        'orientation_secret_detected: mutation authority not established, inspect live repository/lifecycle authority before mutation;',
      );
    }
  });
});

test('parseOrientationCliArgs supports fixed argv and env fallback, rejecting malformed args', () => {
  // Trusted argv
  const res1 = parseOrientationCliArgs(['--nous-root', '/tmp/nous', '--project-slug', 'hermes', '--project-id', 'p1']);
  assert.equal(res1.ok, true);
  if (res1.ok) {
    assert.equal(res1.options.projectSlug, 'hermes');
    assert.equal(res1.options.projectId, 'p1');
  }

  // Env fallback
  const res2 = parseOrientationCliArgs([], {
    NOUS_ROOT: '/tmp/nous',
    NOUS_PROJECT_SLUG: 'hermes',
    NOUS_PROJECT_ID: 'p1',
  });
  assert.equal(res2.ok, true);
  if (res2.ok) {
    assert.equal(res2.options.projectSlug, 'hermes');
    assert.equal(res2.options.projectId, 'p1');
  }

  // Unknown args
  const res3 = parseOrientationCliArgs(['--unknown-flag', 'value']);
  assert.equal(res3.ok, false);
  if (!res3.ok) assert.equal(res3.reason, 'unknown_argument');

  // Missing flag value
  const res4 = parseOrientationCliArgs(['--nous-root']);
  assert.equal(res4.ok, false);
  if (!res4.ok) assert.equal(res4.reason, 'missing_flag_value');
});

test('CLI: non-orientation hook emits empty string and exit 0', () => {
  const nonSessionInput = JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Edit' });
  const res = runSessionStartOrientationCli(nonSessionInput, ['--nous-root', '/tmp', '--project-slug', 'hermes']);
  assert.equal(res.exitCode, 0);
  assert.equal(res.stdout, '');
  assert.equal(res.stderr, '');
});

test('CLI: UserPromptSubmit injects the precomputed bounded orientation without retaining the prompt', () => {
  withTempNousDir((testDir) => {
    const viewsDir = join(testDir, 'projects', 'hermes', 'views', 'orientation');
    mkdirSync(viewsDir, { recursive: true });

    const mdContent = '# Prompt orientation\n\nNext safe action: continue';
    const manifest = makeValidManifest({
      markdownDigest: sha256(Buffer.from(mdContent, 'utf8')),
      projectSlug: 'hermes',
    });
    writeFileSync(join(viewsDir, 'current.json'), JSON.stringify(manifest), 'utf8');
    writeFileSync(join(viewsDir, 'current.md'), mdContent, 'utf8');

    const privatePrompt = 'PRIVATE_PROMPT_MUST_NOT_BE_RETAINED';
    const input = JSON.stringify({
      hook_event_name: 'UserPromptSubmit',
      session_id: 's1',
      prompt: privatePrompt,
    });
    const res = runSessionStartOrientationCli(
      input,
      ['--nous-root', testDir, '--project-slug', 'hermes'],
    );

    assert.equal(res.exitCode, 0);
    assert.deepEqual(JSON.parse(res.stdout), {
      hookSpecificOutput: {
        hookEventName: 'UserPromptSubmit',
        additionalContext: mdContent,
      },
    });
    assert.doesNotMatch(res.stdout, new RegExp(privatePrompt));
  });
});

test('CLI: UserPromptSubmit arg failure preserves the firing hook event in safe fallback', () => {
  const input = JSON.stringify({
    hook_event_name: 'UserPromptSubmit',
    session_id: 's1',
    prompt: 'PRIVATE_PROMPT_MUST_NOT_BE_RETAINED',
  });
  const res = runSessionStartOrientationCli(input, ['--unknown']);
  assert.equal(res.exitCode, 0);
  assert.deepEqual(JSON.parse(res.stdout), {
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext:
        'orientation_unknown_argument: mutation authority not established, inspect live repository/lifecycle authority before mutation;',
    },
  });
  assert.doesNotMatch(res.stdout, /PRIVATE_PROMPT_MUST_NOT_BE_RETAINED/);
});

test('CLI: malformed stdin emits safe fallback SessionStart context with exit 0', () => {
  const res = runSessionStartOrientationCli('invalid json', ['--nous-root', '/tmp', '--project-slug', 'hermes']);
  assert.equal(res.exitCode, 0);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.hookSpecificOutput?.hookEventName, 'SessionStart');
  assert.equal(
    parsed.hookSpecificOutput?.additionalContext,
    'orientation_invalid_stdin: mutation authority not established, inspect live repository/lifecycle authority before mutation;',
  );
});

test('CLI: SessionStart with missing projection emits safe fallback with exit 0', () => {
  withTempNousDir((testDir) => {
    const sessionStartInput = JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's1' });
    const res = runSessionStartOrientationCli(sessionStartInput, ['--nous-root', testDir, '--project-slug', 'hermes']);
    assert.equal(res.exitCode, 0);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.hookSpecificOutput?.hookEventName, 'SessionStart');
    assert.equal(
      parsed.hookSpecificOutput?.additionalContext,
      'orientation_missing: mutation authority not established, inspect live repository/lifecycle authority before mutation;',
    );
  });
});

test('CLI: SessionStart with valid projection emits camelCase hook payload with markdown', () => {
  withTempNousDir((testDir) => {
    const viewsDir = join(testDir, 'projects', 'hermes', 'views', 'orientation');
    mkdirSync(viewsDir, { recursive: true });

    const mdContent = '# Ready to work\n\nActive lane: dev';
    const manifest = makeValidManifest({
      markdownDigest: sha256(Buffer.from(mdContent, 'utf8')),
      projectSlug: 'hermes',
    });
    writeFileSync(join(viewsDir, 'current.json'), JSON.stringify(manifest), 'utf8');
    writeFileSync(join(viewsDir, 'current.md'), mdContent, 'utf8');

    const sessionStartInput = JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's1' });
    const res = runSessionStartOrientationCli(sessionStartInput, ['--nous-root', testDir, '--project-slug', 'hermes']);
    assert.equal(res.exitCode, 0);
    const parsed = JSON.parse(res.stdout);
    assert.deepEqual(parsed, {
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: mdContent,
      },
    });
  });
});


// ---------------------------------------------------------------------------
// K4 — the SessionStart hook delivers a PRECOMPUTED bounded knowledge overview.
//
// NOUS_DEFINITION_OF_DONE.md K4 requires startup delivery to inject "only a
// precomputed bounded orientation projection" performing "no evidence scan,
// Graphify build, distillation, or model call". These tests hold the delivery
// side to that: the summary is read, bounds-checked, and either delivered as
// already-published bytes or replaced wholesale by the safe fallback.
// ---------------------------------------------------------------------------

test('the hook accepts a bounded knowledge overview summary and delivers the published markdown verbatim', () => {
  withTempNousDir((testDir) => {
    const viewsDir = join(testDir, 'projects', 'hermes', 'views', 'orientation');
    mkdirSync(viewsDir, { recursive: true });

    const mdContent = [
      '# Current Orientation',
      '',
      '## Project Knowledge Overview',
      '',
      '- Attention: review',
      '- Considered records: 4',
      '',
    ].join('\n');
    const manifest = makeValidManifest({
      markdownDigest: sha256(Buffer.from(mdContent, 'utf8')),
      projectId: 'hermes-proj',
      projectSlug: 'hermes',
      knowledgeOverview: makeValidKnowledgeSummary(),
    });

    writeFileSync(join(viewsDir, 'current.json'), JSON.stringify(manifest), 'utf8');
    writeFileSync(join(viewsDir, 'current.md'), mdContent, 'utf8');

    const result = loadOrientationManifest({
      nousRoot: testDir,
      projectSlug: 'hermes',
      projectId: 'hermes-proj',
    });

    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.manifest.knowledgeOverview?.attention, 'review');
      assert.equal(result.manifest.knowledgeOverview?.consideredCount, 4);
      // The hook delivers the bytes the worker published. It does not render,
      // summarize, or re-derive anything of its own.
      assert.equal(result.markdown, mdContent);
      assert.deepEqual(formatOrientationContext(result), {
        hookSpecificOutput: {
          hookEventName: 'SessionStart',
          additionalContext: mdContent,
        },
      });
    }
  });
});

test('a still-fresh v1 summary remains deliverable during the v2 republish window', () => {
  const manifest = makeValidManifest({
    knowledgeOverview: makeValidKnowledgeSummary({ contractVersion: 'knowledge_overview/v1' as never }),
  });
  const result = validateOrientationManifest(manifest, 'hermes');
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.manifest.knowledgeOverview?.contractVersion, 'knowledge_overview/v1');
    assert.equal(result.manifest.knowledgeOverview?.consideredCount, 4);
  }
});

test('an explicitly null knowledge overview is valid; an absent one is not', () => {
  const none = makeValidManifest({ knowledgeOverview: null });
  const nullRes = validateOrientationManifest(none, 'hermes');
  assert.equal(nullRes.ok, true);

  // Absent is refused rather than read as null: "no overview was projected" and
  // "the field was stripped" are different facts, and a consumer that cannot
  // tell them apart is being told the calmer of the two.
  const absent: any = makeValidManifest();
  delete absent.knowledgeOverview;
  const absentRes = validateOrientationManifest(absent, 'hermes');
  assert.equal(absentRes.ok, false);
  if (!absentRes.ok) assert.equal(absentRes.reason, 'invalid_schema');
});

test('the hook accepts a TEXT lifecycle project id without a durable knowledge UUID in the delivered summary', () => {
  const manifest = makeValidManifest({
    projectId: 'life-1',
    knowledgeOverview: makeValidKnowledgeSummary(),
  });
  const res = validateOrientationManifest(manifest, 'hermes');
  assert.equal(res.ok, true);
  if (res.ok) {
    // The scheduled worker validated the private UUID binding before publication.
    // SessionStart stays DB-free and receives only counts/digest — never either
    // the lifecycle TEXT key or the durable knowledge UUID inside the summary.
    assert.equal(Object.hasOwn(res.manifest.knowledgeOverview!, 'projectId'), false);
  }
});

test('a knowledge overview carrying any raw project identity fails closed', () => {
  const leaked = {
    ...makeValidKnowledgeSummary(),
    projectId: 'some-other-project',
  };
  const res = validateOrientationManifest(makeValidManifest({ knowledgeOverview: leaked as any }), 'hermes');
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.reason, 'invalid_schema');
});

test('a malformed, unbounded, or internally inconsistent knowledge overview fails closed', () => {
  const cases: Array<[string, unknown]> = [
    ['unknown contract version', makeValidKnowledgeSummary({ contractVersion: 'knowledge_overview/v0' as any })],
    ['off-vocabulary attention', makeValidKnowledgeSummary({ attention: 'fine' as any })],
    ['off-vocabulary truncation reason', makeValidKnowledgeSummary({ truncated: true, truncationReason: 'because' as any })],
    ['truncated without a reason', makeValidKnowledgeSummary({ truncated: true, truncationReason: null })],
    ['a reason without truncation', makeValidKnowledgeSummary({ truncated: false, truncationReason: 'item_cap' })],
    ['non-boolean truncated', makeValidKnowledgeSummary({ truncated: 'no' as any })],
    ['negative count', makeValidKnowledgeSummary({ degradedCount: -1 })],
    ['fractional count', makeValidKnowledgeSummary({ consideredCount: 4.5 })],
    ['counts that do not reconcile', makeValidKnowledgeSummary({ degradedCount: 9 })],
    ['a malformed digest', makeValidKnowledgeSummary({ overviewDigest: 'sha256:nothex' })],
    ['an unprefixed digest', makeValidKnowledgeSummary({ overviewDigest: 'c'.repeat(64) })],
    ['an extra key', { ...makeValidKnowledgeSummary(), extra: 'value' }],
    ['an array', []],
    ['a string', 'overview'],
  ];

  for (const [label, knowledgeOverview] of cases) {
    const res = validateOrientationManifest(
      makeValidManifest({ knowledgeOverview: knowledgeOverview as any }),
      'hermes',
    );
    assert.equal(res.ok, false, 'expected refusal for ' + label);
    if (!res.ok) assert.equal(res.reason, 'invalid_schema', 'wrong reason for ' + label);
  }
});

test('a manifest whose knowledge overview is unusable yields the safe fallback, never a partial projection', () => {
  withTempNousDir((testDir) => {
    const viewsDir = join(testDir, 'projects', 'hermes', 'views', 'orientation');
    mkdirSync(viewsDir, { recursive: true });

    const mdContent = '# Orientation with a broken overview';
    const manifest = makeValidManifest({
      markdownDigest: sha256(Buffer.from(mdContent, 'utf8')),
      projectSlug: 'hermes',
      knowledgeOverview: makeValidKnowledgeSummary({ attention: 'everything is fine' as any }),
    });
    writeFileSync(join(viewsDir, 'current.json'), JSON.stringify(manifest), 'utf8');
    writeFileSync(join(viewsDir, 'current.md'), mdContent, 'utf8');

    const res = loadOrientationManifest({ nousRoot: testDir, projectSlug: 'hermes' });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.reason, 'invalid_schema');
      const formatted = formatOrientationContext(res);
      const context = formatted.hookSpecificOutput!.additionalContext;
      // The whole projection is replaced, not patched: no markdown, no counts,
      // and no echo of the value that failed.
      assert.equal(
        context,
        'orientation_invalid_schema: mutation authority not established, inspect live repository/lifecycle authority before mutation;',
      );
      assert.equal(context.includes('everything is fine'), false);
      assert.equal(context.includes('Orientation with a broken overview'), false);
    }
  });
});

test('the hook vocabulary is the producer vocabulary, not a second copy that may drift', async () => {
  // The hook duplicates these closed lists deliberately, so a SessionStart hook
  // never loads the knowledge resolution graph to validate four words. The
  // duplication is only safe while a test proves the copies are equal, and this
  // is that test: it imports the producer HERE, where cost does not matter.
  const producer = await import('../../knowledge/knowledge-overview.js');

  assert.deepEqual(
    [...ORIENTATION_KNOWLEDGE_ATTENTION_STATES],
    [...producer.OVERVIEW_ATTENTION_STATES],
  );
  assert.deepEqual(
    [...ORIENTATION_KNOWLEDGE_TRUNCATION_REASONS],
    [...producer.OVERVIEW_TRUNCATION_REASONS],
  );
  assert.equal(ORIENTATION_KNOWLEDGE_CONTRACT, producer.K4_KNOWLEDGE_OVERVIEW_CONTRACT);
  assert.equal(OVERVIEW_ANSWER_CEILING, producer.OVERVIEW_ANSWER_MAX);
  assert.equal(OVERVIEW_BODY_MAX_BYTES, producer.OVERVIEW_MAX_BYTES);

  // And the delivered summary is strictly narrower than the producer's own
  // surface: no items, no degraded groups, no record identity of any kind.
  for (const key of ORIENTATION_KNOWLEDGE_SUMMARY_KEYS) {
    assert.equal(
      ['items', 'degraded'].includes(key),
      false,
      'the delivered summary must not carry ' + key,
    );
  }
});

test('the SessionStart hook performs no evidence scan, resolution, distillation, or model call', () => {
  const source = readFileSync(
    fileURLToPath(new URL('../session-start-orientation.ts', import.meta.url)),
    'utf8',
  );
  for (const banned of [
    "from 'pg'",
    'resolveProjectTruth',
    'resolveCurrentKnowledge',
    'buildKnowledgeOverview',
    'knowledge-overview.js',
    'withNousEventClient',
    'readdirSync',
    'spawnSync',
    'fetch(',
  ]) {
    assert.equal(source.includes(banned), false, 'the SessionStart hook must not reference ' + banned);
  }
});
