/**
 * Shared nous_local_host/v1 fixture parity — TypeScript side.
 *
 * One shared file pins representative wire messages. The production bridge
 * validates replies and constructs outgoing requests; the production reducers
 * recognize or ignore events/output. Rust checks the same messages through
 * serde in src-tauri/src/contract_fixtures.rs. Covered renames/removals fail;
 * enum additions need new fixtures and are not automatically detected here.
 *
 * Rust round-trip is shape proof, not semantic admission or a byte-size gate.
 * Reducer recognition below is not full state-machine proof: host-session.test.ts
 * owns field-level transitions. The unsupported request fixture is Rust-only;
 * valid request fixtures are compared with actual host_control invocation args.
 */
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { readFileSync } from 'node:fs';
import { connectHostBridge, type HostOperation, type HostOperationBody, type HostRuntime } from './host-bridge';
import {
  applyEvent,
  applyOutput,
  emptySession,
  type HostIdentity,
  type HostSession,
  type SessionPhase,
} from './host-session';

interface ResponseTs {
  operation: HostOperation;
  body?: HostOperationBody;
  expect: { status: string; phase: string; reason?: string };
}
interface ProjectionTs {
  phase?: SessionPhase;
  expect: 'applied' | 'ignored';
}
interface Fixture {
  name: string;
  kind: 'response' | 'event' | 'output' | 'request';
  rust: 'roundtrip' | 'reject';
  ts: ResponseTs | ProjectionTs | null;
  value: Record<string, unknown>;
}
interface FixtureFile {
  contract: string;
  identity: HostIdentity;
  hostEpoch: string;
  requestId: string;
  fixtures: Fixture[];
}

const FILE: FixtureFile = JSON.parse(readFileSync(
  new URL('../../docs/plans/contracts/fixtures/nous_local_host_v1/fixtures.json', import.meta.url), 'utf8'));
const ID = FILE.identity;
const EPOCH = FILE.hostEpoch;

function runtimeReplying(reply: unknown): HostRuntime {
  return {
    present: () => true,
    invoke: async (command) => (command === 'host_epoch' ? EPOCH : reply),
    listen: async () => () => {},
  };
}

const REQUIRED_REFUSALS = ['unknown_execution', 'not_admitted', 'authority_unavailable',
  'stale_host', 'transport_failed', 'not_running', 'unauthorized_window'];
const REQUIRED_REJECTIONS = ['response.negative.unknown-refusal-token', 'event.negative.unknown-event',
  'event.negative.free-text-detail', 'output.negative.negative-sequence', 'request.negative.unknown-operation'];

function assertRefusalCoverage(fixtures: Fixture[]): void {
  const reasons = new Set(fixtures
    .filter((f) => f.kind === 'response' && f.rust === 'roundtrip' && f.value.status === 'rejected'
      && (f.ts as ResponseTs).expect.status === 'rejected'
      && f.value.reason === (f.ts as ResponseTs).expect.reason)
    .map((f) => f.value.reason));
  for (const reason of REQUIRED_REFUSALS) {
    assert.equal(reasons.has(reason), true, `no genuine refusal fixture for ${reason}`);
  }
}

