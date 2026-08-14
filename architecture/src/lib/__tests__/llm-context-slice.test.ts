import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { prepareLlmContext } from '../core/llm.js';
import {
  clearPinnedContextPacks,
  computeContextIntentDigest,
  computePackDigest,
  pinContextPack,
  buildDispatchContextLock,
  buildInProcessFrozenLock,
  buildAsyncFrozenLock,
  freezeContextAtDispatch,
  loadContextSnapshot,
  writeContextSnapshot,
  contextSnapshotPath,
  modeConsumesAsyncFreeze,
  sliceFrozenScanEvidence,
  getFrozenFileBlock,
} from '../context/context-lock.js';

test('prepareLlmContext: no slice when under budget', () => {
  const prepared = prepareLlmContext('hello world', 8000);
  assert.equal(prepared.contextTruncated, false);
  assert.equal(prepared.degraded, false);
  assert.equal(prepared.text, 'hello world');
  assert.equal(prepared.contextKeptChars, prepared.contextOriginalChars);
});

test('prepareLlmContext: flags truncated when sliced', () => {
  const big = 'x'.repeat(50_000);
  const prepared = prepareLlmContext(big, 100); // maxChars = 200
  assert.equal(prepared.contextTruncated, true);
  assert.equal(prepared.degraded, true);
  assert.equal(prepared.contextOriginalChars, 50_000);
  assert.equal(prepared.contextKeptChars, 200);
  assert.equal(prepared.text.length, 200);
});

test('context-lock: intent digest stable for same args', () => {
  const a = computeContextIntentDigest({ question: 'q', mode: 'team_review', roles: ['reviewer', 'audit'] });
  const b = computeContextIntentDigest({ question: 'q', mode: 'team_review', roles: ['reviewer', 'audit'] });
  const c = computeContextIntentDigest({ question: 'q2', mode: 'team_review', roles: ['reviewer', 'audit'] });
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.equal(a.length, 16);
});

test('context-lock: pin refuses mid-run rebuild', () => {
  clearPinnedContextPacks();
  const first = pinContextPack('case-pin-1', 'pack-v1');
  assert.equal(first.reused, false);
  const second = pinContextPack('case-pin-1', 'pack-v2-SHOULD-NOT-WIN');
  assert.equal(second.reused, true);
  assert.equal(second.context, 'pack-v1');
  assert.equal(second.digest, first.digest);
  clearPinnedContextPacks();
});

test('context-lock: dispatch honest frozen=false; in-process frozen=true', () => {
  const dispatch = buildDispatchContextLock('abcd1234abcd1234');
  assert.equal(dispatch.frozen, false);
  assert.equal(dispatch.intentDigest, 'abcd1234abcd1234');
  assert.match(String(dispatch.warning), /NOT frozen/i);

  const frozen = buildInProcessFrozenLock({ intentDigest: 'abcd1234abcd1234', digest: 'packdigest000001' });
  assert.equal(frozen.frozen, true);
  assert.equal(frozen.digest, 'packdigest000001');
  assert.equal(frozen.scope, 'in_process_job');
  assert.equal(frozen.warning, null);
});

test('context-lock: async freeze digest stable + worker loads snapshot', () => {
  clearPinnedContextPacks();
  const hermesRoot = mkdtempSync(join(tmpdir(), 'hermes-freeze-'));
  try {
    const projectSlug = 'hermes';
    const caseId = 'case-freeze-stable-1';
    const intentDigest = computeContextIntentDigest({
      question: 'review context lock',
      mode: 'team_review',
      projectSlug,
      roles: ['reviewer', 'audit'],
      evidenceMode: 'packet_only',
    });
    const packText = ['## Case Packet', 'review context lock', '## Evidence', 'stable-body-v1'].join('\n');
    const frozen = freezeContextAtDispatch({
      hermesRoot,
      projectSlug,
      caseId,
      intentDigest,
      context: packText,
      contextTruncated: false,
      evidenceMode: 'packet_only',
      mode: 'team_review',
      question: 'review context lock',
    });
    assert.equal(frozen.ok, true);
    if (!frozen.ok) return;
    assert.equal(frozen.contextLock.frozen, true);
    assert.equal(frozen.contextLock.warning, null);
    assert.equal(frozen.contextLock.intentDigest, intentDigest);
    assert.equal(frozen.contextLock.digest, computePackDigest(packText));
    assert.ok(frozen.snapshotPath);
    assert.ok(existsSync(frozen.snapshotPath));

    // Digest stability: rewrite same content → same digest
    const again = freezeContextAtDispatch({
      hermesRoot,
      projectSlug,
      caseId: 'case-freeze-stable-2',
      intentDigest,
      context: packText,
      contextTruncated: false,
      evidenceMode: 'packet_only',
      mode: 'team_review',
      question: 'review context lock',
    });
    assert.equal(again.ok, true);
    if (!again.ok) return;
    assert.equal(again.contextLock.digest, frozen.contextLock.digest);

    // Worker loads snapshot (cross-process analog: clear in-memory pins first)
    clearPinnedContextPacks();
    const loaded = loadContextSnapshot(frozen.snapshotPath);
    assert.ok(loaded);
    assert.equal(loaded!.context, packText);
    assert.equal(loaded!.digest, frozen.contextLock.digest);
    const pinnedFromSnap = pinContextPack(caseId, loaded!.context);
    assert.equal(pinnedFromSnap.digest, frozen.contextLock.digest);
    assert.equal(pinnedFromSnap.context, packText);

    // Live rebuild attempt after pin must not win
    const refused = pinContextPack(caseId, 'LIVE-REBUILD-SHOULD-NOT-WIN');
    assert.equal(refused.reused, true);
    assert.equal(refused.context, packText);
  } finally {
    clearPinnedContextPacks();
    rmSync(hermesRoot, { recursive: true, force: true });
  }
});

