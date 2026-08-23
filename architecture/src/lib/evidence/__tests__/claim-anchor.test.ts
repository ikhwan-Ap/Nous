import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CLAIM_ANCHOR_PARSER_VERSIONS,
  bindClaimAnchor,
  evaluateClaimAnchor,
  resolveClaimSelector,
  type ClaimAnchor,
  type ClaimSelector,
} from '../claim-anchor.js';

const MD = [
  '# Nous',
  '',
  'intro line',
  '',
  '## Evidence',
  '',
  'evidence body',
  '',
  '### Anchors',
  '',
  'anchor body',
  '',
  '## Retention',
  '',
  'retention body',
  '',
].join('\n');

const bytesOf = (text: string): Buffer => Buffer.from(text, 'utf8');

function bound(text: string, selector: ClaimSelector, declaredContext: string[] = []): ClaimAnchor {
  const result = bindClaimAnchor({
    projectId: 'nous',
    claimId: 'claim-1',
    bytes: bytesOf(text),
    selector,
    declaredContext,
  });
  assert.equal(result.ok, true, result.ok ? '' : `${result.outcome}:${result.detail}`);
  if (!result.ok) throw new Error('unreachable');
  return result.anchor;
}

const mdSelector = (ancestry: string[], occurrence?: number): ClaimSelector => ({
  kind: 'markdown_heading',
  ancestry,
  occurrence,
});

const jsonSelector = (pointer: string): ClaimSelector => ({ kind: 'json_pointer', pointer });

// --- markdown heading ancestry + occurrence ------------------------------------

test('markdown selector resolves a nested heading by exact ancestry path', () => {
  const result = resolveClaimSelector(bytesOf(MD), mdSelector(['Nous', 'Evidence', 'Anchors']));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  // Section spans its own heading line up to the next same-or-shallower heading.
  const selected = MD.slice(result.byteRangeHint.start, result.byteRangeHint.end);
  assert.equal(selected, '### Anchors\n\nanchor body\n\n');
  assert.equal(result.selectedSizeBytes, Buffer.byteLength(selected, 'utf8'));
});

test('a shallower sibling heading terminates the selected section', () => {
  const result = resolveClaimSelector(bytesOf(MD), mdSelector(['Nous', 'Evidence']));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const selected = MD.slice(result.byteRangeHint.start, result.byteRangeHint.end);
  assert.ok(selected.startsWith('## Evidence'));
  assert.ok(selected.includes('### Anchors'), 'a deeper child stays inside the parent section');
  assert.ok(!selected.includes('## Retention'), 'a same-level sibling ends the section');
});

test('an incomplete or wrongly-ordered ancestry path is unavailable, never nearest-match', () => {
  // "Anchors" exists, but not directly under "Nous".
  assert.deepEqual(
    resolveClaimSelector(bytesOf(MD), mdSelector(['Nous', 'Anchors'])),
    { ok: false, outcome: 'unavailable', detail: 'markdown_heading_not_found' },
  );
  assert.equal(resolveClaimSelector(bytesOf(MD), mdSelector(['Evidence', 'Anchors'])).ok, false);
  assert.equal(resolveClaimSelector(bytesOf(MD), mdSelector(['Nous', 'Missing'])).ok, false);
});

test('duplicate headings fail closed as a conflict when no occurrence disambiguates them', () => {
  const doc = '# Doc\n\n## Notes\n\nfirst\n\n## Notes\n\nsecond\n';
  assert.deepEqual(
    resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Notes'])),
    { ok: false, outcome: 'conflict', detail: 'markdown_heading_ambiguous:2' },
  );
});

test('occurrence identity addresses a duplicate heading deterministically', () => {
  const doc = '# Doc\n\n## Notes\n\nfirst\n\n## Notes\n\nsecond\n';
  const first = resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Notes'], 1));
  const second = resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Notes'], 2));
  assert.equal(first.ok && second.ok, true);
  if (!first.ok || !second.ok) return;
  assert.equal(doc.slice(first.byteRangeHint.start, first.byteRangeHint.end), '## Notes\n\nfirst\n\n');
  assert.equal(doc.slice(second.byteRangeHint.start, second.byteRangeHint.end), '## Notes\n\nsecond\n');
  assert.notEqual(first.selectedDigest, second.selectedDigest);

  // An occurrence past the end is missing, not the nearest available one.
  assert.deepEqual(
    resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Notes'], 3)),
    { ok: false, outcome: 'unavailable', detail: 'markdown_heading_not_found' },
  );
});

test('a heading inside a fenced code block is content, not structure', () => {
  const doc = '# Doc\n\n```\n## Notes\n```\n\n## Notes\n\nreal\n';
  const result = resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Notes']));
  assert.equal(result.ok, true, 'the fenced line must not create an ambiguous second match');
  if (!result.ok) return;
  assert.equal(doc.slice(result.byteRangeHint.start, result.byteRangeHint.end), '## Notes\n\nreal\n');
});

test('an indented code line and a bare hash are not ATX headings', () => {
  const doc = '# Doc\n\n    # Indented\n\n#NoSpace\n\n## Real\n\nbody\n';
  assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Indented'])).ok, false);
  assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['NoSpace'])).ok, false);
  assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Real'])).ok, true);
});

test('heading matching is exact: no case folding, no whitespace fuzzing', () => {
  assert.equal(resolveClaimSelector(bytesOf(MD), mdSelector(['Nous', 'evidence'])).ok, false);
  assert.equal(resolveClaimSelector(bytesOf(MD), mdSelector(['Nous', ' Evidence'])).ok, false);
  // ...but the ATX closing sequence is markup, not text.
  const closed = '# Doc #\n\n## Evidence ##\n\nbody\n';
  assert.equal(resolveClaimSelector(bytesOf(closed), mdSelector(['Doc', 'Evidence'])).ok, true);
});

