import assert from 'node:assert/strict';
import test from 'node:test';
import {
  NEUTRAL_APPROVABLE_OPERATIONS,
  NEUTRAL_FACADE_MODES,
  NEUTRAL_FACADE_MODE_EFFECTS,
  authorizeNeutralFacadeCall,
  parseNeutralApprovedOperations,
  resolveNeutralProtectedOperation,
} from '../facades/policy.js';

test('neutral facade policy allows read and explicit authorization modes', () => {
  for (const [tool, args] of [
    ['authorize_action', { mode: 'action', action: 'review repository' }],
    ['workspace', { mode: 'summary' }],
    ['authority', { mode: 'search' }],
    ['answer_guard', { mode: 'critique' }],
    ['repo', { mode: 'status' }],
    ['graph', { mode: 'query' }],
    ['evidence', { mode: 'inspect' }],
    ['memory', { mode: 'recall' }],
    ['orchestrate', {}],
    ['job_status', { mode: 'status', jobId: 'job-1' }],
  ] as const) {
    assert.deepEqual(
      authorizeNeutralFacadeCall(tool, args, 'default_agent'),
      { allowed: true },
    );
  }
});

test('neutral facade policy ignores caller approval and requires trusted startup grants', () => {
  for (const [tool, args, grant] of [
    ['workspace', { mode: 'ensure' }, 'workspace.ensure'],
    ['evidence', { mode: 'promote' }, 'evidence.promote'],
    ['memory', { mode: 'checkpoint' }, 'memory.checkpoint'],
  ] as const) {
    // Caller-controlled approval never authorizes a protected operation.
    assert.deepEqual(
      authorizeNeutralFacadeCall(tool, { ...args, pmApproved: true }, 'default_agent'),
      { allowed: false, reason: 'pm_approval_required' },
    );
    // Trusted-startup grant authorizes the protected operation.
    assert.deepEqual(
      authorizeNeutralFacadeCall(tool, args, 'default_agent', new Set([grant])),
      { allowed: true },
    );
    // A non-protected operation key is not the grant.
    assert.deepEqual(
      authorizeNeutralFacadeCall(tool, args, 'default_agent', new Set(['workspace.summary'])),
      { allowed: false, reason: 'pm_approval_required' },
    );
    // No grant at all denies the protected operation.
    assert.deepEqual(
      authorizeNeutralFacadeCall(tool, args, 'default_agent'),
      { allowed: false, reason: 'pm_approval_required' },
    );
  }
});

test('neutral approval parser accepts only exact startup operation keys', () => {
  assert.deepEqual(
    [...parseNeutralApprovedOperations(
      'workspace.ensure, evidence.promote,memory.checkpoint,job_status.cancel',
    )],
    ['workspace.ensure', 'evidence.promote', 'memory.checkpoint'],
  );
  assert.deepEqual(
    [...parseNeutralApprovedOperations(
      'workspace.*, workspace.ensure ,workspace.ensure,route_request.detect',
    )],
    ['workspace.ensure'],
  );
  assert.deepEqual([...parseNeutralApprovedOperations(undefined)], []);
});

test('neutral facade policy enforces audience independently of caller arguments', () => {
  assert.deepEqual(
    authorizeNeutralFacadeCall(
      'submit_result',
      { audience: 'host_adapter', pmApproved: true },
      'default_agent',
    ),
    { allowed: false, reason: 'neutral_audience_forbidden' },
  );
  assert.deepEqual(
    authorizeNeutralFacadeCall('submit_result', {}, 'host_adapter'),
    { allowed: true },
  );
  assert.deepEqual(
    authorizeNeutralFacadeCall('route_request', { mode: 'detect' }, 'default_agent'),
    { allowed: false, reason: 'neutral_audience_forbidden' },
  );
  assert.deepEqual(
    authorizeNeutralFacadeCall('route_request', { mode: 'detect' }, 'diagnostic'),
    { allowed: true },
  );
});

test('neutral facade policy rejects undeclared arguments such as includeForgotten', () => {
  assert.deepEqual(
    authorizeNeutralFacadeCall(
      'memory',
      { mode: 'recall', query: 'anything', includeForgotten: true },
      'default_agent',
    ),
    { allowed: false, reason: 'neutral_argument_forbidden' },
  );
  assert.deepEqual(
    authorizeNeutralFacadeCall(
      'memory',
      { mode: 'recall', query: 'anything' },
      'default_agent',
    ),
    { allowed: true },
  );
  assert.deepEqual(
    authorizeNeutralFacadeCall(
      'job_status',
      { mode: 'status', jobId: 'job-1', pmApproved: true },
      'default_agent',
    ),
    { allowed: false, reason: 'neutral_argument_forbidden' },
  );
});

