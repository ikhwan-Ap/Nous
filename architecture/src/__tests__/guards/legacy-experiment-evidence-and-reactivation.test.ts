import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TRACKED_BINARY_ASSETS } from './tracked-binary-assets';

/**
 * D9's two remaining scans, as executable boundaries.
 *
 *  1. **Evidence-corpus labelling.** The accepted metadata-only experiment
 *     evidence is history. It must stay outside the tracked tree (so nothing
 *     here can rewrite it), and every current document that mentions it must
 *     describe it as historical rather than as a capability the product has.
 *
 *  2. **Inbound-reference / reactivation scan.** No tracked file of any kind —
 *     source, settings, hook wrapper, package script, route, migration, build
 *     config — may name the retired runtime outside a justified allowlist, cite
 *     one of its retired report artifacts as authority, or emit the deprecated
 *     inbound pointer scheme.
 *
 * `legacy-experiment-runtime-removed.test.ts` scans `architecture/src` and
 * `src` for `.ts`/`.tsx` plus a fixed list of config paths. This guard scans
 * the *whole tracked tree*, so the surfaces that list does not enumerate
 * (`architecture/db/migrations/*.sql`, `tsconfig*.json`, `vite.config.ts`,
 * `config/`, `.github/`, `index.html`) cannot become the reactivation path.
 *
 * Deliberately preserved and asserted here, not removed: the exact deprecated
 * `omni-rewind` inbound parser in lifecycle contracts. It exists solely so old
 * ephemeral pointers still parse and still fail closed; this guard additionally
 * pins it as inbound-only by proving no production module ever constructs one.
 */
const ROOT = process.cwd();

const SELF = 'architecture/src/__tests__/guards/legacy-experiment-evidence-and-reactivation.test.ts';

/**
 * Every tracked file allowed to name the retired experiment, with the reason
 * it is not a reactivation surface. Adding an entry is how the runtime returns,
 * so each must be compatibility, a negative boundary, or dated history.
 */
const ALLOWED_TRACKED_MENTIONS: Record<string, string> = {
  'AGENTS.md': 'governance negative boundary and the exact compatibility token',
  'architecture/src/__tests__/guards/legacy-branding-docs-removed.test.ts': 'documentation negative guard',
  'architecture/src/__tests__/guards/legacy-conversational-runtime-removed.test.ts': 'conversational runtime negative guard',
  'architecture/src/__tests__/guards/legacy-experiment-runtime-removed.test.ts': 'source removal negative guard',
  'architecture/src/lib/lifecycle/__tests__/lifecycle-achievement.test.ts': 'proves the inbound pointer is rejected for achievement',
  'architecture/src/lib/lifecycle/__tests__/lifecycle-contracts.test.ts': 'proves the inbound pointer fails closed as durable',
  'architecture/src/lib/lifecycle/__tests__/recent-work.test.ts': 'hostile-pointer negative fixture',
  'architecture/src/lib/lifecycle/contracts.ts': 'the retained fail-closed inbound parser itself',
  'docs/plans/NOUS_MASTER_PLAN.md': 'O1 disposition and dated exclusion record',
  'docs/plans/contracts/NOUS_ARTIFACT_POINTER_V1.md': 'omni-rewind:// inbound pointer compatibility spec',
  'docs/product/NOUS_DEFINITION_OF_DONE.md': 'D9 historical disposition and dated change log',
  'docs/product/NOUS_LIVING_PRD.md': 'historical disposition and dated change log',
  [SELF]: 'this scan quotes the retired tokens as its denylist',
};

/**
 * Negative guards quote retired tokens as their own denylists. They are the
 * mechanism that keeps the runtime deleted, so they are exempt from the
 * verdict-citation scan — and only from that scan. Their filenames and every
 * other assertion here still apply to them.
 */
const NEGATIVE_GUARDS = new Set([
  'architecture/src/__tests__/guards/legacy-branding-docs-removed.test.ts',
  'architecture/src/__tests__/guards/legacy-conversational-runtime-removed.test.ts',
  'architecture/src/__tests__/guards/legacy-experiment-runtime-removed.test.ts',
  SELF,
]);

/**
 * Retired report artifacts from the deleted experiment. A current-tree citation
 * of any of these would let an old verdict be read as present authority/PASS.
 */
const RETIRED_VERDICT_ARTIFACTS = [
  'shadow-evaluation-v1.0.0.json',
  'real-sample-v0.7.4',
  'main-agent-full-suite-v0.7.4',
  'unit-seam-report.md',
  'omni.exe',
  'lifecycle-mvp/omni',
  'OMNI_V074',
  'v0.7.4-x86_64-pc-windows-msvc',
];

/** Settings and host-config surfaces read only — this guard never writes them. */
const SETTINGS_PATHS = [
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.mcp.json',
];

function trackedFiles(): string[] {
  return execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
}

const TRACKED = trackedFiles();
const TRACKED_SET = new Set(TRACKED);

