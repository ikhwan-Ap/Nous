import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ORIENTATION_RECORD_MAPPING_CONTRACT,
  ORIENTATION_MAPPED_PRIORITY,
  ORIENTATION_MAPPED_INCLUSION_REASON,
  ORIENTATION_RECORD_MAPPING_REFUSALS,
  ORIENTATION_RECORD_MAPPING_INPUT_KEYS,
  ORIENTATION_DEGRADED_GROUP_MAX,
  mapOverviewToOrientationRecords,
  type OrientationRecordMappingInput,
  type OrientationRecordMappingResult,
} from '../orientation-record-mapping.js';
import {
  K4_KNOWLEDGE_OVERVIEW_CONTRACT,
  KNOWLEDGE_OVERVIEW_KEYS,
  OVERVIEW_ITEM_KEYS,
  OVERVIEW_DEGRADED_GROUP_KEYS,
  OVERVIEW_ITEM_MAX,
  OVERVIEW_ANSWER_MAX,
  OVERVIEW_MAX_BYTES,
  type KnowledgeOverview,
  type OverviewDegradedGroup,
  type OverviewItem,
} from '../../knowledge/knowledge-overview.js';
import { compileOrientation } from '../orientation-compiler.js';

const LIFECYCLE_PROJECT_ID = 'hermes';
const PROJECT_UUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const OTHER_UUID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
let seed = 0;
const digest = (): string => (++seed).toString(16).padStart(64, '0');
const knowledgeId = (): string => `know_${(++seed).toString(16).padStart(32, '0')}`;

function item(overrides: Partial<OverviewItem> = {}): OverviewItem {
  return {
    projectId: PROJECT_UUID,
    knowledgeId: knowledgeId(),
    contextId: 'ctx.core',
    knowledgeKind: 'constraint',
    normalizedLocalKey: 'bounded_worktrees',
    outcome: 'answered',
    versionNo: 3,
    tier: 'A',
    reviewerClearance: 'user',
    durableAuthority: true,
    statementDigest: digest(),
    sourceDigest: digest(),
    blocksAcceptance: false,
    authorityClass: 'descriptive_knowledge',
    ...overrides,
  };
}

function group(overrides: Partial<OverviewDegradedGroup> = {}): OverviewDegradedGroup {
  return { outcome: 'unknown', nextAction: 'schedule_review', attention: 'review', count: 1, ...overrides };
}

function overview(overrides: Partial<KnowledgeOverview> = {}): KnowledgeOverview {
  const items = overrides.items ?? [];
  const degraded = overrides.degraded ?? [];
  const itemCount = Array.isArray(items) ? items.length : 0;
  const degradedCount = Array.isArray(degraded) ? degraded.reduce((n, g) => {
    const count = g?.count;
    return n + (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : 0);
  }, 0) : 0;
  const ranks = ['none', 'review', 'reconcile', 'blocked'] as const;
  const attention = Array.isArray(degraded) ? degraded.reduce<(typeof ranks)[number]>((worst, g) => {
    const candidate = g?.attention;
    return typeof candidate === 'string' && ranks.includes(candidate as never)
      && ranks.indexOf(candidate as never) > ranks.indexOf(worst) ? candidate as never : worst;
  }, 'none') : 'none';
  return {
    contractVersion: K4_KNOWLEDGE_OVERVIEW_CONTRACT,
    projectId: PROJECT_UUID,
    items,
    degraded,
    attention,
    consideredCount: itemCount + degradedCount,
    authoritativeCount: itemCount,
    degradedCount,
    truncated: false,
    truncationReason: null,
    ...overrides,
  };
}

function input(source: KnowledgeOverview = overview()): OrientationRecordMappingInput {
  return { lifecycleProjectId: LIFECYCLE_PROJECT_ID, overview: source };
}
function ok(result: OrientationRecordMappingResult) {
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error('unreachable');
  return result.value;
}
function refuse(result: OrientationRecordMappingResult, code: string) {
  assert.equal(result.ok, false, JSON.stringify(result));
  if (result.ok) throw new Error('unreachable');
  assert.equal(result.code, code);
  assert.ok(result.errors.length > 0);
  assert.equal((result as unknown as { value?: unknown }).value, undefined);
  return result;
}