// Structural guarantee: the mutating-mode set and the approvable-operation map
// are one declaration, so a new mutating mode cannot be added without its
// approval key. Previously the mapping lived in an if/else chain that silently
// treated an unmapped mutating mode as unprotected.
test('every declared mutating mode has an approvable operation key', () => {
  const mutating: string[] = [];
  for (const [facade, modes] of Object.entries(NEUTRAL_FACADE_MODE_EFFECTS)) {
    for (const [mode, effect] of Object.entries(modes)) {
      if (effect !== 'mutating') continue;
      const operation = `${facade}.${mode}`;
      mutating.push(operation);
      assert.equal(
        NEUTRAL_APPROVABLE_OPERATIONS.has(operation),
        true,
        `${operation} is mutating but has no approvable operation key`,
      );
      assert.equal(
        resolveNeutralProtectedOperation(facade, mode),
        operation,
        `${operation} must resolve to its own protected operation key`,
      );
    }
  }
  assert.deepEqual(
    mutating.sort(),
    [
      'evidence.promote', 'knowledge_dispatch.claim',
      'knowledge_dispatch.submit', 'memory.checkpoint', 'workspace.ensure',
    ],
  );
  // No approvable key may exist without a declared mutating mode behind it.
  assert.deepEqual([...NEUTRAL_APPROVABLE_OPERATIONS].sort(), mutating.sort());
});

// Effect declarations must cover the whole mode surface; an undeclared mode is
// an omission, and an omission must fail closed rather than default to read.
test('every declared mode has an effect classification', () => {
  for (const [facade, modes] of Object.entries(NEUTRAL_FACADE_MODES)) {
    const effects = NEUTRAL_FACADE_MODE_EFFECTS[
      facade as keyof typeof NEUTRAL_FACADE_MODE_EFFECTS
    ] as Readonly<Record<string, string>> | undefined;
    assert.notEqual(effects, undefined, `${facade} has no effect declaration`);
    for (const mode of modes) {
      assert.equal(
        typeof effects?.[mode],
        'string',
        `${facade}.${mode} has no declared effect`,
      );
    }
    assert.deepEqual(
      Object.keys(effects ?? {}).sort(),
      [...modes].sort(),
      `${facade} effect declaration drifted from its mode list`,
    );
  }
});

// Fail-closed omission: a mode that is not declared read-only is treated as
// mutating and therefore demands an approval grant it cannot have.
test('an undeclared mode effect fails closed instead of passing as read-only', () => {
  // Sanity: a declared read mode needs no grant.
  assert.deepEqual(
    authorizeNeutralFacadeCall('workspace', { mode: 'summary' }, 'default_agent'),
    { allowed: true },
  );
  // An operation key that no declared mutating mode owns is never approvable,
  // so a stale or invented grant cannot unlock anything.
  assert.equal(NEUTRAL_APPROVABLE_OPERATIONS.has('workspace.summary'), false);
  assert.equal(resolveNeutralProtectedOperation('workspace', 'summary'), null);
  assert.equal(resolveNeutralProtectedOperation('workspace', 'undeclared'), null);
  assert.equal(resolveNeutralProtectedOperation('not_a_facade', 'ensure'), null);
});

// Regression guard for the real risk: adding a mutating mode to the mode list
// without adding its approval mapping must not silently become unprotected.
test('each mutating mode still requires its own grant and rejects a neighbour grant', () => {
  for (const operation of NEUTRAL_APPROVABLE_OPERATIONS) {
    const [facade, mode] = operation.split('.');
    assert.deepEqual(
      authorizeNeutralFacadeCall(facade, { mode }, 'default_agent'),
      { allowed: false, reason: 'pm_approval_required' },
      `${operation} must require approval`,
    );
    assert.deepEqual(
      authorizeNeutralFacadeCall(facade, { mode }, 'default_agent', new Set([operation])),
      { allowed: true },
      `${operation} must accept its own grant`,
    );
    for (const other of NEUTRAL_APPROVABLE_OPERATIONS) {
      if (other === operation) continue;
      assert.deepEqual(
        authorizeNeutralFacadeCall(facade, { mode }, 'default_agent', new Set([other])),
        { allowed: false, reason: 'pm_approval_required' },
        `${operation} must not be unlocked by ${other}`,
      );
    }
  }
});

