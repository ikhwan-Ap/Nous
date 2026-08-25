/**
 * Sign-off aggregation and badge-status safety.
 *
 * VERIFIED against the live source:
 *   architecture/src/lib/reporting/smoke-checklist.ts parses a sign-off with
 *     current.signoff[field.toLowerCase()] = signoffField[2].trim()
 *   architecture/src/routes/dashboard-routes.ts accepts `body.verdict` with no
 *     validation at all.
 *
 * So `verdict` is a FREE-FORM operator-typed string, and there may be one per
 * section. Two consequences this suite pins:
 *
 *   1. Aggregation across sections must be conservative — a BLOCKED anywhere
 *      dominates, and PASS requires that every recorded canonical verdict is
 *      PASS. Reading only the first section lets a later BLOCKED disappear.
 *   2. The badge status must come from a fixed whitelist. Lowercasing the raw
 *      verdict would let a typed "Pass" or "passed" render as a pass badge.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { SmokeChecklistV2, SmokeSection } from '../../types';
import {
  SIGNOFF_STATUSES,
  UNAVAILABLE,
  acceptanceGroups,
  buildSmokeGates,
} from './smoke-gates';

const section = (id: string, signoff?: Record<string, string>): SmokeSection => ({
  id,
  title: id,
  groups: [],
  ...(signoff ? { signoff } : {}),
});

const checklist = (sections: SmokeSection[], over: Partial<SmokeChecklistV2> = {}): SmokeChecklistV2 => ({
  path: '/checklist.md',
  exists: true,
  mtime: null,
  totalItems: 0,
  checkedItems: 0,
  sections,
  ...over,
});

const signoff = (c: SmokeChecklistV2) => {
  const gate = buildSmokeGates({ checklist: c }).gates.find((g) => g.id === 'operator-signoff');
  assert.ok(gate, 'the sign-off gate must exist');
  return gate;
};

// ---------------------------------------------------------------------------
// 1. Aggregation across every recorded section
// ---------------------------------------------------------------------------

test('a BLOCKED in any section dominates a PASS in another', () => {
  // Order matters to the bug: the PASS is FIRST, so a find()-based reader would
  // return pass and silently drop the blocker recorded after it.
  const gate = signoff(checklist([
    section('boot', { verdict: 'PASS', tester: 'ops' }),
    section('release', { verdict: 'BLOCKED', tester: 'ops' }),
  ]));
  assert.equal(gate.state, 'blocked');
  assert.notEqual(gate.state, 'pass');
  assert.equal(gate.status, 'blocked');
});

test('a BLOCKED recorded before a PASS also dominates', () => {
  const gate = signoff(checklist([
    section('release', { verdict: 'BLOCKED' }),
    section('boot', { verdict: 'PASS' }),
  ]));
  assert.equal(gate.state, 'blocked');
});

test('a FAIL is treated as closing acceptance, exactly like BLOCKED', () => {
  const gate = signoff(checklist([
    section('boot', { verdict: 'PASS' }),
    section('release', { verdict: 'FAIL' }),
  ]));
  assert.equal(gate.state, 'blocked');
  assert.notEqual(gate.state, 'pass');
});

test('PASS only when every recorded canonical verdict is PASS', () => {
  const gate = signoff(checklist([
    section('boot', { verdict: 'PASS', tester: 'ops' }),
    section('release', { verdict: 'PASS', tester: 'ops' }),
  ]));
  assert.equal(gate.state, 'pass');
  assert.equal(gate.status, 'signed');
});

test('a section with no sign-off does not block an otherwise complete PASS', () => {
  // An unsigned section records nothing; absence is not a verdict. What must
  // never happen is a PASS *claim* with a contrary verdict present.
  const gate = signoff(checklist([
    section('boot', { verdict: 'PASS' }),
    section('unsigned'),
  ]));
  assert.equal(gate.state, 'pass');
});

// ---------------------------------------------------------------------------
// 2. Free-form verdicts can never render as a pass
// ---------------------------------------------------------------------------

test('a lowercase "pass" is not canonical and never reads as passed', () => {
  const gate = signoff(checklist([section('boot', { verdict: 'pass' })]));
  assert.notEqual(gate.state, 'pass');
  assert.notEqual(gate.status, 'signed');
  // The raw string must not be echoed into the badge either.
  assert.notEqual(gate.status, 'pass');
});

test('free-form prose in the verdict field never reads as passed', () => {
  for (const raw of ['looks good', 'Passed', 'PASS ✅ (with notes)', 'ok', 'yes']) {
    const gate = signoff(checklist([section('boot', { verdict: raw })]));
    assert.notEqual(gate.state, 'pass', `"${raw}" must not pass`);
    assert.notEqual(gate.status, 'signed', `"${raw}" must not read as signed`);
  }
});

test('a placeholder verdict is treated as nothing recorded, not as a verdict', () => {
  // The template writes "- Verdict: " with an empty value, and an operator may
  // leave a dash. Neither is a decision.
  for (const raw of ['', '   ', '—', '-', 'TBD', 'N/A']) {
    const gate = signoff(checklist([section('boot', { verdict: raw })]));
    assert.notEqual(gate.state, 'pass', `"${raw}" must not pass`);
  }
});

test('the badge status is always drawn from the fixed whitelist', () => {
  const cases: SmokeChecklistV2[] = [
    checklist([]),
    checklist([section('a', { verdict: 'PASS' })]),
    checklist([section('a', { verdict: 'BLOCKED' })]),
    checklist([section('a', { verdict: 'FAIL' })]),
    checklist([section('a', { verdict: 'pass' })]),
    checklist([section('a', { verdict: 'anything at all' })]),
    checklist([section('a', { verdict: 'PASS' }), section('b', { verdict: 'BLOCKED' })]),
    checklist([section('a', { verdict: '' })]),
  ];
  for (const c of cases) {
    const gate = signoff(c);
    assert.ok(
      (SIGNOFF_STATUSES as readonly string[]).includes(gate.status),
      `status "${gate.status}" is not in the whitelist ${SIGNOFF_STATUSES.join('|')}`,
    );
  }
});

// ---------------------------------------------------------------------------
// 3. Evidence must disclose every recorded verdict, bounded
// ---------------------------------------------------------------------------

test('current evidence discloses all recorded verdicts, not just the first', () => {
  const gate = signoff(checklist([
    section('boot', { verdict: 'PASS' }),
    section('release', { verdict: 'BLOCKED' }),
  ]));
  assert.match(gate.currentEvidence, /boot/);
  assert.match(gate.currentEvidence, /PASS/);
  assert.match(gate.currentEvidence, /release/);
  assert.match(gate.currentEvidence, /BLOCKED/);
});

test('a non-canonical verdict is disclosed AND marked unrecognised', () => {
  const gate = signoff(checklist([section('boot', { verdict: 'looks good' })]));
  assert.match(gate.currentEvidence, /looks good/, 'the operator must see what was actually typed');
  assert.match(gate.currentEvidence, /unrecognised|unrecognized|not canonical/i);
});

test('the evidence line stays bounded rather than listing unbounded sections', () => {
  const many = Array.from({ length: 40 }, (_, i) => section(`s${i}`, { verdict: 'PASS' }));
  const gate = signoff(checklist(many));
  assert.ok(gate.currentEvidence.length < 400, `evidence must stay bounded, got ${gate.currentEvidence.length} chars`);
  assert.match(gate.currentEvidence, /more/i, 'a truncated list must say that more exist');
});

test('with nothing recorded the gate stays blocked and says so', () => {
  const gate = signoff(checklist([]));
  assert.equal(gate.state, 'blocked');
  assert.equal(gate.status, 'required');
  assert.equal(gate.authority, UNAVAILABLE);
});

test('no non-passing sign-off can ever reach a success badge variant', () => {
  // The page colours a badge success only when state === 'pass'. This pins the
  // model side of that contract: a green badge is unreachable unless every
  // recorded verdict is canonically PASS.
  const nonPassing: SmokeChecklistV2[] = [
    checklist([section('a', { verdict: 'pass' })]),
    checklist([section('a', { verdict: 'Passed' })]),
    checklist([section('a', { verdict: 'looks good' })]),
    checklist([section('a', { verdict: 'PASS' }), section('b', { verdict: 'BLOCKED' })]),
    checklist([section('a', { verdict: 'PASS' }), section('b', { verdict: 'FAIL' })]),
    checklist([section('a', { verdict: 'PASS' }), section('b', { verdict: 'maybe' })]),
    checklist([]),
  ];
  for (const c of nonPassing) {
    assert.notEqual(signoff(c).state, 'pass');
  }
});

// ---------------------------------------------------------------------------
// 4. The Markdown checklist is a manual source, never an automated gate
// ---------------------------------------------------------------------------

test('the Markdown checklist gate is manual and never lands in the automated group', () => {
  const model = buildSmokeGates({ checklist: checklist([], { totalItems: 3, checkedItems: 3 }) });
  const gate = model.gates.find((g) => g.id === 'checklist');
  assert.ok(gate);
  assert.equal(gate.manualRequired, true, 'a hand-edited Markdown file is not agent evidence');

  const groups = acceptanceGroups(model);
  const automated = groups.find((g) => !g.manual);
  const manual = groups.find((g) => g.manual);
  assert.equal(automated?.gates.some((g) => g.id === 'checklist'), false,
    'the checklist must never be classified as an automated agent-evidence gate');
  assert.equal(manual?.gates.some((g) => g.id === 'checklist'), true);
});

test('a fully checked Markdown checklist still fails closed and never passes', () => {
  // Ticking every box in a mutable file an operator edits by hand is not
  // recorded agent evidence, so it cannot close an acceptance gate.
  const model = buildSmokeGates({ checklist: checklist([], { totalItems: 4, checkedItems: 4 }) });
  const gate = model.gates.find((g) => g.id === 'checklist');
  assert.notEqual(gate?.state, 'pass', 'a hand-ticked checklist must not read as passed');
  assert.match(gate?.currentEvidence ?? '', /4\/4/, 'the real count is still disclosed');
});