test('v2 contract has no caller authority surface', () => {
  assert.equal(ORIENTATION_RECORD_MAPPING_CONTRACT, 'context_orientation_record_mapping/v2');
  assert.deepEqual([...ORIENTATION_RECORD_MAPPING_INPUT_KEYS], ['lifecycleProjectId', 'overview']);
  assert.deepEqual([...ORIENTATION_RECORD_MAPPING_REFUSALS], ['mapping_input_invalid']);
  assert.equal(ORIENTATION_MAPPED_PRIORITY, 'P2');
  assert.equal(ORIENTATION_MAPPED_INCLUSION_REASON, 'exact_knowledge');
  assert.equal(ORIENTATION_DEGRADED_GROUP_MAX, 50);
});

test('caller cannot supply or mint authorityClass', () => {
  const source = overview({ items: [item()] });
  refuse(mapOverviewToOrientationRecords({
    ...input(source),
    authorityDecisions: [{ knowledgeId: source.items[0]!.knowledgeId, authorityClass: 'normative_knowledge' }],
  } as never), 'mapping_input_invalid');
  refuse(mapOverviewToOrientationRecords({ ...input(source), authorityClass: 'descriptive_knowledge' } as never), 'mapping_input_invalid');
});

test('eligible exact items emit P2 records verbatim with source-native authority', () => {
  const exact = item({ versionNo: 42, statementDigest: 'a'.repeat(64), authorityClass: 'descriptive_knowledge' });
  const value = ok(mapOverviewToOrientationRecords(input(overview({ items: [exact] }))));
  assert.deepEqual(value.records, [{
    projectId: LIFECYCLE_PROJECT_ID,
    recordId: exact.knowledgeId,
    version: 42,
    digest: 'a'.repeat(64),
    priority: 'P2',
    authorityClass: 'descriptive_knowledge',
    inclusionReasons: ['exact_knowledge'],
  }]);
  assert.equal(value.mappedCount, 1);
});

test('old v1 overview and any non-descriptive authority class refuse', () => {
  refuse(mapOverviewToOrientationRecords(input({ ...overview(), contractVersion: 'knowledge_overview/v1' } as never)), 'mapping_input_invalid');
  refuse(mapOverviewToOrientationRecords(input(overview({ items: [item({ authorityClass: 'normative_knowledge' as never })] }))), 'mapping_input_invalid');
  refuse(mapOverviewToOrientationRecords(input(overview({ items: [item({ authorityClass: 'decision' as never })] }))), 'mapping_input_invalid');
});

test('swapped version/digest tuple cannot pass item validation', () => {
  refuse(mapOverviewToOrientationRecords(input(overview({ items: [item({ versionNo: 'a'.repeat(64) as never, statementDigest: 42 as never })] }))), 'mapping_input_invalid');
});

test('P2 mapping remains compiler-incomplete without independent P0', () => {
  const mapped = ok(mapOverviewToOrientationRecords(input(overview({ items: [item()] }))));
  const compiled = compileOrientation({
    projectId: LIFECYCLE_PROJECT_ID,
    purpose: 'orientation',
    sourceStateDigest: 'sha256:' + 'a'.repeat(64),
    records: mapped.records,
  });
  assert.equal(compiled.ok, false);
  if (compiled.ok) throw new Error('unreachable');
  assert.match(compiled.errors[0]!.message, /P0/);
});

test('empty overview succeeds with zero records', () => {
  const value = ok(mapOverviewToOrientationRecords(input()));
  assert.deepEqual(value, {
    contractVersion: ORIENTATION_RECORD_MAPPING_CONTRACT,
    records: [], mappedCount: 0, degradedGroupCount: 0, degradedCount: 0,
  });
});

test('degraded-only overview succeeds but produces no records', () => {
  const source = overview({ degraded: [group({ count: 4 }), group({ outcome: 'conflict', attention: 'blocked', count: 2 })] });
  const value = ok(mapOverviewToOrientationRecords(input(source)));
  assert.deepEqual(value.records, []);
  assert.equal(value.mappedCount, 0);
  assert.equal(value.degradedGroupCount, 2);
  assert.equal(value.degradedCount, 6);
});

test('UUID/TEXT namespaces remain separate even when no records emit', () => {
  refuse(mapOverviewToOrientationRecords({ lifecycleProjectId: PROJECT_UUID, overview: overview() }), 'mapping_input_invalid');
  refuse(mapOverviewToOrientationRecords({ lifecycleProjectId: PROJECT_UUID.toUpperCase(), overview: overview() }), 'mapping_input_invalid');
  for (const bad of ['', 'has space', 'has/slash', 'a'.repeat(161)]) {
    refuse(mapOverviewToOrientationRecords({ lifecycleProjectId: bad, overview: overview() }), 'mapping_input_invalid');
  }
});