test('CRLF documents keep byte-exact ranges', () => {
  const doc = '# Doc\r\n\r\n## Evidence\r\n\r\nbody\r\n';
  const bytes = bytesOf(doc);
  const result = resolveClaimSelector(bytes, mdSelector(['Doc', 'Evidence']));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(bytes.subarray(result.byteRangeHint.start, result.byteRangeHint.end).toString('utf8'), '## Evidence\r\n\r\nbody\r\n');
});

test('multi-byte content produces byte offsets, not code-unit offsets', () => {
  const doc = '# Döc — ünicode\n\n## Evidence\n\nbody\n';
  const bytes = bytesOf(doc);
  const result = resolveClaimSelector(bytes, mdSelector(['Döc — ünicode', 'Evidence']));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(bytes.subarray(result.byteRangeHint.start, result.byteRangeHint.end).toString('utf8'), '## Evidence\n\nbody\n');
  assert.ok(result.byteRangeHint.start > doc.indexOf('## Evidence'), 'byte offset exceeds the UTF-16 index');
});

// --- JSON Pointer (RFC 6901) ---------------------------------------------------

test('RFC 6901 pointers resolve values and honour ~0/~1 escapes', () => {
  const doc = JSON.stringify({ 'a/b': { '~x': [10, 20] }, plain: 'v' });
  const escaped = resolveClaimSelector(bytesOf(doc), jsonSelector('/a~1b/~0x/1'));
  assert.equal(escaped.ok, true);
  const plain = resolveClaimSelector(bytesOf(doc), jsonSelector('/plain'));
  assert.equal(plain.ok, true);
  // The whole document is the empty pointer.
  assert.equal(resolveClaimSelector(bytesOf(doc), jsonSelector('')).ok, true);
});

test('a malformed pointer or unparseable JSON is a conflict, not a miss', () => {
  const doc = JSON.stringify({ a: 1 });
  assert.equal(resolveClaimSelector(bytesOf(doc), jsonSelector('a')).ok, false);
  assert.deepEqual(
    resolveClaimSelector(bytesOf(doc), jsonSelector('a')),
    { ok: false, outcome: 'conflict', detail: 'json_pointer_malformed' },
  );
  assert.deepEqual(
    resolveClaimSelector(bytesOf(doc), jsonSelector('/~2')),
    { ok: false, outcome: 'conflict', detail: 'json_pointer_malformed' },
  );
  assert.deepEqual(
    resolveClaimSelector(bytesOf('{not json'), jsonSelector('/a')),
    { ok: false, outcome: 'conflict', detail: 'json_parse_failed' },
  );
});

test('a missing member, out-of-range index, or non-container hop is unavailable', () => {
  const doc = JSON.stringify({ a: [1, 2], s: 'text' });
  for (const pointer of ['/missing', '/a/9', '/a/-', '/s/0', '/a/01']) {
    assert.deepEqual(
      resolveClaimSelector(bytesOf(doc), jsonSelector(pointer)),
      { ok: false, outcome: 'unavailable', detail: 'json_pointer_not_found' },
      pointer,
    );
  }
});

test('reordered keys and reformatting leave the selected subtree digest unchanged', () => {
  const original = '{"a":{"y":1,"x":[1,2]},"z":true}';
  const reordered = '{\n  "z": true,\n  "a": { "x": [1, 2], "y": 1 }\n}';
  const first = resolveClaimSelector(bytesOf(original), jsonSelector('/a'));
  const second = resolveClaimSelector(bytesOf(reordered), jsonSelector('/a'));
  assert.equal(first.ok && second.ok, true);
  if (!first.ok || !second.ok) return;
  assert.equal(first.selectedDigest, second.selectedDigest);
  // Array order is semantic and must still be distinguished.
  const swapped = resolveClaimSelector(bytesOf('{"a":{"x":[2,1],"y":1}}'), jsonSelector('/a'));
  assert.equal(swapped.ok, true);
  if (!swapped.ok) return;
  assert.notEqual(first.selectedDigest, swapped.selectedDigest);
});

test('a number that cannot round-trip through I-JSON fails closed', () => {
  const doc = '{"n":12345678901234567890}';
  assert.deepEqual(
    resolveClaimSelector(bytesOf(doc), jsonSelector('/n')),
    { ok: false, outcome: 'conflict', detail: 'json_not_i_json' },
  );
});

test('the JSON context envelope tracks container kind, so object-to-array is not silent', () => {
  const asObject = resolveClaimSelector(bytesOf('{"a":{"0":"v"}}'), jsonSelector('/a/0'));
  const asArray = resolveClaimSelector(bytesOf('{"a":["v"]}'), jsonSelector('/a/0'));
  assert.equal(asObject.ok && asArray.ok, true);
  if (!asObject.ok || !asArray.ok) return;
  assert.equal(asObject.selectedDigest, asArray.selectedDigest, 'the selected value is identical');
  assert.notEqual(asObject.contextDigest, asArray.contextDigest, 'but the envelope changed meaning');
});

// --- bounded selectors ---------------------------------------------------------

test('unbounded or malformed selectors are rejected before any parse', () => {
  const reject = (selector: ClaimSelector, detail: string): void => {
    assert.deepEqual(resolveClaimSelector(bytesOf(MD), selector), { ok: false, outcome: 'conflict', detail });
  };
  reject(mdSelector([]), 'markdown_ancestry_invalid');
  reject(mdSelector(['a', 'b', 'c', 'd', 'e', 'f', 'g']), 'markdown_ancestry_invalid');
  reject(mdSelector(['x'.repeat(513)]), 'markdown_ancestry_invalid');
  reject(mdSelector([''], 1), 'markdown_ancestry_invalid');
  reject(mdSelector(['Nous'], 0), 'markdown_occurrence_invalid');
  reject(mdSelector(['Nous'], 1.5), 'markdown_occurrence_invalid');
  reject(jsonSelector('/' + 'a'.repeat(1100)), 'json_pointer_malformed');
  reject({ kind: 'markdown_heading', ancestry: ['Nous'], occurrence: undefined, extra: 1 } as ClaimSelector, 'markdown_ancestry_invalid');
  assert.equal(resolveClaimSelector(bytesOf(MD), { kind: 'other' } as unknown as ClaimSelector).ok, false);
});

