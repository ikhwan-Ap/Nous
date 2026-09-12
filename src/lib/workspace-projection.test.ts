/**
 * The canonical acceptance read, and the one thing it must never do.
 *
 * `/api/lifecycle/workspace-projection` reads the lifecycle model from
 * PostgreSQL and tops out at `closure: 'candidate'` — evidence was recorded,
 * not verified. The failure this suite exists to prevent is quiet and
 * plausible: rendering `candidate` as passed, green, or accepted, which turns
 * a deliberately bounded read into an acceptance verdict it refuses to be.
 */

import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import {
  WORKSPACE_CRITERIA_MAX,
  describeCriterion,
  readWorkspaceProjection,
  summariseCriteria,
  type WorkspaceCriterion,
} from './workspace-projection';

function row(over: Record<string, unknown> = {}) {
  return {
    planId: 'plan-1',
    planVersion: '1',
    acceptanceId: 'acc-1',
    requirementId: 'req-1',
    required: true,
    verificationOwner: 'agent_verifiable',
    status: 'in_progress',
    closure: 'open',
    closureReason: null,
    candidateEvidenceRefs: [],
    ...over,
  };
}

const ready = (checklist: unknown[], truncation?: unknown) => ({
  state: 'ready',
  workspace: { checklist, ...(truncation ? { truncation } : {}) },
});

describe('the canonical read never claims more than it proves', () => {
  test('a candidate criterion reads as recorded evidence, not as a pass', () => {
    const criterion = readWorkspaceProjection(ready([row({ closure: 'candidate' })])).criteria[0]!;
    const described = describeCriterion(criterion);
    assert.match(described.line, /not verified/i,
      'candidate is the ceiling of this read model and must say so');
    // The lookbehind matters: "not verified" is the honest sentence, while a
    // bare "verified" is the verdict this read is not entitled to give.
    for (const forbidden of [/passed/i, /accepted/i, /complete/i, /achieved/i, /\bdone\b/i, /(?<!not )verified/i]) {
      assert.doesNotMatch(described.line, forbidden,
        `"${described.line}" must not read as an acceptance verdict`);
    }
  });

  test('an open criterion is not dressed up either', () => {
    const criterion = readWorkspaceProjection(ready([row({ closure: 'open' })])).criteria[0]!;
    assert.equal(describeCriterion(criterion).line, 'Open');
  });

  test('the summary counts candidates as candidates, with no passed tally', () => {
    const read = readWorkspaceProjection(ready([
      row({ requirementId: 'r1', closure: 'candidate' }),
      row({ requirementId: 'r2', closure: 'open' }),
      row({ requirementId: 'r3', closure: 'open', verificationOwner: 'operator_required' }),
    ]));
    const summary = summariseCriteria(read.criteria) as Record<string, unknown>;
    assert.deepEqual(summary, { total: 3, candidate: 1, open: 2, operatorRequired: 1 });
    for (const forbidden of ['passed', 'accepted', 'verified', 'achieved']) {
      assert.equal(forbidden in summary, false, `the summary must model no ${forbidden} count`);
    }
  });

  test('the owner is spoken, and never inferred from status', () => {
    const operator = readWorkspaceProjection(ready([
      row({ verificationOwner: 'operator_required', status: 'completed', closure: 'candidate' }),
    ])).criteria[0]!;
    assert.equal(describeCriterion(operator).owner, 'You',
      'a completed status must not promote an operator criterion to agent-satisfiable');
  });
});

describe('the read fails closed rather than rendering a partial account', () => {
  test('the service reason is carried through unchanged', () => {
    const read = readWorkspaceProjection({ state: 'unavailable', reason: 'projection_missing' });
    assert.equal(read.state, 'unavailable');
    assert.equal(read.unavailableReason, 'projection_missing');
    assert.deepEqual(read.criteria, []);
  });

  test('one malformed row invalidates the snapshot instead of being dropped', () => {
    // A checklist quietly missing a row reads as "this is everything that must
    // be accepted", which is a false account of acceptance.
    const read = readWorkspaceProjection(ready([row(), { planId: 'plan-2' }]));
    assert.equal(read.state, 'unavailable');
    assert.deepEqual(read.criteria, []);
  });

  test('an unknown closure or owner is unreadable, never coerced to a safe default', () => {
    // Coercing an unrecognised value would render a meaning the service never
    // sent — and the plausible default here is the dangerous one.
    for (const bad of [
      row({ closure: 'accepted' }),
      row({ closure: 'passed' }),
      row({ verificationOwner: 'anyone' }),
    ]) {
      assert.equal(readWorkspaceProjection(ready([bad])).state, 'unavailable',
        `${JSON.stringify(bad.closure ?? bad.verificationOwner)} must not be coerced`);
    }
  });

  test('required must be a real boolean, not a truthy value', () => {
    assert.equal(readWorkspaceProjection(ready([row({ required: 'yes' })])).state, 'unavailable');
  });

  test('a non-ready or shapeless body is unavailable, not empty-but-ready', () => {
    for (const bad of [null, undefined, [], 'ready', { state: 'ready' }, { state: 'ready', workspace: [] }]) {
      assert.equal(readWorkspaceProjection(bad).state, 'unavailable', JSON.stringify(bad));
    }
  });
});

describe('the rendered checklist stays bounded and says when it was cut', () => {
  test('the service own truncation flag is reported', () => {
    const read = readWorkspaceProjection(ready([row()], { checklist: { truncated: true } }));
    assert.equal(read.state, 'ready');
    assert.equal(read.truncated, true);
  });

  test('our own cap is applied and disclosed', () => {
    const many = Array.from({ length: WORKSPACE_CRITERIA_MAX + 5 }, (_, i) =>
      row({ requirementId: `req-${i}` }));
    const read = readWorkspaceProjection(ready(many));
    assert.equal(read.criteria.length, WORKSPACE_CRITERIA_MAX);
    assert.equal(read.truncated, true, 'a silent cap would read as the whole checklist');
  });

  test('an exactly-full checklist is complete, not truncated', () => {
    const exact = Array.from({ length: WORKSPACE_CRITERIA_MAX }, (_, i) =>
      row({ requirementId: `req-${i}` }));
    assert.equal(readWorkspaceProjection(ready(exact)).truncated, false);
  });
});

describe('evidence pointers are counted, never treated as proof', () => {
  test('pointers are carried as references with no verification claim', () => {
    const criterion: WorkspaceCriterion = readWorkspaceProjection(ready([
      row({ closure: 'candidate', candidateEvidenceRefs: ['artifact://run-1/a.json', 'artifact://run-1/b.json'] }),
    ])).criteria[0]!;
    assert.equal(describeCriterion(criterion).evidenceCount, 2);
    assert.match(describeCriterion(criterion).line, /not verified/i,
      'two pointers are still not verification');
  });

  test('a malformed pointer invalidates the snapshot', () => {
    assert.equal(
      readWorkspaceProjection(ready([row({ candidateEvidenceRefs: [''] })])).state,
      'unavailable',
    );
  });
});