test('context-lock: async freeze propagates contextTruncated; refuses tampered snapshot', () => {
  clearPinnedContextPacks();
  const hermesRoot = mkdtempSync(join(tmpdir(), 'hermes-freeze-trunc-'));
  try {
    const written = writeContextSnapshot(hermesRoot, 'hermes', {
      caseId: 'case-trunc-1',
      projectSlug: 'hermes',
      intentDigest: 'intentdigest0001',
      context: 'truncated-pack-body',
      contextTruncated: true,
      mode: 'team_review',
    });
    assert.equal(written.snapshot.contextTruncated, true);
    const lock = buildAsyncFrozenLock({
      intentDigest: 'intentdigest0001',
      digest: written.digest,
      snapshotPath: written.snapshotPath,
      contextTruncated: true,
    });
    assert.equal(lock.frozen, true);
    assert.equal(lock.contextTruncated, true);
    assert.equal(lock.warning, null);

    // Tamper file → load refuses (never fake frozen content)
    const path = contextSnapshotPath(hermesRoot, 'hermes', 'case-trunc-1');
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    raw.context = 'TAMPERED';
    writeFileSync(path, JSON.stringify(raw), 'utf8');
    assert.equal(loadContextSnapshot(path), null);

    // Empty freeze → honest frozen=false
    const empty = freezeContextAtDispatch({
      hermesRoot,
      projectSlug: 'hermes',
      caseId: 'case-empty',
      intentDigest: 'intentdigest0001',
      context: '   ',
    });
    assert.equal(empty.ok, false);
    assert.equal(empty.contextLock.frozen, false);
    assert.match(String(empty.contextLock.warning), /failed|empty/i);
  } finally {
    clearPinnedContextPacks();
    rmSync(hermesRoot, { recursive: true, force: true });
  }
});

test('context-lock: file_review/batch_audit consumable + scan sidecar slice', () => {
  clearPinnedContextPacks();
  assert.equal(modeConsumesAsyncFreeze('file_review'), true);
  assert.equal(modeConsumesAsyncFreeze('batch_audit'), true);
  assert.equal(modeConsumesAsyncFreeze('team_review'), true);
  assert.equal(modeConsumesAsyncFreeze('unknown_mode'), false);

  const hermesRoot = mkdtempSync(join(tmpdir(), 'hermes-freeze-scan-'));
  try {
    const scan = {
      files: ['a.ts', 'b.ts'],
      evidence: '### a.ts\na\n\n---\n\n### b.ts\nb',
      completeness: { complete: true, requestedFiles: 2, fullFiles: 2, summarizedFiles: 0, truncatedFiles: 0, omittedFiles: 0 },
      fileBlocks: [
        { path: 'a.ts', content: '### a.ts\na', status: 'full' },
        { path: 'b.ts', content: '### b.ts\nb', status: 'full' },
      ],
    };
    const frozen = freezeContextAtDispatch({
      hermesRoot,
      projectSlug: 'hermes',
      caseId: 'case-scan-1',
      intentDigest: 'intentdigestscan01',
      context: '## Case Packet\nscan freeze\n\n## Scanned Files Evidence\n\n' + scan.evidence,
      mode: 'file_review',
      scan,
    });
    assert.equal(frozen.ok, true);
    if (!frozen.ok) return;
    assert.equal(frozen.contextLock.frozen, true);
    const loaded = loadContextSnapshot(frozen.snapshotPath);
    assert.ok(loaded?.scan?.fileBlocks?.length === 2);
    assert.equal(getFrozenFileBlock(loaded!.scan, 'a.ts')?.content, '### a.ts\na');
    const sliced = sliceFrozenScanEvidence(loaded!.scan, ['b.ts', 'missing.ts']);
    assert.deepEqual(sliced.found, ['b.ts']);
    assert.deepEqual(sliced.missing, ['missing.ts']);
    assert.match(sliced.evidence, /### b\.ts/);

    const liveLock = buildAsyncFrozenLock({
      intentDigest: 'intentdigestscan01',
      digest: frozen.contextLock.digest!,
      snapshotPath: frozen.snapshotPath,
      liveEvidenceAppended: true,
    });
    assert.equal(liveLock.frozen, true);
    assert.equal(liveLock.liveEvidenceAppended, true);
    assert.match(String(liveLock.warning), /liveEvidenceAppended/i);
  } finally {
    clearPinnedContextPacks();
    rmSync(hermesRoot, { recursive: true, force: true });
  }
});