test('an oversized artifact and a non-Buffer input fail closed', () => {
  const huge = Buffer.alloc(8 * 1024 * 1024 + 1);
  assert.deepEqual(
    resolveClaimSelector(huge, mdSelector(['Nous'])),
    { ok: false, outcome: 'conflict', detail: 'artifact_bytes_invalid' },
  );
  assert.equal(resolveClaimSelector('# Nous' as unknown as Buffer, mdSelector(['Nous'])).ok, false);
});

test('declared context entries are bounded', () => {
  const result = bindClaimAnchor({
    projectId: 'nous',
    claimId: 'claim-1',
    bytes: bytesOf(MD),
    selector: mdSelector(['Nous']),
    declaredContext: Array.from({ length: 33 }, (_unused, index) => `decision:${index}`),
  });
  assert.deepEqual(result, { ok: false, outcome: 'conflict', detail: 'declared_context_invalid' });
});

// --- binding: artifact identity, digests, size, parser version -----------------

test('a binding carries artifact identity, digest, byte size, context digest, and parser version', () => {
  const anchor = bound(MD, mdSelector(['Nous', 'Evidence', 'Anchors']), ['decision:DEC-001@3']);
  assert.equal(anchor.claimId, 'claim-1');
  assert.equal(anchor.artifact.projectId, 'nous');
  assert.equal(anchor.artifact.sizeBytes, Buffer.byteLength(MD, 'utf8'));
  assert.match(anchor.artifact.digest, /^[0-9a-f]{64}$/);
  assert.match(anchor.selectedDigest, /^[0-9a-f]{64}$/);
  assert.match(anchor.contextDigest, /^[0-9a-f]{64}$/);
  assert.equal(anchor.parserVersion, CLAIM_ANCHOR_PARSER_VERSIONS.markdown_heading);
  assert.deepEqual(anchor.declaredContext, ['decision:DEC-001@3']);
  // Binding is deterministic.
  assert.deepEqual(bound(MD, mdSelector(['Nous', 'Evidence', 'Anchors']), ['decision:DEC-001@3']), anchor);
});

test('the binding record never carries artifact body content', () => {
  const secret = 'BODY-SENTINEL-4f2c';
  const doc = `# Doc\n\n## Evidence\n\n${secret}\n`;
  const anchor = bound(doc, mdSelector(['Doc', 'Evidence']));
  assert.ok(!JSON.stringify(anchor).includes(secret));
});

