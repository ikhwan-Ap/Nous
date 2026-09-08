/**
 * Task 557 drift guard: the identity resolver's slug grammar must agree with
 * the registry's, exactly.
 *
 * `project-identity.ts` deliberately imports nothing but `contracts.js` so the
 * lifecycle providers can share one resolver without importing each other, so
 * it cannot call `normalizeProjectSlug` directly and carries its own
 * `REGISTERED_SLUG_RE`. That is a FORK, and `knowledge/eligible-worker.ts`
 * already names the exact hazard it creates:
 *
 *   "A second regex here would be a fork of that authority: it could drift into
 *    rejecting a slug the registry accepted (an unreachable project) or
 *    accepting one it would not."
 *
 * Both failure directions are real. Rejecting what the registry accepted makes
 * a registered project permanently unresolvable — a silent false-idle, which is
 * the very bug task 557 exists to prevent. Accepting what the registry would
 * not sends unvalidated caller text to PostgreSQL.
 *
 * The two definitions are identical TODAY. This suite is what keeps them that
 * way: it compares behaviour rather than regex source, so the guard still holds
 * if either side is rewritten into a different but equivalent form, and fails
 * the moment one side's accepted set actually moves.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { REGISTERED_SLUG_RE } from '../project-identity.js';
import { normalizeProjectSlug } from '../../persistence/project-ensure.js';

/** True when the registry authority admits this value as a slug. */
function registryAccepts(candidate: string): boolean {
  try {
    normalizeProjectSlug(candidate);
    return true;
  } catch {
    return false;
  }
}

test('REGISTERED_SLUG_RE admits exactly what the registry normalizer admits', () => {
  const candidates = [
    // Accepted shapes.
    'nous',
    'a',
    '0',
    'sample-workspace',
    'sampleapp',
    'sample-report-system',
    'with_underscore',
    'Mixed-Case_9',
    'a'.repeat(80),
    // Boundary: 81 chars is one past the registry ceiling.
    'a'.repeat(81),
    // Rejected shapes.
    '',
    '   ',
    '-leading-dash',
    '_leading-underscore',
    'has space',
    'has.dot',
    'has/slash',
    'has:colon',
    "quote'injection",
    'semi;colon',
    'unicode-é',
    'new\nline',
    'tab\there',
  ];

  for (const candidate of candidates) {
    assert.equal(
      REGISTERED_SLUG_RE.test(candidate),
      registryAccepts(candidate),
      `slug grammar disagreement on ${JSON.stringify(candidate)}: the resolver and the `
      + 'registry must accept the same set, or a registered project becomes unresolvable',
    );
  }
});

test('the resolver grammar is anchored, so it cannot match a substring', () => {
  // An unanchored copy would accept "bad slug\nnous" by matching "nous" inside
  // it. Asserting the property directly means a future rewrite of the regex
  // cannot quietly drop an anchor.
  assert.equal(REGISTERED_SLUG_RE.test('bad slug\nnous'), false);
  assert.equal(REGISTERED_SLUG_RE.test('nous\nbad slug'), false);
  assert.ok(REGISTERED_SLUG_RE.source.startsWith('^'));
  assert.ok(REGISTERED_SLUG_RE.source.endsWith('$'));
});

test('the resolver grammar is stateless across calls', () => {
  // A /g regex carries lastIndex between calls, so the same input alternates
  // true/false. That would make resolution depend on call order.
  assert.equal(REGISTERED_SLUG_RE.global, false);
  for (let i = 0; i < 3; i += 1) {
    assert.equal(REGISTERED_SLUG_RE.test('nous'), true, 'repeated tests must agree');
  }
});
