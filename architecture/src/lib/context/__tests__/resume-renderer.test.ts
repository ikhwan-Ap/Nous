import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  claimMainAgentResume,
  claimMainAgentResumeCapsule,
  clearMainAgentResumeClaims,
  getMainAgentResumeClaimState,
  MAIN_RESUME_CAPSULE_MAX_TOKENS,
  MAX_CLAIM_SCOPES,
  EXACT_COUNT_MAX_CHARS,
  renderMainAgentResume,
  __getResumeExactCountStats,
  __resetResumeExactCountStats,
  type MainAgentResumeInput,
} from '../resume-renderer.js';
import { computeResumeDigest } from '../context-lock.js';
import { countTokens } from '../tokenizer.js';

beforeEach(() => {
  clearMainAgentResumeClaims();
  __resetResumeExactCountStats();
});

const FULL_INPUT: MainAgentResumeInput = {
  activePlan: { id: 'P-1', title: 'plan title' },
  activeTask: { id: 'T-1', summary: 'task summary' },
  blockers: ['blocker one', 'blocker two'],
  activeDecisions: [
    { id: 'DEC-1', summary: 'first decision' },
    { id: 'DEC-2', summary: 'second decision' },
  ],
  latestCheckpoint: { id: 'CKPT-1', summary: 'checkpoint summary' },
  freshnessWarnings: ['warning one'],
  nextSafeAction: 'run the focused tests then typecheck',
};

// ---------------------------------------------------------------- renderer

test('renderer: fixed deterministic section order', () => {
  const result = renderMainAgentResume(FULL_INPUT);
  const order = [
    'Active Plan / Task',
    'Blockers',
    'Active Decisions',
    'Latest Checkpoint',
    'Freshness Warnings',
    'Next Safe Action',
  ];
  const indexes = order.map((title) => result.text.indexOf(`## ${title}`));
  for (let i = 0; i < order.length; i++) {
    assert.ok(indexes[i] >= 0, `${order[i]} header missing from:\n${result.text}`);
  }
  for (let i = 1; i < indexes.length; i++) {
    assert.ok(indexes[i - 1] < indexes[i], 'sections must appear in the fixed order');
  }
  assert.equal(result.truncated, false);
});

test('renderer: digest is stable, sha256 over rendered bytes, tokens measured honestly', () => {
  const first = renderMainAgentResume(FULL_INPUT);
  const second = renderMainAgentResume(FULL_INPUT);
  assert.equal(first.text, second.text);
  assert.equal(first.digest, second.digest);
  assert.match(first.digest, /^[0-9a-f]{64}$/);
  assert.equal(first.digest, computeResumeDigest(first.text));
  assert.equal(first.tokens, countTokens(first.text));

  const changed = renderMainAgentResume({ ...FULL_INPUT, nextSafeAction: 'different next action' });
  assert.notEqual(changed.digest, first.digest);
  assert.notEqual(changed.text, first.text);
});

test('renderer: secret-shaped values are redacted at every free-form boundary before text/digest', () => {
  const dbUrl = 'postgres://user:supersecretpw@db.internal:5432/app';
  const gh = 'ghp_AbCdEf0123456789AbCdEf0123456789AbCd';
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature';
  const aws = 'AKIAIOSFODNN7EXAMPLE';
  const input: MainAgentResumeInput = {
    activePlan: { id: 'P-1', title: `plan with ${dbUrl}` },
    activeTask: { id: 'T-1', summary: `task with ${gh}` },
    blockers: [`blocked by ${jwt}`],
    activeDecisions: [{ id: 'DEC-1', summary: `decision with ${aws}` }],
    latestCheckpoint: { id: 'CKPT-1', summary: `checkpoint with ${dbUrl}` },
    freshnessWarnings: [`warning with ${gh}`],
    nextSafeAction: `connect using ${dbUrl}`,
  };
  const result = renderMainAgentResume(input);
  for (const secret of [dbUrl, gh, jwt, aws]) {
    assert.equal(result.text.includes(secret), false, `secret ${secret.slice(0, 12)}... leaked into rendered text`);
    assert.equal(result.digest, computeResumeDigest(result.text));
  }
  assert.ok(result.redactedSecrets > 0, 'redactedSecrets must count the redactions');
  assert.ok(result.reasons?.some((reason) => /redacted before rendering/i.test(reason)));
  // The digest must be over the redacted bytes, so the raw input can never be
  // fingerprinted into the claim stream.
  const rawDigest = computeResumeDigest(JSON.stringify(input));
  assert.notEqual(result.digest, rawDigest);
});