test('binding fails closed on an unresolvable or ambiguous selector', () => {
  const result = bindClaimAnchor({
    projectId: 'nous',
    claimId: 'claim-1',
    bytes: bytesOf('# Doc\n\n## Notes\n\na\n\n## Notes\n\nb\n'),
    selector: mdSelector(['Doc', 'Notes']),
    declaredContext: [],
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.outcome, 'conflict');
});

test('binding validates its own identity inputs', () => {
  const bad = (patch: Record<string, unknown>): void => {
    const result = bindClaimAnchor({
      projectId: 'nous',
      claimId: 'claim-1',
      bytes: bytesOf(MD),
      selector: mdSelector(['Nous']),
      declaredContext: [],
      ...patch,
    } as Parameters<typeof bindClaimAnchor>[0]);
    assert.equal(result.ok, false, JSON.stringify(patch));
  };
  bad({ projectId: '' });
  bad({ claimId: '' });
  bad({ claimId: 'x'.repeat(200) });
});

// --- drift outcomes ------------------------------------------------------------

test('an unchanged artifact is current', () => {
  const anchor = bound(MD, mdSelector(['Nous', 'Evidence', 'Anchors']));
  assert.deepEqual(evaluateClaimAnchor(anchor, bytesOf(MD)), {
    outcome: 'current',
    requiresRevalidation: false,
    detail: 'artifact_unchanged',
  });
});

test('an edit elsewhere that leaves the section and its envelope intact is qualified, not current', () => {
  const anchor = bound(MD, mdSelector(['Nous', 'Evidence', 'Anchors']));
  const edited = MD.replace('retention body', 'retention body rewritten entirely');
  const result = evaluateClaimAnchor(anchor, bytesOf(edited));
  assert.equal(result.outcome, 'qualified');
  assert.equal(result.requiresRevalidation, false);
});

test('moving the section without changing it stays qualified', () => {
  const anchor = bound(MD, mdSelector(['Nous', 'Evidence', 'Anchors']));
  const moved = ['# Nous', '', 'a new leading paragraph', ...MD.split('\n').slice(1)].join('\n');
  assert.equal(evaluateClaimAnchor(anchor, bytesOf(moved)).outcome, 'qualified');
});

test('editing the selected section is stale and requires re-review', () => {
  const anchor = bound(MD, mdSelector(['Nous', 'Evidence', 'Anchors']));
  const edited = MD.replace('anchor body', 'anchor body, now contradicted');
  assert.deepEqual(evaluateClaimAnchor(anchor, bytesOf(edited)), {
    outcome: 'stale',
    requiresRevalidation: true,
    detail: 'selected_digest_changed',
  });
});

test('changing the surrounding context envelope is stale even when the section is untouched', () => {
  const anchor = bound(MD, mdSelector(['Nous', 'Evidence', 'Anchors']), ['decision:DEC-001@3']);
  const rebound: ClaimAnchor = { ...anchor, declaredContext: ['decision:DEC-001@4'] };
  assert.deepEqual(evaluateClaimAnchor(rebound, bytesOf(MD)), {
    outcome: 'stale',
    requiresRevalidation: true,
    detail: 'context_digest_changed',
  });
});

test('a removed section is unavailable, never resolved to the nearest heading', () => {
  const anchor = bound(MD, mdSelector(['Nous', 'Evidence', 'Anchors']));
  const removed = MD.replace('### Anchors\n\nanchor body\n\n', '');
  const result = evaluateClaimAnchor(anchor, bytesOf(removed));
  assert.equal(result.outcome, 'unavailable');
  assert.equal(result.requiresRevalidation, true);
});

test('a section duplicated by a later edit becomes a conflict, not a silent pick', () => {
  const anchor = bound(MD, mdSelector(['Nous', 'Evidence', 'Anchors']));
  const duplicated = MD.replace('## Retention', '### Anchors\n\ncopied\n\n## Retention');
  const result = evaluateClaimAnchor(anchor, bytesOf(duplicated));
  assert.equal(result.outcome, 'conflict');
  assert.equal(result.requiresRevalidation, true);
});

test('reordered JSON keys are qualified: the artifact changed but the subtree did not', () => {
  const anchor = bound('{"a":{"y":1,"x":2},"z":3}', jsonSelector('/a'));
  const result = evaluateClaimAnchor(anchor, bytesOf('{"z":3,"a":{"x":2,"y":1}}'));
  assert.equal(result.outcome, 'qualified');
  assert.equal(result.requiresRevalidation, false);
});

test('an artifact whose digest matches but whose byte size does not is a conflicting identity', () => {
  const anchor = bound(MD, mdSelector(['Nous', 'Evidence']));
  const tampered: ClaimAnchor = { ...anchor, artifact: { ...anchor.artifact, sizeBytes: anchor.artifact.sizeBytes + 1 } };
  const result = evaluateClaimAnchor(tampered, bytesOf(MD));
  assert.equal(result.outcome, 'conflict');
  assert.equal(result.detail, 'artifact_identity_conflict');
  assert.equal(result.requiresRevalidation, true);
});

// --- parser version ------------------------------------------------------------

test('a parser-version change forces revalidation instead of silently re-resolving', () => {
  const anchor = bound(MD, mdSelector(['Nous', 'Evidence', 'Anchors']));
  const stalePaser: ClaimAnchor = { ...anchor, parserVersion: 'commonmark-atx/0' };
  assert.deepEqual(evaluateClaimAnchor(stalePaser, bytesOf(MD)), {
    outcome: 'conflict',
    requiresRevalidation: true,
    detail: 'parser_version_mismatch:commonmark-atx/0',
  });
});

test('parser-version mismatch outranks an otherwise unchanged artifact and a stale section', () => {
  const anchor = bound(MD, mdSelector(['Nous', 'Evidence', 'Anchors']));
  const stalePaser: ClaimAnchor = { ...anchor, parserVersion: 'other/9' };
  const edited = MD.replace('anchor body', 'rewritten');
  assert.equal(evaluateClaimAnchor(stalePaser, bytesOf(edited)).outcome, 'conflict');
});

test('each selector class pins its own parser version', () => {
  assert.equal(bound(MD, mdSelector(['Nous'])).parserVersion, CLAIM_ANCHOR_PARSER_VERSIONS.markdown_heading);
  assert.equal(bound('{"a":1}', jsonSelector('/a')).parserVersion, CLAIM_ANCHOR_PARSER_VERSIONS.json_pointer);
  assert.notEqual(CLAIM_ANCHOR_PARSER_VERSIONS.markdown_heading, CLAIM_ANCHOR_PARSER_VERSIONS.json_pointer);
});

test('a corrupt stored anchor never evaluates to a usable outcome', () => {
  const anchor = bound(MD, mdSelector(['Nous']));
  const patches: Array<Partial<ClaimAnchor>> = [
    { selectedDigest: 'nope' },
    { contextDigest: '' },
    { artifact: { ...anchor.artifact, digest: 'x' } },
    { selectedSizeBytes: -1 },
    // Content-address fields must be re-derived, not trusted.
    { artifact: { ...anchor.artifact, id: 'cnt_deadbeef' } },
    { artifact: { ...anchor.artifact, algorithm: 'md5' as ClaimAnchor['artifact']['algorithm'] } },
    { artifact: { ...anchor.artifact, algorithmVersion: '9' as ClaimAnchor['artifact']['algorithmVersion'] } },
    { artifact: { ...anchor.artifact, projectId: 'other-project' } },
  ];
  for (const patch of patches) {
    const result = evaluateClaimAnchor({ ...anchor, ...patch } as ClaimAnchor, bytesOf(MD));
    assert.notEqual(result.outcome, 'current', JSON.stringify(patch));
    assert.notEqual(result.outcome, 'qualified', JSON.stringify(patch));
  }
});

test('a tampered artifact identity of the wrong type yields a verdict rather than throwing', () => {
  const anchor = bound(MD, mdSelector(['Nous']));
  for (const projectId of [null, undefined, 42, { a: 1 }]) {
    const patched = { ...anchor, artifact: { ...anchor.artifact, projectId } } as unknown as ClaimAnchor;
    const result = evaluateClaimAnchor(patched, bytesOf(MD));
    assert.equal(result.outcome, 'conflict', String(projectId));
    assert.equal(result.detail, 'anchor_record_invalid');
  }
  // A missing artifact record is a conflict, not a crash.
  assert.equal(evaluateClaimAnchor({ ...anchor, artifact: undefined } as unknown as ClaimAnchor, bytesOf(MD)).outcome, 'conflict');
});

test('a tampered declaredContext yields a verdict rather than throwing', () => {
  const anchor = bound(MD, mdSelector(['Nous']));
  for (const declaredContext of [42, { a: 1 }, null]) {
    const result = evaluateClaimAnchor({ ...anchor, declaredContext } as unknown as ClaimAnchor, bytesOf(MD));
    assert.notEqual(result.outcome, 'current');
    assert.notEqual(result.outcome, 'qualified');
  }
});

// --- fenced code blocks (CommonMark fence rules) -------------------------------

test('a longer outer fence is not closed by a shorter inner one', () => {
  const doc = [
    '# Doc', '', '## Evidence', '', 'the rule is fixed', '',
    '`````markdown', '```', '## Illustration', 'ORIGINAL CLAIM TEXT', '```', '`````', '',
    '## Retention', '', 'unrelated', '',
  ].join('\n');
  const anchor = bound(doc, mdSelector(['Doc', 'Evidence']));
  // The whole quoted block belongs to the claimed section...
  assert.ok(doc.slice(anchor.byteRangeHint.start, anchor.byteRangeHint.end).includes('ORIGINAL CLAIM TEXT'));
  assert.ok(!doc.slice(anchor.byteRangeHint.start, anchor.byteRangeHint.end).includes('## Retention'));
  // ...so rewriting text inside it is stale, never qualified.
  const edited = doc.replace('ORIGINAL CLAIM TEXT', 'CONTRADICTORY REPLACEMENT');
  assert.deepEqual(evaluateClaimAnchor(anchor, bytesOf(edited)), {
    outcome: 'stale',
    requiresRevalidation: true,
    detail: 'selected_digest_changed',
  });
});

test('a backtick-carrying info string does not open a fence that would hide a duplicate', () => {
  const doc = '# Doc\n\n## Notes\n\nfirst\n\n```json``` is the format\n\n## Notes\n\nsecond\n';
  assert.deepEqual(
    resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Notes'])),
    { ok: false, outcome: 'conflict', detail: 'markdown_heading_ambiguous:2' },
  );
});

test('a closing fence carrying an info string does not close the block', () => {
  const doc = '# Doc\n\n```\ncode\n```js\n## Ghost\n```\n\n## Real\n\nx\n';
  assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Ghost'])).ok, false);
  assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Real'])).ok, true);
});

test('tilde and backtick fences do not close each other', () => {
  const doc = '# Doc\n\n~~~\n```\n## Ghost\n~~~\n\n## Real\n\nx\n';
  assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Ghost'])).ok, false);
  assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Real'])).ok, true);
});

test('a tab after the hash run is a heading, so duplicates still fail closed', () => {
  const doc = '# Doc\n\n##\tNotes\n\nfirst\n\n## Notes\n\nsecond\n';
  const result = resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Notes']));
  assert.deepEqual(result, { ok: false, outcome: 'conflict', detail: 'markdown_heading_ambiguous:2' });
  // ...and a tab-form heading terminates the previous section.
  const doc2 = '# Doc\n\n## Evidence\n\nclaim\n\n##\tRetention\n\nunrelated\n';
  const evidence = resolveClaimSelector(bytesOf(doc2), mdSelector(['Doc', 'Evidence']));
  assert.equal(evidence.ok, true);
  if (!evidence.ok) return;
  assert.ok(!doc2.slice(evidence.byteRangeHint.start, evidence.byteRangeHint.end).includes('unrelated'));
});

// --- setext headings -----------------------------------------------------------

test('a setext twin of an ATX heading is ambiguous, not a silent pick', () => {
  const doc = '# Doc\n\n## Notes\n\nfirst\n\nNotes\n-----\n\nsecond\n';
  assert.deepEqual(
    resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Notes'])),
    { ok: false, outcome: 'conflict', detail: 'markdown_heading_ambiguous:2' },
  );
});

test('setext headings resolve and carry their underline level', () => {
  const equals = resolveClaimSelector(bytesOf('Doc\n===\n\nbody\n'), mdSelector(['Doc']));
  assert.equal(equals.ok, true);
  if (!equals.ok) return;
  assert.equal(equals.byteRangeHint.start, 0);
  // `=` is level 1, so a level-2 dashed heading nests underneath it.
  const nested = resolveClaimSelector(bytesOf('Doc\n===\n\nEvidence\n---\n\nbody\n'), mdSelector(['Doc', 'Evidence']));
  assert.equal(nested.ok, true);
});

test('a setext heading terminates the preceding section', () => {
  const doc = '# Doc\n\n## Evidence\n\nclaim\n\nRetention\n---\n\nunrelated\n';
  const result = resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Evidence']));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.ok(!doc.slice(result.byteRangeHint.start, result.byteRangeHint.end).includes('unrelated'));
});

test('an underline without a paragraph above it is not a heading', () => {
  // A leading thematic break has no preceding paragraph to promote.
  assert.equal(resolveClaimSelector(bytesOf('---\n\n# Doc\n\nbody\n'), mdSelector(['Doc'])).ok, true);
  // ...and an underline inside a fence stays content.
  assert.equal(resolveClaimSelector(bytesOf('# Doc\n\n```\nGhost\n---\n```\n'), mdSelector(['Doc', 'Ghost'])).ok, false);
});

test('consecutive thematic breaks do not become a phantom setext heading', () => {
  const doc = '# Doc\n\n## Evidence\n\n---\n---\n\nORIGINAL CLAIM TEXT\n\n## Retention\n\nr\n';
  // A thematic break is a leaf block, so the second break has no paragraph to
  // promote. Treating it as an underline would truncate Evidence at the break.
  assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', '---'])).ok, false);
  const anchor = bound(doc, mdSelector(['Doc', 'Evidence']));
  assert.ok(doc.slice(anchor.byteRangeHint.start, anchor.byteRangeHint.end).includes('ORIGINAL CLAIM TEXT'));
  assert.deepEqual(evaluateClaimAnchor(anchor, bytesOf(doc.replace('ORIGINAL CLAIM TEXT', 'REVERSED CLAIM TEXT'))), {
    outcome: 'stale',
    requiresRevalidation: true,
    detail: 'selected_digest_changed',
  });
});

test('blockquote content does not seed a phantom setext heading', () => {
  for (const underline of ['---', '===']) {
    const doc = `# Doc\n\n## Evidence\n\n> quoted\n${underline}\n\nORIGINAL CLAIM TEXT\n\n## Retention\n\nr\n`;
    assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', '> quoted'])).ok, false, underline);
    assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'quoted'])).ok, false, underline);
    const anchor = bound(doc, mdSelector(['Doc', 'Evidence']));
    assert.ok(doc.slice(anchor.byteRangeHint.start, anchor.byteRangeHint.end).includes('ORIGINAL CLAIM TEXT'), underline);
    assert.deepEqual(
      evaluateClaimAnchor(anchor, bytesOf(doc.replace('ORIGINAL CLAIM TEXT', 'REVERSED CLAIM TEXT'))),
      { outcome: 'stale', requiresRevalidation: true, detail: 'selected_digest_changed' },
      underline,
    );
  }
});

