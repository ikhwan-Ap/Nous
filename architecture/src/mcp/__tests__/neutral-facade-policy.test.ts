import assert from 'node:assert/strict';
import test from 'node:test';
import {
  authorizeNeutralFacadeCall,
  parseNeutralApprovedOperations,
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