function readTracked(rel: string): string | null {
  // Declared binary assets carry no text to scan; the companion guard proves
  // each one is genuinely binary so this skip cannot hide a text file.
  if (TRACKED_BINARY_ASSETS.has(rel)) return null;
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) {
    assert.equal(TRACKED_SET.has(rel), false, `${rel} is tracked but missing`);
    return null;
  }
  const bytes = readFileSync(abs);
  if (bytes.includes(0)) {
    assert.fail(`${rel} contains NUL bytes and cannot be safely scanned as tracked text`);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    assert.fail(`${rel} is not valid UTF-8 and cannot be safely scanned`);
  }
}

test('the reactivation scan walks the whole tracked tree, not a source subset', () => {
  // A scan that walks nothing, or only the subset an earlier guard already
  // covers, would make every assertion below vacuous.
  assert.ok(TRACKED.length > 500, `expected a populated tracked scan, got ${TRACKED.length}`);
  assert.ok(TRACKED.includes('package.json'), 'package scripts must be in scope');
  assert.ok(TRACKED.includes('.gitignore'), 'ignore rules must be in scope');
  assert.equal(TRACKED.includes('.claude/settings.json'), false, '.claude/settings.json must stay untracked');
  assert.equal(TRACKED.includes('.mcp.json'), false, '.mcp.json must stay untracked');
  assert.ok(TRACKED.includes('vite.config.ts'), 'build config must be in scope');
  assert.ok(
    TRACKED.some((rel) => rel.startsWith('architecture/db/migrations/') && rel.endsWith('.sql')),
    'durable-schema migrations must be in scope',
  );
  assert.ok(
    TRACKED.includes('architecture/src/__tests__/guards/legacy-experiment-runtime-removed.test.ts'),
    'the guards surface itself must be in scope',
  );
  assert.equal(existsSync(join(ROOT, SELF)), true, 'this guard must exist at its allowlisted path');
});

test('every allowlisted retired-experiment mention exists and states its reason', () => {
  for (const [rel, reason] of Object.entries(ALLOWED_TRACKED_MENTIONS)) {
    assert.equal(existsSync(join(ROOT, rel)), true, `${rel} is allowlisted but does not exist`);
    assert.ok(reason.length > 10, `${rel} needs a stated justification`);
  }
});

test('no tracked file outside the justified allowlist names the retired experiment', () => {
  const offenders = TRACKED
    .filter((rel) => {
      const source = readTracked(rel);
      return source !== null && /omni/i.test(source);
    })
    .filter((rel) => !(rel in ALLOWED_TRACKED_MENTIONS))
    .sort();
  assert.deepEqual(offenders, [], 'a retired-runtime reference exists on an unguarded tracked surface');
});