test('every thematic break spelling is a leaf block, not an underline', () => {
  for (const brk of ['***', '___', '- - -', '* * *', '_____', '---   ', ' - - - ']) {
    const doc = `# Doc\n\n## Evidence\n\n${brk}\n${brk}\n\nORIGINAL\n\n## Retention\n\nr\n`;
    const anchor = bound(doc, mdSelector(['Doc', 'Evidence']));
    assert.ok(doc.slice(anchor.byteRangeHint.start, anchor.byteRangeHint.end).includes('ORIGINAL'), brk);
    assert.equal(evaluateClaimAnchor(anchor, bytesOf(doc.replace('ORIGINAL', 'REVERSED'))).outcome, 'stale', brk);
  }
});

test('a lazy continuation line does not escape its container', () => {
  // A line under `> quoted` or `- item` belongs to that container. Treating it
  // as top-level paragraph text lets a following underline promote it into a
  // heading that truncates the section above.
  for (const opener of ['> quoted', '- item']) {
    for (const underline of ['---', '===']) {
      const doc = `# Doc\n\n## Evidence\n\n${opener}\nlazy text\n${underline}\n\nORIGINAL CLAIM\n\n## Retention\n\nr\n`;
      const label = `${opener} + ${underline}`;
      assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'lazy text'])).ok, false, label);
      const anchor = bound(doc, mdSelector(['Doc', 'Evidence']));
      assert.ok(doc.slice(anchor.byteRangeHint.start, anchor.byteRangeHint.end).includes('ORIGINAL CLAIM'), label);
      assert.deepEqual(
        evaluateClaimAnchor(anchor, bytesOf(doc.replace('ORIGINAL CLAIM', 'REVERSED CLAIM'))),
        { outcome: 'stale', requiresRevalidation: true, detail: 'selected_digest_changed' },
        label,
      );
    }
  }
});