test('every overview key is required and type checked', () => {
  const valid = overview();
  for (const key of KNOWLEDGE_OVERVIEW_KEYS) {
    const missing: Record<string, unknown> = { ...valid }; delete missing[key];
    refuse(mapOverviewToOrientationRecords({ lifecycleProjectId: LIFECYCLE_PROJECT_ID, overview: missing as never }), 'mapping_input_invalid');
    const corrupt = { ...valid, [key]: Symbol(key) };
    refuse(mapOverviewToOrientationRecords({ lifecycleProjectId: LIFECYCLE_PROJECT_ID, overview: corrupt as never }), 'mapping_input_invalid');
  }
});

test('every item key is required and type checked', () => {
  const valid = item();
  for (const key of OVERVIEW_ITEM_KEYS) {
    const missing: Record<string, unknown> = { ...valid }; delete missing[key];
    refuse(mapOverviewToOrientationRecords(input(overview({ items: [missing as never] }))), 'mapping_input_invalid');
    refuse(mapOverviewToOrientationRecords(input(overview({ items: [{ ...valid, [key]: Symbol(key) } as never] }))), 'mapping_input_invalid');
  }
});

test('five-field fabricated item refuses before authority refusal', () => {
  const valid = item();
  const fabricated = {
    projectId: PROJECT_UUID, knowledgeId: valid.knowledgeId, outcome: 'answered',
    versionNo: valid.versionNo, statementDigest: valid.statementDigest,
  };
  refuse(mapOverviewToOrientationRecords(input(overview({ items: [fabricated as never] }))), 'mapping_input_invalid');
});

test('unknown nested keys and foreign item project refuse', () => {
  refuse(mapOverviewToOrientationRecords(input(overview({ items: [{ ...item(), extra: true } as never] }))), 'mapping_input_invalid');
  refuse(mapOverviewToOrientationRecords(input(overview({ degraded: [{ ...group(), extra: true } as never] }))), 'mapping_input_invalid');
  refuse(mapOverviewToOrientationRecords(input(overview({ items: [item({ projectId: OTHER_UUID })] }))), 'mapping_input_invalid');
});

test('item bounds and source-native field vocabularies refuse malformed values', () => {
  const cases: Partial<OverviewItem>[] = [
    { knowledgeId: 'know_short' }, { versionNo: 0 }, { versionNo: 10_001 },
    { statementDigest: 'A'.repeat(64) }, { sourceDigest: 'x' },
    { contextId: 'bad path' }, { knowledgeKind: 'decision' as never },
    { normalizedLocalKey: '' }, { normalizedLocalKey: 'x'.repeat(1_001) },
    { outcome: 'qualified' as never }, { tier: 'D' as never },
    { reviewerClearance: 'admin' as never }, { durableAuthority: 1 as never },
    { blocksAcceptance: 'false' as never },
  ];
  for (const bad of cases) refuse(mapOverviewToOrientationRecords(input(overview({ items: [item(bad)] }))), 'mapping_input_invalid');
});

test('item cap and duplicate identity refuse', () => {
  refuse(mapOverviewToOrientationRecords(input(overview({ items: Array.from({ length: OVERVIEW_ITEM_MAX + 1 }, () => item()) }))), 'mapping_input_invalid');
  const id = knowledgeId();
  refuse(mapOverviewToOrientationRecords(input(overview({ items: [item({ knowledgeId: id }), item({ knowledgeId: id })] }))), 'mapping_input_invalid');
});

test('degraded group keys and fields are complete', () => {
  const valid = group();
  for (const key of OVERVIEW_DEGRADED_GROUP_KEYS) {
    const missing: Record<string, unknown> = { ...valid }; delete missing[key];
    refuse(mapOverviewToOrientationRecords(input(overview({ degraded: [missing as never] }))), 'mapping_input_invalid');
    refuse(mapOverviewToOrientationRecords(input(overview({ degraded: [{ ...valid, [key]: Symbol(key) } as never] }))), 'mapping_input_invalid');
  }
});

test('degraded vocabularies, counts, duplicates, and producer-derived group cap refuse', () => {
  const badGroups: Partial<OverviewDegradedGroup>[] = [
    { outcome: 'answered' }, { outcome: 'constructor' as never },
    { nextAction: 'constructor' as never }, { attention: 'none' },
    { count: 0 }, { count: -1 }, { count: 1.5 }, { count: OVERVIEW_ANSWER_MAX + 1 },
  ];
  for (const bad of badGroups) refuse(mapOverviewToOrientationRecords(input(overview({ degraded: [group(bad)] }))), 'mapping_input_invalid');
  refuse(mapOverviewToOrientationRecords(input(overview({ degraded: [group(), group()] }))), 'mapping_input_invalid');
  const tooMany = Array.from({ length: ORIENTATION_DEGRADED_GROUP_MAX + 1 }, (_, n) =>
    group({ outcome: n % 2 ? 'unknown' : 'conflict', nextAction: n % 2 ? 'schedule_review' : 'resolve_conflict' }));
  refuse(mapOverviewToOrientationRecords(input(overview({ degraded: tooMany }))), 'mapping_input_invalid');
});