test('no tracked settings, hook wrapper, or MCP config can reactivate the retired runtime', () => {
  // Read-only: these files are never modified by this guard.
  // Repo-local `.claude/` and `.mcp.json` are untracked/gitignored; if any
  // path in SETTINGS_PATHS is ever re-tracked, it must still parse cleanly
  // and carry no retired-runtime references.
  for (const rel of SETTINGS_PATHS) {
    assert.equal(TRACKED_SET.has(rel), false, `${rel} must not be tracked in Git`);
  }
  for (const rel of ['.claude/settings.json', '.mcp.json']) {
    const ignored = execFileSync('git', ['check-ignore', '-v', rel], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    assert.ok(ignored.trim().length > 0, `${rel} must remain git-ignored`);
  }
  for (const rel of SETTINGS_PATHS) {
    if (!TRACKED_SET.has(rel)) continue;
    const source = readTracked(rel);
    assert.ok(source !== null, `${rel} is tracked and must be readable`);
    assert.doesNotMatch(source, /omni/i, `${rel} must not reference the retired runtime`);
    if (rel === '.claude/settings.json') {
      const parsed = JSON.parse(source) as { hooks?: Record<string, unknown> };
      const hooks = JSON.stringify(parsed.hooks ?? {});
      assert.doesNotMatch(hooks, /omni/i, 'no hook may invoke the retired runtime');
    }
  }
});

test('no tracked file cites a retired experiment verdict artifact as authority', () => {
  const offenders: string[] = [];
  for (const rel of TRACKED) {
    if (NEGATIVE_GUARDS.has(rel)) continue;
    const source = readTracked(rel);
    if (source === null) continue;
    for (const artifact of RETIRED_VERDICT_ARTIFACTS) {
      if (source.includes(artifact)) offenders.push(`${rel}: ${artifact}`);
    }
  }
  assert.deepEqual(offenders, [], 'an old experiment verdict must never be citable as current authority/PASS');
});

test('the metadata-only experiment evidence corpus is untracked history, not repository content', () => {
  // Historical evidence bodies are never rewritten by this repository because
  // they are not in it: the corpus is runtime data under the ignored
  // `projects/` tree. Nothing here edits or republishes those bytes.
  const corpusEntries = TRACKED.filter((rel) => /runtime\/evidence\/.*omni/i.test(rel));
  assert.deepEqual(corpusEntries, [], 'retired experiment evidence bodies must not be tracked in Git');
  const ignored = execFileSync('git', ['check-ignore', '-v', 'projects/hermes/runtime/evidence/lifecycle-mvp/omni/INDEX.md'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.match(ignored, /projects\//, 'the evidence corpus path must stay git-ignored runtime data');
});

test('current documents label each retired-experiment mention as historical, never as capability', () => {
  const HISTORICAL_LABEL = /\b(?:history|historical|dated|deleted|retired|deprecated)\b/i;
  const DOC_MENTIONS = Object.keys(ALLOWED_TRACKED_MENTIONS).filter((rel) => rel.endsWith('.md'));
  assert.ok(DOC_MENTIONS.length >= 5, `expected the documented disposition surface, got ${DOC_MENTIONS.length}`);
  for (const rel of DOC_MENTIONS) {
    const source = readTracked(rel);
    assert.ok(source !== null, `${rel} must exist`);
    // Dated change logs are historical by container and remain truthful verbatim.
    // Current prose before that boundary must label every mention nearby.
    const currentSurface = source.split(/^##\s+\d*\.?\s*Change log\b/im, 1)[0] ?? source;
    const offsets = [...currentSurface.matchAll(/omni/gi)].map((match) => match.index);
    assert.ok(offsets.length > 0, `${rel} is allowlisted but carries no current-surface retired-experiment mention`);
    for (const offset of offsets) {
      const nearby = currentSurface.slice(
        Math.max(0, offset - 600),
        Math.min(currentSurface.length, offset + 600),
      );
      assert.match(
        nearby,
        HISTORICAL_LABEL,
        `${rel} must label every retired-experiment mention as historical nearby`,
      );
    }
  }
});

test('no document presents retired experiment evidence as a current or reactivatable capability', () => {
  const CAPABILITY_CLAIMS = [
    /experiment\s+evidence\s+(?:is|remains)\s+current/i,
    /current\s+metadata-only\s+shadow\s+report/i,
    /production\s+triggering\s+remains\s+(?:disabled|unwired)/i,
    /shadow\s+evaluation\s+(?:PASS|passes)\b/i,
    /re-?enable\s+(?:the\s+)?omni/i,
    /omni\s+can\s+be\s+(?:re-?enabled|switched\s+on|restored)/i,
  ];
  const offenders: string[] = [];
  for (const rel of TRACKED) {
    if (rel === SELF || !rel.endsWith('.md')) continue;
    const source = readTracked(rel);
    if (source === null) continue;
    for (const pattern of CAPABILITY_CLAIMS) {
      if (pattern.test(source)) offenders.push(`${rel}: ${pattern.source}`);
    }
  }
  assert.deepEqual(offenders, [], 'retired experiment evidence must never read as current capability');
});

test('the deprecated inbound pointer parser is retained exactly, and stays inbound-only', () => {
  const contracts = readTracked('architecture/src/lib/lifecycle/contracts.ts');
  assert.ok(contracts !== null, 'lifecycle contracts must exist');
  // Compatibility, preserved on purpose: parse old pointers, fail them closed.
  assert.match(contracts, /POINTER_SCHEMES = \[[^\]]*'omni-rewind'/, 'the inbound scheme token must be retained');
  assert.match(contracts, /match\?\.\[1\] === 'omni-rewind'/, 'the inbound fail-closed branch must be retained');
  assert.match(contracts, /LCE_POINTER_EPHEMERAL_DURABLE/, 'inbound rewind pointers must still fail closed as durable');
  // Inbound-only: no module — production or test helper — may mint one outside
  // the negative fixtures that exist to prove rejection. Negative guards are
  // excluded because they assert over file text rather than build a pointer.
  const EMITTERS = TRACKED
    .filter((rel) => (rel.endsWith('.ts') || rel.endsWith('.tsx')) && !NEGATIVE_GUARDS.has(rel))
    .filter((rel) => {
      const source = readTracked(rel);
      return source !== null && source.includes('omni-rewind://');
    })
    .sort();
  assert.deepEqual(
    EMITTERS,
    [
      'architecture/src/lib/lifecycle/__tests__/lifecycle-achievement.test.ts',
      'architecture/src/lib/lifecycle/__tests__/lifecycle-contracts.test.ts',
      'architecture/src/lib/lifecycle/__tests__/recent-work.test.ts',
    ],
    'only negative fixtures may construct a deprecated rewind pointer URI',
  );
  // None of those fixtures is production: every emitter is a test file.
  for (const rel of EMITTERS) {
    assert.match(rel, /__tests__\/.*\.test\.ts$/, `${rel} must be a negative test, never production`);
  }
});

test('the retired inbound pointer cannot become achievement or durable authority', () => {
  // The two live rejection sites, asserted as boundaries rather than as prose.
  const achievement = readTracked('architecture/src/lib/lifecycle/achievement.ts');
  assert.ok(achievement !== null, 'the achievement module must exist');
  assert.match(achievement, /unsupported_achievement_pointer/, 'unknown schemes must be rejected by achievement');
  assert.doesNotMatch(achievement, /omni/i, 'achievement must carry no retired-runtime special case');
});