test('a blank line closes the container, so the next paragraph is top level again', () => {
  // Container state must not leak past the blank line that ends it.
  const doc = '# Doc\n\n> quoted\n\nEvidence\n---\n\nbody\n';
  assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Evidence'])).ok, true);
  const afterList = '# Doc\n\n- item\n\nEvidence\n---\n\nbody\n';
  assert.equal(resolveClaimSelector(bytesOf(afterList), mdSelector(['Doc', 'Evidence'])).ok, true);
});

test('the thematic-break branch clears any open paragraph', () => {
  // A break between a paragraph and an underline must stop the promotion:
  // if the branch forgot to reset, `Evidence` would become a heading.
  const doc = '# Doc\n\n## Section\n\nEvidence\n***\n---\n\nORIGINAL\n\n## Retention\n\nr\n';
  assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Evidence'])).ok, false);
  const anchor = bound(doc, mdSelector(['Doc', 'Section']));
  assert.ok(doc.slice(anchor.byteRangeHint.start, anchor.byteRangeHint.end).includes('ORIGINAL'));
  assert.equal(evaluateClaimAnchor(anchor, bytesOf(doc.replace('ORIGINAL', 'REVERSED'))).outcome, 'stale');
});

test('the markdown parser version is pinned to an exact literal', () => {
  // Asserted against a literal, not the constant, so a bump must be deliberate.
  assert.equal(CLAIM_ANCHOR_PARSER_VERSIONS.markdown_heading, 'commonmark-heading/4');
  assert.equal(CLAIM_ANCHOR_PARSER_VERSIONS.json_pointer, 'rfc6901-jcs/1');
  assert.equal(bound(MD, mdSelector(['Nous'])).parserVersion, 'commonmark-heading/4');
});

test('a dash underline still makes a real setext heading out of a paragraph', () => {
  // The fix must not suppress legitimate setext: `paragraph` + `---` is a heading.
  const doc = '# Doc\n\nEvidence\n---\n\nbody\n\n## Retention\n\nr\n';
  const result = resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Evidence']));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.ok(doc.slice(result.byteRangeHint.start, result.byteRangeHint.end).includes('body'));
  assert.ok(!doc.slice(result.byteRangeHint.start, result.byteRangeHint.end).includes('## Retention'));
  // A single `-` underline is also valid setext.
  assert.equal(resolveClaimSelector(bytesOf('# Doc\n\nEvidence\n-\n\nbody\n'), mdSelector(['Doc', 'Evidence'])).ok, true);
});

// --- HTML blocks ---------------------------------------------------------------

/** An ATX-looking line quoted inside an HTML block must stay content. */
function assertQuotedLineIsContent(label: string, open: string, close: string): void {
  const doc = [
    '# Doc', '', '## Evidence', '', 'the rule is fixed', '',
    open, '## Ghost', '', 'ORIGINAL SAMPLE', close, '',
    'therefore the claim holds', '', '## Retention', '', 'r', '',
  ].join('\n');
  const anchor = bound(doc, mdSelector(['Doc', 'Evidence']));
  const selected = doc.slice(anchor.byteRangeHint.start, anchor.byteRangeHint.end);
  assert.ok(selected.includes('ORIGINAL SAMPLE'), `${label}: quoted sample belongs to the section`);
  assert.ok(selected.includes('therefore the claim holds'), `${label}: section is not truncated`);
  assert.ok(!selected.includes('## Retention'), `${label}: the real sibling still ends it`);
  // Editing text inside the block is an edit to the claimed section.
  assert.deepEqual(
    evaluateClaimAnchor(anchor, bytesOf(doc.replace('ORIGINAL SAMPLE', 'REVERSED SAMPLE'))),
    { outcome: 'stale', requiresRevalidation: true, detail: 'selected_digest_changed' },
    `${label}: an edit inside the block is stale`,
  );
}