describe('fixture file shape', () => {
  test('names the frozen contract and annotates every fixture for both sides', () => {
    assert.equal(FILE.contract, 'nous_local_host/v1');
    assert.equal(FILE.fixtures.length >= 25, true, 'the shared surface is not this small');
    assert.equal(new Set(FILE.fixtures.map((f) => f.name)).size, FILE.fixtures.length);
    for (const fixture of FILE.fixtures) {
      assert.equal(['roundtrip', 'reject'].includes(fixture.rust), true, `${fixture.name} lacks a Rust expectation`);
      assert.equal(fixture.kind === 'request' ? fixture.ts === null : fixture.ts !== null, true,
        `${fixture.name} lacks a TypeScript expectation`);
    }
  });

  test('covers the seven events, five details, six accepted operations and named refusal subset', () => {
    const events = new Set(FILE.fixtures.filter((f) => f.kind === 'event' && f.rust === 'roundtrip')
      .map((f) => String(f.value.event)));
    for (const name of ['startup_ready', 'startup_timeout', 'interrupt_observed', 'interrupt_unconfirmed',
      'exited', 'output_overflow', 'transport_failed']) {
      assert.equal(events.has(name), true, `no fixture covers event ${name}`);
    }
    const details = new Set(FILE.fixtures.filter((f) => f.kind === 'event')
      .map((f) => f.value.detail).filter((d): d is string => typeof d === 'string'));
    for (const detail of ['turn_stopped', 'process_exit', 'buffer_limit', 'deadline_expired', 'transport_error']) {
      assert.equal(details.has(detail), true, `no fixture carries detail ${detail}`);
    }
    const accepted = new Set(FILE.fixtures
      .filter((f) => f.kind === 'response' && (f.ts as ResponseTs | null)?.expect.status === 'accepted')
      .map((f) => (f.ts as ResponseTs).operation));
    for (const operation of ['start', 'resume', 'input', 'interrupt', 'resize', 'close'] as const) {
      assert.equal(accepted.has(operation), true, `no accepted-response fixture for ${operation}`);
    }
    assertRefusalCoverage(FILE.fixtures);
  });

  test('fallback results cannot substitute for any named genuine refusal', () => {
    for (const reason of REQUIRED_REFUSALS) {
      const without = FILE.fixtures.filter((f) => !(f.kind === 'response'
        && f.rust === 'roundtrip' && f.value.status === 'rejected' && f.value.reason === reason));
      assert.throws(() => assertRefusalCoverage(without), { code: 'ERR_ASSERTION' }, reason);
    }
  });

  test('the five hostile serde cases remain present', () => {
    for (const name of REQUIRED_REJECTIONS) {
      assert.equal(FILE.fixtures.find((f) => f.name === name)?.rust, 'reject', name);
    }
  });

  test('both outgoing request bodies remain represented', () => {
    for (const name of ['request.valid-input', 'request.valid-resize']) {
      const fixture = FILE.fixtures.find((f) => f.name === name);
      assert.equal(fixture?.kind, 'request', name);
      assert.equal(fixture?.rust, 'roundtrip', name);
    }
  });
});

describe('outgoing requests compared with the Rust request fixtures', () => {
  for (const fixture of FILE.fixtures.filter((f) => f.kind === 'request' && f.rust === 'roundtrip')) {
    test(fixture.name, async () => {
      const calls: Array<{ command: string; args: Record<string, unknown> | undefined }> = [];
      const runtime: HostRuntime = {
        present: () => true,
        invoke: async (command, args) => {
          if (command === 'host_epoch') return EPOCH;
          calls.push({ command, args });
          return null; // Reply outcome is irrelevant to this outgoing-wire assertion.
        },
        listen: async () => () => {},
      };
      const bridge = await connectHostBridge(runtime);
      assert.ok(bridge);
      await bridge.send(fixture.value.operation as HostOperation, ID,
        fixture.value.body as HostOperationBody, FILE.requestId);
      assert.deepEqual(calls, [{ command: 'host_control', args: { request: fixture.value } }]);
    });
  }
});

describe('response fixtures through the production bridge', () => {
  for (const fixture of FILE.fixtures.filter((f) => f.kind === 'response')) {
    const spec = fixture.ts as ResponseTs;
    test(fixture.name, async () => {
      const bridge = await connectHostBridge(runtimeReplying(fixture.value));
      assert.notEqual(bridge, null);
      const result = await bridge!.send(spec.operation, ID, spec.body ?? {}, FILE.requestId);
      assert.equal(result.status, spec.expect.status, fixture.name);
      assert.equal(result.phase, spec.expect.phase, fixture.name);
      assert.equal(result.reason, spec.expect.reason, fixture.name);
    });
  }
});

describe('event fixtures through the production reducer', () => {
  for (const fixture of FILE.fixtures.filter((f) => f.kind === 'event')) {
    const spec = fixture.ts as ProjectionTs;
    test(fixture.name, () => {
      const session: HostSession = { ...emptySession(ID, EPOCH), phase: spec.phase ?? 'running' };
      const next = applyEvent(session, fixture.value);
      if (spec.expect === 'ignored') assert.equal(next, session, fixture.name);
      else assert.notEqual(next, session, fixture.name);
    });
  }
});

describe('output fixtures through the production reducer', () => {
  for (const fixture of FILE.fixtures.filter((f) => f.kind === 'output')) {
    const spec = fixture.ts as ProjectionTs;
    test(fixture.name, () => {
      const session = emptySession(ID, EPOCH);
      const next = applyOutput(session, fixture.value);
      if (spec.expect === 'ignored') assert.equal(next, session, fixture.name);
      else assert.notEqual(next, session, fixture.name);
    });
  }
});