test('overview aggregate and truncation invariants refuse fabricated values', () => {
  const cases: Partial<KnowledgeOverview>[] = [
    { attention: 'quiet' as never }, { consideredCount: -1 },
    { consideredCount: OVERVIEW_ANSWER_MAX + 1 }, { authoritativeCount: -1 },
    { degradedCount: -1 }, { truncated: 'false' as never },
    { truncationReason: 'other' as never }, { truncated: false, truncationReason: 'item_cap' },
    { truncated: true, truncationReason: null },
    { consideredCount: 1, authoritativeCount: 1, degradedCount: 1 },
  ];
  for (const bad of cases) refuse(mapOverviewToOrientationRecords(input(overview(bad))), 'mapping_input_invalid');
});

test('untruncated overview cannot hide authoritative items', () => {
  const source = overview({
    items: [],
    consideredCount: 1,
    authoritativeCount: 1,
    degradedCount: 0,
    truncated: false,
    truncationReason: null,
  });
  refuse(mapOverviewToOrientationRecords(input(source)), 'mapping_input_invalid');
});

test('item-cap overview requires a full 32-item visible prefix', () => {
  const emptyHidden = overview({
    items: [],
    consideredCount: 1,
    authoritativeCount: 1,
    truncated: true,
    truncationReason: 'item_cap',
  });
  refuse(mapOverviewToOrientationRecords(input(emptyHidden)), 'mapping_input_invalid');

  const shortItems = Array.from({ length: OVERVIEW_ITEM_MAX - 1 }, () => item());
  const short = overview({
    items: shortItems,
    consideredCount: OVERVIEW_ITEM_MAX,
    authoritativeCount: OVERVIEW_ITEM_MAX,
    truncated: true,
    truncationReason: 'item_cap',
  });
  refuse(mapOverviewToOrientationRecords(input(short)), 'mapping_input_invalid');
});

test('item-cap shape exceeding serialized ceiling refuses as impossible producer state', () => {
  const items = Array.from({ length: OVERVIEW_ITEM_MAX }, () => item({
    contextId: 'c',
    normalizedLocalKey: 'k'.repeat(1_000),
  }));
  const source = overview({
    items,
    consideredCount: OVERVIEW_ITEM_MAX + 1,
    authoritativeCount: OVERVIEW_ITEM_MAX + 1,
    truncated: true,
    truncationReason: 'item_cap',
  });
  assert.ok(Buffer.byteLength(JSON.stringify(source), 'utf8') > OVERVIEW_MAX_BYTES);
  refuse(mapOverviewToOrientationRecords(input(source)), 'mapping_input_invalid');
});

test('producer-shaped byte-cap emits its complete visible prefix', () => {
  // Final serialized body is expected below the cap: K4 drops from its tail
  // until the surviving prefix fits. Structural proof is authoritativeCount >
  // visible item count, not that the already-trimmed body remains oversized.
  const source = overview({
    items: [item()],
    consideredCount: 2,
    authoritativeCount: 2,
    truncated: true,
    truncationReason: 'byte_cap',
  });
  assert.ok(Buffer.byteLength(JSON.stringify(source), 'utf8') < OVERVIEW_MAX_BYTES);
  assert.equal(ok(mapOverviewToOrientationRecords(input(source))).mappedCount, 1);
});

test('producer-shaped item-cap maps its complete 32-item visible prefix', () => {
  // Realistic unpadded items: the full OVERVIEW_ITEM_MAX prefix stays under the
  // serialized ceiling, so this exercises the item_cap ACCEPT path rather than
  // the impossible-producer refusal covered above.
  const items = Array.from({ length: OVERVIEW_ITEM_MAX }, () => item());
  const source = overview({
    items,
    consideredCount: OVERVIEW_ITEM_MAX + 1,
    authoritativeCount: OVERVIEW_ITEM_MAX + 1,
    truncated: true,
    truncationReason: 'item_cap',
  });
  assert.ok(Buffer.byteLength(JSON.stringify(source), 'utf8') < OVERVIEW_MAX_BYTES);

  const value = ok(mapOverviewToOrientationRecords(input(source)));
  assert.equal(value.mappedCount, OVERVIEW_ITEM_MAX);
  assert.equal(value.records.length, OVERVIEW_ITEM_MAX);
  assert.deepEqual(value.records, items.map((visible) => ({
    projectId: LIFECYCLE_PROJECT_ID,
    recordId: visible.knowledgeId,
    version: visible.versionNo,
    digest: visible.statementDigest,
    priority: 'P2',
    authorityClass: 'descriptive_knowledge',
    inclusionReasons: ['exact_knowledge'],
  })));
});