test('HTML blocks do not truncate the claimed section (raw text and block tags)', () => {
  assertQuotedLineIsContent('pre', '<pre>', '</pre>');
  assertQuotedLineIsContent('script', '<script>', '</script>');
  assertQuotedLineIsContent('style', '<style>', '</style>');
  assertQuotedLineIsContent('textarea', '<textarea>', '</textarea>');
  assertQuotedLineIsContent('comment', '<!-- note', '-->');
  assertQuotedLineIsContent('processing instruction', '<?php', '?>');
  assertQuotedLineIsContent('CDATA', '<![CDATA[', ']]>');
});

test('condition-6 block tags end at a blank line, not at their close tag', () => {
  // `details`/`div`/`table` are condition-6 tags: the block runs to the next
  // blank line, so a heading after that blank line is structure again.
  const doc = [
    '# Doc', '', '## Evidence', '', '<details>', '## Ghost', 'ORIGINAL', '</details>', '',
    '## Retention', '', 'r', '',
  ].join('\n');
  const anchor = bound(doc, mdSelector(['Doc', 'Evidence']));
  const selected = doc.slice(anchor.byteRangeHint.start, anchor.byteRangeHint.end);
  assert.ok(selected.includes('## Ghost'), 'the quoted heading is block content');
  assert.ok(!selected.includes('## Retention'), 'the blank line ends the block, so Retention is a real heading');
  assert.equal(evaluateClaimAnchor(anchor, bytesOf(doc.replace('ORIGINAL', 'REVERSED'))).outcome, 'stale');
});

test('a heading after a blank line inside a raw-text block is still content', () => {
  // `pre` is condition 1: only the close tag ends it, blank lines do not.
  const doc = '# Doc\n\n## Evidence\n\n<pre>\n\n## Ghost\n\n</pre>\n\n## Retention\n\nr\n';
  assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Ghost'])).ok, false);
  assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Retention'])).ok, true);
});

test('a quoted duplicate heading inside an HTML block does not create ambiguity', () => {
  const doc = '# Doc\n\n## Notes\n\nreal\n\n<pre>\n## Notes\n</pre>\n';
  const result = resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Notes']));
  assert.equal(result.ok, true, 'the quoted copy is content, so the real heading is unique');
  if (!result.ok) return;
  assert.ok(doc.slice(result.byteRangeHint.start, result.byteRangeHint.end).includes('real'));
});

test('a generic complete tag opens a block only on its own line', () => {
  // Condition 7: a lone complete tag line starts a block ending at a blank line.
  const blocked = '# Doc\n\n## Evidence\n\n<custom-tag>\n## Ghost\n\n## Retention\n\nr\n';
  assert.equal(resolveClaimSelector(bytesOf(blocked), mdSelector(['Doc', 'Ghost'])).ok, false);
  assert.equal(resolveClaimSelector(bytesOf(blocked), mdSelector(['Doc', 'Retention'])).ok, true);
  // Inline HTML in a paragraph does not start a block, so later headings stand.
  const inline = '# Doc\n\ntext <span>x</span> more\n\n## Evidence\n\nbody\n';
  assert.equal(resolveClaimSelector(bytesOf(inline), mdSelector(['Doc', 'Evidence'])).ok, true);
});

// --- list containers -----------------------------------------------------------

test('a heading indented as list content is structure and can create ambiguity', () => {
  const doc = '# Doc\n\n- item\n\n  ## Notes\n\n  body\n\n## Notes\n\nother\n';
  assert.deepEqual(
    resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Notes'])),
    { ok: false, outcome: 'conflict', detail: 'markdown_heading_ambiguous:2' },
  );
});

test('an ordered-list marker also establishes its content indent', () => {
  const doc = '# Doc\n\n1. item\n\n   ## Notes\n\n   body\n\n## Notes\n\nother\n';
  assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Notes'])).ok, false);
});

test('top-level four-space indentation is still code, not a heading', () => {
  const doc = '# Doc\n\n    ## Code\n\n## Real\n\nbody\n';
  assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Code'])).ok, false);
  assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Real'])).ok, true);
});