test('renderer: oversized input is capped at 1500 tokens and reports truncation/dropped reasons', () => {
  const big = 'freshness warning body '.repeat(250);
  const input: MainAgentResumeInput = {
    activePlan: { id: 'P-1', title: 'the plan' },
    activeTask: { id: 'T-1', summary: 'the task' },
    blockers: Array.from({ length: 20 }, (_, i) => `blocker ${i} ${big}`),
    activeDecisions: [
      { id: 'DEC-1', summary: 'decision one' },
      { id: 'DEC-2', summary: 'decision two' },
      { id: 'DEC-3', summary: 'decision three' },
    ],
    latestCheckpoint: { id: 'CKPT-1', summary: big },
    freshnessWarnings: Array.from({ length: 20 }, (_, i) => `warning ${i} ${big}`),
    nextSafeAction: 're-run typecheck and review the diff',
  };
  const result = renderMainAgentResume(input);
  assert.ok(result.originalTokens > MAIN_RESUME_CAPSULE_MAX_TOKENS, 'input must genuinely exceed the cap');
  assert.ok(result.tokens <= MAIN_RESUME_CAPSULE_MAX_TOKENS);
  assert.ok(countTokens(result.text) <= MAIN_RESUME_CAPSULE_MAX_TOKENS);
  assert.equal(result.truncated, true);
  assert.ok(result.reasons && result.reasons.length > 0, 'truncation must be reported');
  assert.ok(result.droppedSections && result.droppedSections.length > 0, 'dropped sections must be named');
  // Highest-priority task / authority / next-safe-action information survives.
  assert.match(result.text, /## Active Plan \/ Task/);
  assert.match(result.text, /## Active Decisions/);
  assert.match(result.text, /## Next Safe Action/);
  assert.match(result.text, /re-run typecheck/);
  assert.match(result.text, /the plan/);
  assert.match(result.text, /decision one/);
});

test('renderer: active decisions are capped at 3, preserving input order', () => {
  const input: MainAgentResumeInput = {
    activeDecisions: ['D-1', 'D-2', 'D-3', 'D-4', 'D-5', 'D-6'].map((id) => ({ id, summary: `summary ${id}` })),
  };
  const result = renderMainAgentResume(input);
  assert.match(result.text, /D-1/);
  assert.match(result.text, /D-2/);
  assert.match(result.text, /D-3/);
  assert.doesNotMatch(result.text, /D-4/);
  assert.doesNotMatch(result.text, /D-5/);
  assert.doesNotMatch(result.text, /D-6/);
  assert.ok(result.reasons?.some((reason) => /first 3 of 6 active decisions/i.test(reason)));
  assert.equal(result.truncated, false);
  assert.ok(result.droppedSections?.some((section) => /Active Decisions/i.test(section) && /3 of 6/.test(section)));
});

test('renderer: budget-dropped rows render honest omission with the exact positive count', () => {
  // 2048 distinct CJK codepoints: high-entropy, so a single kept row alone
  // already exceeds the token budget -> the renderer must drop ALL three rows
  // and reach the all-dropped branch (not the absent branch).
  const huge = Array.from({ length: 2048 }, (_, i) => String.fromCodePoint(0x4e00 + (i % 20000))).join('');
  const input: MainAgentResumeInput = {
    activeDecisions: [1, 2, 3].map((i) => ({ id: `DEC-${i}`, summary: huge })),
    nextSafeAction: 'do the safe thing',
  };
  const result = renderMainAgentResume(input);
  assert.match(result.text, /## Active Decisions/);
  assert.doesNotMatch(result.text, /\(none: no active decisions\)/);
  assert.match(result.text, /\(all 3 rows omitted: too large for budget\)/);
  // Required next-safe-action information survives.
  assert.match(result.text, /## Next Safe Action/);
  assert.match(result.text, /do the safe thing/);
  assert.equal(result.truncated, true);
  assert.ok(result.droppedSections?.some((section) => /Active Decisions/i.test(section) && /dropped 3 of 3/.test(section)));
});

test('renderer: empty strings are absent/invalid input — never "all 0 rows omitted"', () => {
  const blockers = renderMainAgentResume({ blockers: [''] });
  assert.match(blockers.text, /\(none: no blockers\)/);
  assert.doesNotMatch(blockers.text, /all 0 rows omitted/);
  assert.equal(blockers.truncated, false);
  assert.equal(blockers.droppedSections, undefined);

  const decisions = renderMainAgentResume({ activeDecisions: [{ id: '', summary: '' }] });
  assert.match(decisions.text, /\(none: no active decisions\)/);
  assert.doesNotMatch(decisions.text, /all 0 rows omitted/);
});

test('renderer: empty plan/task/checkpoint render the none marker, never a broken bullet', () => {
  const result = renderMainAgentResume({ activePlan: { id: '', title: '' } });
  assert.match(result.text, /## Active Plan \/ Task\n- \(none: no active plan\/task\)/);
  assert.doesNotMatch(result.text, /## Active Plan \/ Task\n- \n/);

  const checkpoint = renderMainAgentResume({ latestCheckpoint: { id: '', summary: '' } });
  assert.match(checkpoint.text, /\(none: no checkpoint\)/);
});

test('renderer: mixed CJK/ASCII adversarial shape is exact-capped and preserves authority + next action', () => {
  // 80 ASCII blockers + 3 high-entropy CJK decisions reproduces the rev3
  // fallback-trimmer shape that silently dropped Next Safe Action and took
  // ~145s in an exact BPE call.
  const cjk = Array.from({ length: 2048 }, (_, i) => String.fromCodePoint(0x4e00 + (i % 20000))).join('');
  const asciiRows = Array.from({ length: 80 }, (_, i) => `blocker-${i}-` + 'x'.repeat(90));
  const input: MainAgentResumeInput = {
    activePlan: { id: 'P-1', title: 'the plan' },
    blockers: asciiRows,
    activeDecisions: [1, 2, 3].map((i) => ({ id: `DEC-${i}`, summary: cjk })),
    nextSafeAction: 'do the safe thing',
  };
  const result = renderMainAgentResume(input);
  const exactTokens = countTokens(result.text);
  assert.ok(exactTokens <= MAIN_RESUME_CAPSULE_MAX_TOKENS, `exact tokens ${exactTokens} > cap`);
  assert.equal(result.tokens, exactTokens);
  // Authority and next action survive.
  assert.match(result.text, /## Active Plan \/ Task/);
  assert.match(result.text, /the plan/);
  assert.match(result.text, /## Next Safe Action/);
  assert.match(result.text, /do the safe thing/);
  // Complete loss reporting: whatever was dropped must be named.
  if (result.truncated) {
    assert.ok(result.droppedSections && result.droppedSections.length > 0);
    assert.ok(result.reasons?.some((reason) => /priority-aware trim/i.test(reason)));
  }
  // Structural runtime bound: no exact count ever sees large/high-entropy text.
  const stats = __getResumeExactCountStats();
  assert.ok(stats.maxChars <= EXACT_COUNT_MAX_CHARS, `exact count saw ${stats.maxChars} chars`);
});

test('renderer: pure high-entropy CJK decisions stay structurally bounded (no exact count on large text)', () => {
  const huge = Array.from({ length: 2048 }, (_, i) => String.fromCodePoint(0x4e00 + (i % 20000))).join('');
  const input: MainAgentResumeInput = {
    activeDecisions: [1, 2, 3].map((i) => ({ id: `DEC-${i}`, summary: huge })),
    nextSafeAction: 'do the safe thing',
  };
  const result = renderMainAgentResume(input);
  const exactTokens = countTokens(result.text);
  assert.ok(exactTokens <= MAIN_RESUME_CAPSULE_MAX_TOKENS);
  assert.match(result.text, /## Next Safe Action/);
  assert.match(result.text, /do the safe thing/);
  const stats = __getResumeExactCountStats();
  assert.ok(stats.maxChars <= EXACT_COUNT_MAX_CHARS, `exact count saw ${stats.maxChars} chars`);
});

test('renderer: exact-count seam is bounded in calls as well as size', () => {
  renderMainAgentResume(FULL_INPUT);
  const small = __getResumeExactCountStats();
  // 2 density samples + 1 original + 1 refinement check + 1 final exact.
  assert.ok(small.calls <= 6, `small input made ${small.calls} exact counts`);

  __resetResumeExactCountStats();
  const cjk = Array.from({ length: 2048 }, (_, i) => String.fromCodePoint(0x4e00 + (i % 20000))).join('');
  renderMainAgentResume({
    activeDecisions: [1, 2, 3].map((i) => ({ id: `DEC-${i}`, summary: cjk })),
    nextSafeAction: 'do the safe thing',
  });
  const big = __getResumeExactCountStats();
  assert.ok(big.calls <= 16 + 6, `adversarial input made ${big.calls} exact counts`);
});

test('renderer: item-count cap is reported honestly, not as token truncation', () => {
  const result = renderMainAgentResume({ blockers: Array.from({ length: 150 }, (_, i) => `blocker ${i}`) });
  assert.ok(result.droppedSections?.some((section) => /Blockers/.test(section) && /100 of 150/.test(section)));
  assert.ok(result.reasons?.some((reason) => /Blockers/.test(reason) && /100 of 150/.test(reason)));
  assert.equal(result.truncated, false);
});

test('renderer: per-item char cap is reported honestly', () => {
  const result = renderMainAgentResume({ latestCheckpoint: { id: 'CK', summary: 'x'.repeat(3000) } });
  assert.ok(result.reasons?.some((reason) => /2048/.test(reason)));
});

test('renderer: empty input renders a deterministic capsule with none markers', () => {
  const first = renderMainAgentResume({});
  const second = renderMainAgentResume({});
  assert.equal(first.text, second.text);
  assert.equal(first.digest, second.digest);
  assert.equal(first.truncated, false);
  assert.match(first.text, /\(none/);
  assert.match(first.text, /## Next Safe Action/);
  assert.match(first.text, /- \(none: no next safe action known\)/);
});

test('renderer: control characters are stripped defensively from item text', () => {
  const result = renderMainAgentResume({ blockers: ['bad\x00body\x1ftext'] });
  assert.doesNotMatch(result.text, /\x00/);
  assert.match(result.text, /bad body text/);
});

test('renderer rev5: gigantic high-entropy plan/task never drops a present next action', () => {
  const huge = Array.from({ length: 2048 }, (_, i) => String.fromCodePoint(0x4e00 + (i % 20000))).join('');
  const input: MainAgentResumeInput = {
    activePlan: { id: 'P-1', summary: huge },
    nextSafeAction: 'NEXT_SAFE_ACTION_SENTINEL',
  };
  __resetResumeExactCountStats();
  const result = renderMainAgentResume(input);
  const exact = countTokens(result.text);
  assert.ok(exact <= MAIN_RESUME_CAPSULE_MAX_TOKENS, `exact ${exact} > cap`);
  assert.equal(result.tokens, exact);
  // Both required sections present with meaningful content.
  assert.match(result.text, /## Active Plan \/ Task/);
  assert.match(result.text, /P-1/);
  assert.match(result.text, /## Next Safe Action/);
  assert.match(result.text, /NEXT_SAFE_ACTION_SENTINEL/);
  assert.doesNotMatch(result.text, /## Next Safe Action\n- \(none:/);
  // Required-section loss is reported honestly; next action is never dropped.
  assert.equal(result.truncated, true);
  assert.ok(result.droppedSections?.some((section) => /Active Plan \/ Task/.test(section)));
  assert.equal(result.droppedSections?.some((section) => /Next Safe Action/.test(section)), false);
});

test('renderer rev5: original count never makes a hidden exact call on 1500-1990 CJK', () => {
  const big = Array.from({ length: 1700 }, (_, i) => String.fromCodePoint(0x4e00 + (i % 20000))).join('');
  const input: MainAgentResumeInput = { latestCheckpoint: { id: 'CK', summary: big }, nextSafeAction: 'run the tests' };
  __resetResumeExactCountStats();
  const result = renderMainAgentResume(input);
  const stats = __getResumeExactCountStats();
  assert.ok(stats.maxChars <= EXACT_COUNT_MAX_CHARS, `exact count saw ${stats.maxChars} chars`);
  assert.ok(stats.maxChars < 1700, `exact count touched original-length text (${stats.maxChars})`);
  // originalTokens must be the honest labeled estimate, never a hidden exact BPE.
  assert.ok(result.reasons?.some((reason) => /estimate/i.test(reason)), 'original estimate must be labeled');
  assert.ok(result.originalTokens > 0);
});

test('renderer rev6: maximal pressure names every dropped/truncated section exactly once', () => {
  const huge = Array.from({ length: 2048 }, (_, i) => String.fromCodePoint(0x4e00 + (i % 20000))).join('');
  const input: MainAgentResumeInput = {
    activePlan: { id: 'P-1', summary: huge },
    activeTask: { id: 'T-1', summary: huge },
    blockers: [huge, huge, huge],
    activeDecisions: [
      { id: 'DEC-1', summary: huge },
      { id: 'DEC-2', summary: huge },
      { id: 'DEC-3', summary: huge },
      { id: 'DEC-4', summary: huge },
    ],
    latestCheckpoint: { id: 'CKPT-1', summary: huge },
    freshnessWarnings: [huge, huge],
    nextSafeAction: 'NEXT_SAFE_ACTION_SENTINEL',
  };
  const result = renderMainAgentResume(input);
  const exact = countTokens(result.text);
  assert.ok(exact <= MAIN_RESUME_CAPSULE_MAX_TOKENS, `exact ${exact} > cap`);
  assert.equal(result.tokens, exact);
  // Required sections keep meaningful content.
  assert.match(result.text, /## Active Plan \/ Task/);
  assert.match(result.text, /P-1/);
  assert.match(result.text, /## Next Safe Action/);
  assert.match(result.text, /NEXT_SAFE_ACTION_SENTINEL/);
  // Latest Checkpoint is non-required and may be dropped outright — that loss
  // must be named even when it was never truncated first.
  if (result.text.includes('## Latest Checkpoint\n- (omitted: too large for budget)')) {
    assert.ok(
      result.droppedSections?.some((section) => /Latest Checkpoint \(dropped: too large for budget\)/.test(section)),
      'dropped checkpoint must be named',
    );
  }
  // Every dropped/truncated section is named exactly once.
  if (result.droppedSections) {
    const seen = new Set<string>();
    for (const name of result.droppedSections) {
      assert.equal(seen.has(name), false, `duplicate dropped-section entry: ${name}`);
      seen.add(name);
    }
  }
  assert.ok(result.truncated, 'maximal pressure must be truncated');
  assert.ok(result.droppedSections && result.droppedSections.length > 0);
  assert.ok(result.reasons?.some((reason) => /dropped\/truncated:/.test(reason)));
});

test('renderer rev8: exact ceiling is the conservative non-ASCII bound, not the global 3200', () => {
  const big = Array.from({ length: 1700 }, (_, i) => String.fromCodePoint(0x4e00 + (i % 20000))).join('');
  const input: MainAgentResumeInput = { latestCheckpoint: { id: 'CK', summary: big }, nextSafeAction: 'run the tests' };
  __resetResumeExactCountStats();
  const result = renderMainAgentResume(input);
  const stats = __getResumeExactCountStats();
  // Pure high-entropy CJK gets a 1200-char density ceiling, not the global
  // 3200 fallback. No instrumented exact call may exceed it.
  assert.ok(stats.maxChars <= 1200, `exact count saw ${stats.maxChars} chars (density ceiling is 1200)`);
  assert.ok(stats.maxChars < 1700, `exact count touched original-length text (${stats.maxChars})`);
  assert.ok(result.tokens <= MAIN_RESUME_CAPSULE_MAX_TOKENS);
  assert.match(result.text, /## Next Safe Action/);
  assert.match(result.text, /run the tests/);
});

test('renderer rev8: low-density prefix cannot hide a high-density section suffix', () => {
  const suffix = Array.from({ length: 1548 }, (_, i) => String.fromCodePoint(0x4e00 + i)).join('');
  const hybrid = `${'A'.repeat(500)}${suffix}`;
  __resetResumeExactCountStats();
  const result = renderMainAgentResume({
    latestCheckpoint: { id: 'CK', summary: hybrid },
    nextSafeAction: 'run the tests',
  });
  const stats = __getResumeExactCountStats();
  assert.ok(stats.maxChars <= 1200, `exact count saw ${stats.maxChars} chars after a hidden dense suffix`);
  assert.ok(result.reasons?.some((reason) => /estimate/i.test(reason)), 'original count must be an estimate');
  assert.ok(result.tokens <= MAIN_RESUME_CAPSULE_MAX_TOKENS);
  assert.match(result.text, /run the tests/);
});

test('renderer rev8: low-density ASCII prefix cannot hide a high-density ASCII suffix', () => {
  let state = 1;
  const suffix = Array.from({ length: 1548 }, () => {
    state = (state * 48271) % 0x7fffffff;
    return String.fromCharCode(97 + (state % 26));
  }).join('');
  __resetResumeExactCountStats();
  const result = renderMainAgentResume({
    blockers: [`${'A'.repeat(500)}${suffix}`],
    nextSafeAction: 'run the tests',
  });
  const stats = __getResumeExactCountStats();
  assert.ok(stats.maxChars <= 1800, `exact count saw ${stats.maxChars} chars after a hidden dense ASCII suffix`);
  assert.ok(result.reasons?.some((reason) => /estimate/i.test(reason)), 'original count must be an estimate');
  assert.ok(result.tokens <= MAIN_RESUME_CAPSULE_MAX_TOKENS);
  assert.match(result.text, /run the tests/);
});

test('claim guard: same scope + same digest claims once', () => {
  const scope = { host: 'claude-code', session: 'sess-1' };
  const digest = computeResumeDigest('capsule-a');
  const first = claimMainAgentResume(scope, digest);
  assert.equal(first.claimed, true);
  assert.equal(first.alreadyClaimed, false);
  assert.equal(first.digest, digest);
  const second = claimMainAgentResume(scope, digest);
  assert.equal(second.claimed, false);
  assert.equal(second.alreadyClaimed, true);
});

test('claim guard: changed digest in the same scope claims again', () => {
  const scope = { host: 'claude-code', session: 'sess-1' };
  assert.equal(claimMainAgentResume(scope, computeResumeDigest('capsule-a')).claimed, true);
  assert.equal(claimMainAgentResume(scope, computeResumeDigest('capsule-a')).claimed, false);
  assert.equal(claimMainAgentResume(scope, computeResumeDigest('capsule-b')).claimed, true);
});

test('claim guard: A->B->A never lets A claim twice in the same scope', () => {
  const scope = { host: 'claude-code', session: 'sess-1' };
  const digestA = computeResumeDigest('capsule-a');
  const digestB = computeResumeDigest('capsule-b');
  assert.equal(claimMainAgentResume(scope, digestA).claimed, true);
  assert.equal(claimMainAgentResume(scope, digestB).claimed, true);
  const revisit = claimMainAgentResume(scope, digestA);
  assert.equal(revisit.claimed, false, 'A already claimed in this scope');
  assert.equal(revisit.alreadyClaimed, true);
  assert.equal(claimMainAgentResume(scope, digestB).alreadyClaimed, true);
});

test('claim guard: different host/session scopes are independent', () => {
  const digest = computeResumeDigest('same-capsule');
  const sameSessionOtherHost = { host: 'opencode', session: 'sess-1' };
  const sameHostOtherSession = { host: 'claude-code', session: 'sess-2' };
  assert.equal(claimMainAgentResume({ host: 'claude-code', session: 'sess-1' }, digest).claimed, true);
  assert.equal(claimMainAgentResume(sameSessionOtherHost, digest).claimed, true);
  assert.equal(claimMainAgentResume(sameHostOtherSession, digest).claimed, true);
});

test('claim guard: distinct scope pairs cannot collide via concatenation', () => {
  const digest = computeResumeDigest('same-capsule');
  const first = { host: 'ab', session: 'c' };
  const second = { host: 'a', session: 'bc' };
  assert.equal(claimMainAgentResume(first, digest).claimed, true);
  assert.equal(claimMainAgentResume(second, digest).claimed, true, 'length-prefixed/NUL scope framing must keep these distinct');
});

test('claim guard: scope whitespace is normalized so it cannot be used to bypass dedupe', () => {
  const digest = computeResumeDigest('capsule');
  const first = claimMainAgentResume({ host: ' claude-code ', session: ' sess-1 ' }, digest);
  assert.equal(first.claimed, true);
  const second = claimMainAgentResume({ host: 'claude-code', session: 'sess-1' }, digest);
  assert.equal(second.claimed, false);
  assert.equal(second.alreadyClaimed, true);
});

test('claim guard: scope identity rejects control chars instead of collapsing them', () => {
  const digest = computeResumeDigest('capsule');
  const a = { host: 'claude-code', session: 'sess-1' };
  const b = { host: 'claude\x00code', session: 'sess-1' };
  const claimA = claimMainAgentResume(a, digest);
  assert.equal(claimA.claimed, true);
  const claimB = claimMainAgentResume(b, digest);
  assert.equal(claimB.claimed, false, 'control chars must be rejected, never silently normalized');
  assert.equal(claimB.alreadyClaimed, false);
});

test('claim guard: per-scope digest memory is bounded', () => {
  const scope = { host: 'claude-code', session: 'sess-1' };
  for (let i = 0; i < 300; i++) {
    claimMainAgentResume(scope, computeResumeDigest(`capsule-${i}`));
  }
  const state = getMainAgentResumeClaimState(scope);
  assert.ok(state);
  assert.ok(state.claimedDigests.length <= 256, 'per-scope claim memory is bounded');
  assert.equal(state.claimedCount, 256);
  // New digests beyond the bound are refused, never evicting old ones.
  const overflow = claimMainAgentResume(scope, computeResumeDigest('capsule-overflow'));
  assert.equal(overflow.claimed, false);
  assert.equal(overflow.reason, 'scope claim memory bound reached');
});

test('claim guard: global scope count is bounded and fails closed', () => {
  clearMainAgentResumeClaims();
  const digest = computeResumeDigest('same-capsule');
  for (let i = 0; i < MAX_CLAIM_SCOPES; i++) {
    const result = claimMainAgentResume({ host: 'claude-code', session: `sess-${i}` }, digest);
    assert.equal(result.claimed, true, `scope ${i} should claim`);
  }
  const overflow = claimMainAgentResume({ host: 'claude-code', session: `sess-${MAX_CLAIM_SCOPES}` }, digest);
  assert.equal(overflow.claimed, false);
  assert.equal(overflow.reason, 'global claim scope memory bound reached');
  // An already-known scope still dedupes correctly, not refused.
  const known = claimMainAgentResume({ host: 'claude-code', session: 'sess-0' }, digest);
  assert.equal(known.claimed, false);
  assert.equal(known.alreadyClaimed, true);
});

test('claim guard: malformed or empty digest never claims', () => {
  const scope = { host: 'claude-code', session: 'sess-1' };
  assert.equal(claimMainAgentResume(scope, 'not-a-sha256').claimed, false);
  assert.equal(claimMainAgentResume(scope, '').claimed, false);
  assert.equal(getMainAgentResumeClaimState(scope), undefined);
});

test('claim guard: clear/reset seam resets one scope or all scopes', () => {
  const digest = computeResumeDigest('capsule');
  const firstScope = { host: 'claude-code', session: 'sess-1' };
  const secondScope = { host: 'claude-code', session: 'sess-2' };
  claimMainAgentResume(firstScope, digest);
  claimMainAgentResume(secondScope, digest);

  clearMainAgentResumeClaims(firstScope);
  assert.equal(claimMainAgentResume(firstScope, digest).claimed, true, 'cleared scope claims again');
  assert.equal(claimMainAgentResume(secondScope, digest).claimed, false, 'unrelated scope untouched');

  clearMainAgentResumeClaims();
  assert.equal(claimMainAgentResume(firstScope, digest).claimed, true);
  assert.equal(claimMainAgentResume(secondScope, digest).claimed, true);
});

test('claim guard: state seam returns a snapshot; mutating it never re-arms dedupe', () => {
  const scope = { host: 'claude-code', session: 'sess-1' };
  const digestA = computeResumeDigest('capsule-a');
  claimMainAgentResume(scope, digestA);
  const snapshot = getMainAgentResumeClaimState(scope);
  assert.ok(snapshot);
  assert.equal(snapshot.latestDigest, digestA);
  snapshot.claimedDigests.length = 0;
  snapshot.claimedDigests.push('f'.repeat(64));
  snapshot.latestDigest = 'f'.repeat(64);
  snapshot.claimedCount = 999;
  const revisit = claimMainAgentResume(scope, digestA);
  assert.equal(revisit.claimed, false, 'mutation of returned state re-armed dedupe');
  assert.equal(revisit.alreadyClaimed, true);
  const fresh = getMainAgentResumeClaimState(scope);
  assert.ok(fresh);
  assert.equal(fresh.latestDigest, digestA);
  assert.deepEqual(fresh.claimedDigests, [digestA]);
  assert.equal(fresh.claimedCount, 1);
});

test('claim guard: state seam exposes scope digest and claim count', () => {
  const scope = { host: 'claude-code', session: 'sess-1' };
  assert.equal(getMainAgentResumeClaimState(scope), undefined);
  const digest = computeResumeDigest('capsule-a');
  claimMainAgentResume(scope, digest);
  const state = getMainAgentResumeClaimState(scope);
  assert.ok(state);
  assert.equal(state.latestDigest, digest);
  assert.equal(state.claimedCount, 1);
  assert.deepEqual(state.claimedDigests, [digest]);
  claimMainAgentResume(scope, computeResumeDigest('capsule-b'));
  const stateB = getMainAgentResumeClaimState(scope);
  assert.ok(stateB);
  assert.equal(stateB.claimedCount, 2);
  assert.deepEqual(stateB.claimedDigests, [digest, computeResumeDigest('capsule-b')]);
});

test('claim guard: capsule convenience claims by the rendered capsule digest', () => {
  const capsule = renderMainAgentResume({ activePlan: { id: 'P-1', title: 'plan' } });
  const scope = { host: 'claude-code', session: 'sess-1' };
  assert.equal(claimMainAgentResumeCapsule(scope, capsule).claimed, true);
  assert.equal(claimMainAgentResumeCapsule(scope, capsule).claimed, false);
  assert.equal(claimMainAgentResume(scope, capsule.digest).claimed, false);
});