const TRAPS = ['getPrototypeOf', 'ownKeys', 'getOwnPropertyDescriptor', 'get'] as const;
function hostile<T extends object>(target: T, trap: (typeof TRAPS)[number]): T {
  return new Proxy(target, { [trap]: () => { throw new Error(`hostile ${trap}`); } } as ProxyHandler<T>);
}
test('hostile and revoked proxies fail closed without throwing', () => {
  for (const trap of TRAPS) {
    const request = hostile(input(), trap);
    assert.doesNotThrow(() => mapOverviewToOrientationRecords(request as never));
    refuse(mapOverviewToOrientationRecords(request as never), 'mapping_input_invalid');
    const source = overview();
    const request2 = { lifecycleProjectId: LIFECYCLE_PROJECT_ID, overview: hostile(source, trap) };
    assert.doesNotThrow(() => mapOverviewToOrientationRecords(request2 as never));
    refuse(mapOverviewToOrientationRecords(request2 as never), 'mapping_input_invalid');
  }
  const revoked = Proxy.revocable(input(), {}); revoked.revoke();
  assert.doesNotThrow(() => mapOverviewToOrientationRecords(revoked.proxy as never));
  refuse(mapOverviewToOrientationRecords(revoked.proxy as never), 'mapping_input_invalid');
});

test('non-plain, sparse, accessor-hostile input fails closed', () => {
  for (const bad of [null, undefined, 0, 'x', [], () => undefined])
    refuse(mapOverviewToOrientationRecords(bad as never), 'mapping_input_invalid');
  const sparse: unknown[] = []; sparse.length = 2;
  refuse(mapOverviewToOrientationRecords(input(overview({ items: sparse as never }))), 'mapping_input_invalid');
  const accessor = { ...input(), get overview(): never { throw new Error('hostile'); } };
  assert.doesNotThrow(() => mapOverviewToOrientationRecords(accessor as never));
  refuse(mapOverviewToOrientationRecords(accessor as never), 'mapping_input_invalid');
});

const MODULE_PATH = fileURLToPath(new URL('../orientation-record-mapping.ts', import.meta.url));
const SOURCE = readFileSync(MODULE_PATH, 'utf8');
const CODE = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
test('mapper stays synchronous, pure, and free of caller authority input', () => {
  assert.doesNotMatch(CODE, /async function|await |Promise<|\bthrow\b/);
  assert.doesNotMatch(CODE, /authorityDecisions|MappableAuthorityClass/);
  assert.doesNotMatch(CODE, /node:fs|node:child_process|node:http|fetch\(|client\.query|\bPool\b/);
  assert.doesNotMatch(CODE, /process\.env|Date\.now|Math\.random|anthropic|openai|tokenizer/i);
  const result = mapOverviewToOrientationRecords(input());
  assert.equal(typeof (result as unknown as { then?: unknown }).then, 'undefined');
});

function walk(root: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(root)) {
    const full = `${root}/${name}`;
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.tsx?$/.test(full)) out.push(full);
  }
  return out;
}
test('slice has exactly two production importers: orientation composition and the task adapter', () => {
  const root = fileURLToPath(new URL('../../../../..', import.meta.url));
  const norm = (s: string): string => s.replace(/\\/g, '/').replace(/\/+/g, '/');
  const self = norm(fileURLToPath(import.meta.url));
  const module = norm(MODULE_PATH);
  const callers = [...walk(`${root}/architecture/src`), ...walk(`${root}/src`)].filter((file) => {
    const path = norm(file);
    if (path === self || path === module || path.includes('/__tests__/')) return false;
    const body = readFileSync(file, 'utf8');
    return body.includes('orientation-record-mapping') || body.includes('mapOverviewToOrientationRecords');
  }).map((file) => norm(file).slice(norm(root).replace(/\/$/, '').length + 1));
  assert.deepEqual(callers, [
    'architecture/src/lib/context/mandatory-orientation-projection.ts',
    'architecture/src/lib/context/task-record-mapping.ts',
  ]);
});