test('indentation beyond the list content column is code inside the item', () => {
  // `- item` gives a content column of 2; 2+4 = 6 spaces is code within the item.
  const doc = '# Doc\n\n- item\n\n      ## Code\n\n## Real\n\nbody\n';
  assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Code'])).ok, false);
  assert.equal(resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Real'])).ok, true);
});

test('invalid UTF-8 bytes do not slide the selected byte window', () => {
  const head = Buffer.from('# Doc\n\n', 'utf8');
  const junk = Buffer.from([0x80, 0x80, 0x80, 0x80]);
  const tail = Buffer.from('\n\n## Evidence\n\nORIGINAL CLAIM\n', 'utf8');
  const bytes = Buffer.concat([head, junk, tail]);
  const result = resolveClaimSelector(bytes, mdSelector(['Doc', 'Evidence']));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(
    bytes.subarray(result.byteRangeHint.start, result.byteRangeHint.end).toString('utf8'),
    '## Evidence\n\nORIGINAL CLAIM\n',
  );

  // The digest must cover the real section, so editing it is stale.
  const anchor = bindClaimAnchor({ projectId: 'nous', claimId: 'claim-1', bytes, selector: mdSelector(['Doc', 'Evidence']) });
  assert.equal(anchor.ok, true);
  if (!anchor.ok) return;
  const edited = Buffer.concat([head, junk, Buffer.from('\n\n## Evidence\n\nREVERSED CLAIM\n', 'utf8')]);
  assert.equal(evaluateClaimAnchor(anchor.anchor, edited).outcome, 'stale');
});

test('the markdown envelope tracks heading level, so a re-levelled section is not silent', () => {
  // Same ancestry path and same body, reached at a different heading level.
  const atLevelThree = bound('# Doc\n\n### Evidence\n\nbody\n', mdSelector(['Doc', 'Evidence']));
  const atLevelTwo = bound('# Doc\n\n## Evidence\n\nbody\n', mdSelector(['Doc', 'Evidence']));
  assert.notEqual(atLevelThree.contextDigest, atLevelTwo.contextDigest);
  // Re-evaluating the level-3 binding against the level-2 document is not usable.
  const result = evaluateClaimAnchor(atLevelThree, bytesOf('# Doc\n\n## Evidence\n\nbody\n'));
  assert.notEqual(result.outcome, 'current');
  assert.notEqual(result.outcome, 'qualified');
});

test('section-end resolution stays linear on a heading-dense document', () => {
  // 128k headings (~2.1 MB, inside the artifact cap). The linear scan resolves
  // this in well under 100ms; the quadratic scan it replaced needed ~10s, so
  // the bound below is ~29x headroom over real timing yet still fails a
  // reintroduced O(n^2) section-end search.
  const count = 128_000;
  const bytes = bytesOf(['# Root', ...Array.from({ length: count }, (_u, index) => `## H${index}\n\nbody\n`)].join('\n'));
  const started = Date.now();
  assert.equal(resolveClaimSelector(bytes, mdSelector(['Root', `H${count - 1}`])).ok, true);
  assert.ok(Date.now() - started < 2_000, 'section-end resolution must not be quadratic');
});

test('a long run of spaces in a heading line does not stall the parser', () => {
  const doc = `# Doc\n\n## ${'  '.repeat(25_000)}x\n\nbody\n`;
  const started = Date.now();
  resolveClaimSelector(bytesOf(doc), mdSelector(['Doc', 'Evidence']));
  assert.ok(Date.now() - started < 2000, 'heading scanning must stay linear');
});

// --- I-JSON number fidelity ----------------------------------------------------

test('precision loss is detected regardless of how the literal is spelled', () => {
  for (const doc of [
    '{"v":9007199254740993}',
    '{"v":9007199254740993.0}',
    '{"v":12345678901234567890e0}',
    '{"v":1e-400}',
  ]) {
    assert.deepEqual(
      resolveClaimSelector(bytesOf(doc), jsonSelector('/v')),
      { ok: false, outcome: 'conflict', detail: 'json_not_i_json' },
      doc,
    );
  }
});

test('ordinary numeric spellings stay bindable and compare by value', () => {
  for (const doc of ['{"v":0}', '{"v":-0}', '{"v":0.1}', '{"v":1.5e300}', '{"v":-2.25}', '{"v":1e2}']) {
    assert.equal(resolveClaimSelector(bytesOf(doc), jsonSelector('/v')).ok, true, doc);
  }
  // 12.5e1 and 125 are the same number, so the same digest.
  const written = resolveClaimSelector(bytesOf('{"v":12.5e1}'), jsonSelector('/v'));
  const plain = resolveClaimSelector(bytesOf('{"v":125}'), jsonSelector('/v'));
  assert.equal(written.ok && plain.ok, true);
  if (!written.ok || !plain.ok) return;
  assert.equal(written.selectedDigest, plain.selectedDigest);
});

test('a number edit past double precision cannot read as unchanged', () => {
  const anchor = bound('{"v":9007199254740992.0}', jsonSelector('/v'));
  // Binding the lossy form is refused outright, so no pair can silently agree.
  const result = evaluateClaimAnchor(anchor, bytesOf('{"v":9007199254740993.0}'));
  assert.notEqual(result.outcome, 'current');
  assert.notEqual(result.outcome, 'qualified');
});

test('deeply nested JSON returns a conflict instead of throwing', () => {
  const deep = `${'['.repeat(5000)}1${']'.repeat(5000)}`;
  const result = resolveClaimSelector(bytesOf(deep), jsonSelector(''));
  assert.deepEqual(result, { ok: false, outcome: 'conflict', detail: 'json_not_i_json' });
});

test('pointer traversal never reaches the prototype chain', () => {
  const doc = JSON.stringify({ a: 1 });
  for (const pointer of ['/__proto__', '/constructor', '/toString']) {
    assert.equal(resolveClaimSelector(bytesOf(doc), jsonSelector(pointer)).ok, false, pointer);
  }
  assert.equal(resolveClaimSelector(bytesOf('{"a":[1]}'), jsonSelector('/a/length')).ok, false);
  // A genuine own member of that name still resolves.
  assert.equal(resolveClaimSelector(bytesOf('{"__proto__":"v"}'), jsonSelector('/__proto__')).ok, true);
});

test('deleting an anchored section does not let a later twin inherit its occurrence', () => {
  const doc = '# Doc\n\n## Evidence\n\nORIGINAL\n\n## Evidence\n\nOTHER\n';
  const anchor = bound(doc, mdSelector(['Doc', 'Evidence'], 1));
  // The second section is byte-identical to the first after the edit, so the
  // selected digest alone cannot tell that the anchored one is gone.
  const removed = '# Doc\n\n## Evidence\n\nORIGINAL\n';
  const result = evaluateClaimAnchor(anchor, bytesOf(removed));
  assert.notEqual(result.outcome, 'current');
  assert.notEqual(result.outcome, 'qualified');
  assert.equal(result.requiresRevalidation, true);
});

test('the match count is part of the envelope, so a new twin section is not silent', () => {
  const doc = '# Doc\n\n## Evidence\n\nbody\n\n## Retention\n\nr\n';
  const anchor = bound(doc, mdSelector(['Doc', 'Evidence'], 1));
  // The twin is appended past Retention, so the anchored section's own bytes
  // are untouched and only the envelope can report the new ambiguity.
  const twinAdded = `${doc}\n## Evidence\n\nrival\n`;
  assert.deepEqual(evaluateClaimAnchor(anchor, bytesOf(twinAdded)), {
    outcome: 'stale',
    requiresRevalidation: true,
    detail: 'context_digest_changed',
  });
});

test('the binding record is an immutable snapshot of its selector', () => {
  const ancestry = ['Nous', 'Evidence'];
  const anchor = bound(MD, mdSelector(ancestry));
  ancestry[1] = 'Retention';
  assert.equal(evaluateClaimAnchor(anchor, bytesOf(MD)).outcome, 'current');
});