// The exported effect table is the single declaration approval policy derives
// from. Exporting the live object let any importer downgrade a mutating mode to
// 'read' and walk straight past the PM approval gate, so it must be deep-frozen.
test('exported mode effects are deep-frozen and cannot downgrade a mutating mode', () => {
  assert.equal(Object.isFrozen(NEUTRAL_FACADE_MODE_EFFECTS), true);
  for (const [facade, modes] of Object.entries(NEUTRAL_FACADE_MODE_EFFECTS)) {
    assert.equal(Object.isFrozen(modes), true, `${facade} effects must be frozen`);
  }

  const effects = NEUTRAL_FACADE_MODE_EFFECTS as unknown as
    Record<string, Record<string, string>>;

  // The attack: flip the mutating mode to read-only to skip PM approval.
  assert.throws(() => { effects.workspace.ensure = 'read'; }, TypeError);
  assert.throws(() => { effects.evidence.promote = 'read'; }, TypeError);
  assert.throws(() => { effects.memory.checkpoint = 'read'; }, TypeError);
  // Replacing a whole facade, adding a facade, or deleting one is equally denied.
  assert.throws(() => { effects.workspace = { ensure: 'read' }; }, TypeError);
  assert.throws(() => { effects.injected = { mode: 'read' }; }, TypeError);
  assert.throws(() => { delete effects.workspace; }, TypeError);
  // Adding an undeclared mutating mode must not become silently reachable.
  assert.throws(() => { effects.workspace.wipe = 'mutating'; }, TypeError);

  // Policy still fails closed after every attempted mutation.
  assert.deepEqual(NEUTRAL_FACADE_MODE_EFFECTS.workspace.ensure, 'mutating');
  assert.equal(resolveNeutralProtectedOperation('workspace', 'ensure'), 'workspace.ensure');
  assert.equal(resolveNeutralProtectedOperation('workspace', 'wipe'), null);
  assert.deepEqual(
    authorizeNeutralFacadeCall('workspace', { mode: 'ensure' }, 'default_agent'),
    { allowed: false, reason: 'pm_approval_required' },
  );
  assert.deepEqual(
    authorizeNeutralFacadeCall('workspace', { mode: 'wipe' }, 'default_agent'),
    { allowed: false, reason: 'neutral_mode_forbidden' },
  );
});

// The approvable-operation set is a live Set; a consumer that could add to it
// would mint approval keys the parser then honours as trusted startup grants.
test('exported approvable operations reject runtime mutation and stay authoritative', () => {
  const operations = NEUTRAL_APPROVABLE_OPERATIONS as Set<string>;
  const baseline = [...NEUTRAL_APPROVABLE_OPERATIONS].sort();

  // Mutating the exported set must not be possible.
  assert.throws(() => operations.add('workspace.summary'), TypeError);
  assert.throws(() => operations.delete('workspace.ensure'), TypeError);
  assert.throws(() => operations.clear(), TypeError);

  // Own-property mutator shadows are not enough: calling the prototype method
  // directly sidesteps them and would reach the underlying Set. The export must
  // not alias the private policy Set at all.
  assert.throws(
    () => Set.prototype.add.call(operations, 'workspace.summary'),
    TypeError,
  );
  assert.throws(
    () => Set.prototype.delete.call(operations, 'workspace.ensure'),
    TypeError,
  );
  assert.throws(() => Set.prototype.clear.call(operations), TypeError);

  // The declared surface is unchanged, and no invented key became approvable.
  assert.deepEqual([...NEUTRAL_APPROVABLE_OPERATIONS].sort(), baseline);
  assert.deepEqual(baseline, [
    'evidence.promote', 'knowledge_dispatch.claim',
    'knowledge_dispatch.submit', 'memory.checkpoint', 'workspace.ensure',
  ]);
  assert.equal(NEUTRAL_APPROVABLE_OPERATIONS.has('workspace.summary'), false);

  // The grant parser still refuses the key the attacker tried to mint, and the
  // legitimate grant it tried to remove still works.
  assert.deepEqual([...parseNeutralApprovedOperations('workspace.summary')], []);
  assert.deepEqual(
    [...parseNeutralApprovedOperations('workspace.ensure')],
    ['workspace.ensure'],
  );
  assert.deepEqual(
    authorizeNeutralFacadeCall('workspace', { mode: 'summary' }, 'default_agent', new Set(['workspace.summary'])),
    { allowed: true },
  );
  assert.deepEqual(
    authorizeNeutralFacadeCall('workspace', { mode: 'ensure' }, 'default_agent', new Set(['workspace.ensure'])),
    { allowed: true },
  );
});

// The read surface consumers rely on must survive the immutability wrapper.
test('exported approvable operations keep their read and iteration behaviour', () => {
  assert.equal(NEUTRAL_APPROVABLE_OPERATIONS.has('workspace.ensure'), true);
  assert.equal(NEUTRAL_APPROVABLE_OPERATIONS.has('evidence.promote'), true);
  assert.equal(NEUTRAL_APPROVABLE_OPERATIONS.has('memory.checkpoint'), true);
  assert.equal(NEUTRAL_APPROVABLE_OPERATIONS.has('knowledge_dispatch.claim'), true);
  assert.equal(NEUTRAL_APPROVABLE_OPERATIONS.has('knowledge_dispatch.submit'), true);
  assert.equal(NEUTRAL_APPROVABLE_OPERATIONS.has('not.an.operation'), false);
  assert.equal(NEUTRAL_APPROVABLE_OPERATIONS.size, 5);

  const expected = [
    'evidence.promote', 'knowledge_dispatch.claim',
    'knowledge_dispatch.submit', 'memory.checkpoint', 'workspace.ensure',
  ];
  assert.deepEqual([...NEUTRAL_APPROVABLE_OPERATIONS].sort(), expected);
  assert.deepEqual([...NEUTRAL_APPROVABLE_OPERATIONS.values()].sort(), expected);
  assert.deepEqual([...NEUTRAL_APPROVABLE_OPERATIONS.keys()].sort(), expected);
  const iterated: string[] = [];
  NEUTRAL_APPROVABLE_OPERATIONS.forEach((operation) => iterated.push(operation));
  assert.deepEqual(iterated.sort(), expected);
  const forOf: string[] = [];
  for (const operation of NEUTRAL_APPROVABLE_OPERATIONS) forOf.push(operation);
  assert.deepEqual(forOf.sort(), expected);
});

// The mode list is the allowed-mode gate. Exporting live arrays let any importer
// push an undeclared mode and make `authorizeNeutralFacadeCall` accept it.
test('exported facade modes are deep-frozen and cannot admit an undeclared mode', () => {
  assert.equal(Object.isFrozen(NEUTRAL_FACADE_MODES), true);
  for (const [facade, modes] of Object.entries(NEUTRAL_FACADE_MODES)) {
    assert.equal(Object.isFrozen(modes), true, `${facade} modes must be frozen`);
  }

  const modes = NEUTRAL_FACADE_MODES as unknown as Record<string, string[]>;

  // The attack: append an undeclared mode so the allowed-mode check passes.
  assert.throws(() => modes.workspace.push('wipe'), TypeError);
  assert.throws(() => { modes.workspace[0] = 'wipe'; }, TypeError);
  assert.throws(() => modes.workspace.pop(), TypeError);
  // Replacing, injecting, or deleting a whole facade entry is equally denied.
  assert.throws(() => { modes.workspace = ['wipe']; }, TypeError);
  assert.throws(() => { modes.injected = ['go']; }, TypeError);
  assert.throws(() => { delete modes.workspace; }, TypeError);

  // The declared surface is unchanged and the gate still fails closed.
  assert.deepEqual(
    [...NEUTRAL_FACADE_MODES.workspace].sort(),
    ['ensure', 'summary', 'tasks'],
  );
  assert.deepEqual(
    authorizeNeutralFacadeCall('workspace', { mode: 'wipe' }, 'default_agent'),
    { allowed: false, reason: 'neutral_mode_forbidden' },
  );
  // Even a forged grant for the injected mode cannot unlock it.
  assert.deepEqual(
    authorizeNeutralFacadeCall(
      'workspace', { mode: 'wipe' }, 'default_agent', new Set(['workspace.wipe']),
    ),
    { allowed: false, reason: 'neutral_mode_forbidden' },
  );
  // Declared modes still behave exactly as before.
  assert.deepEqual(
    authorizeNeutralFacadeCall('workspace', { mode: 'summary' }, 'default_agent'),
    { allowed: true },
  );
});

test('neutral facade policy rejects unknown tools and modes', () => {
  assert.deepEqual(
    authorizeNeutralFacadeCall('detect_signal', {}, 'default_agent'),
    { allowed: false, reason: 'unknown_neutral_facade' },
  );
  assert.deepEqual(
    authorizeNeutralFacadeCall('memory', { mode: 'forget' }, 'default_agent'),
    { allowed: false, reason: 'neutral_mode_forbidden' },
  );
});
