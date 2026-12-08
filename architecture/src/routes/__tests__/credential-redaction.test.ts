import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import test from 'node:test';
import { inspect } from 'node:util';
import { mapAcpActivity } from '../../lib/integrations/acp-activity.js';
import type { LifecycleEventEnvelope } from '../../lib/lifecycle/contracts.js';
import { readK2Credential } from '../../lib/security/credential-store.js';
import { containsBareSecret, redactSecrets } from '../../lib/security/redaction.js';
import { runK2DispatchOnce } from '../../scripts/k2-dispatch-once.js';
import { ACP_ACTIVITY_PATH, routeAcpActivity } from '../acp-activity-routes.js';

/**
 * G4 — Credential redaction & sentinel sink checks across ACP activity ingestion,
 * HTTP routes, K2 credential handles, and one-shot K2 worker output.
 */
const SENTINELS = Object.freeze([
  'sk-ant-fake-SENTINEL-998877665544',
  'xai-fake-SENTINEL-112233445566',
  'cur-fake-SENTINEL-778899001122',
  'AIzaFakeSentinelKey334455667788',
  'ghp_fakeSentinelToken1234567890abcd',
]);

function mockHttpPost(url: string, body: unknown): {
  req: IncomingMessage;
  res: ServerResponse;
  readReply: () => { status: number; bodyText: string };
} {
  const payload = JSON.stringify(body);
  const stream = Readable.from([Buffer.from(payload, 'utf8')]) as unknown as IncomingMessage;
  stream.method = 'POST';
  stream.url = url;
  stream.headers = {
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(payload)),
  };

  let status = 200;
  let bodyText = '';
  const res = {
    writeHead(code: number) {
      status = code;
      return this;
    },
    end(chunk?: string | Buffer) {
      if (typeof chunk === 'string') bodyText += chunk;
      else if (Buffer.isBuffer(chunk)) bodyText += chunk.toString('utf8');
      return this;
    },
  } as unknown as ServerResponse;

  return {
    req: stream,
    res,
    readReply: () => ({ status, bodyText }),
  };
}

test('G4: credential handles, JSON serialization, and error/stdout sinks leak zero sentinel bytes', async () => {
  for (const sentinel of SENTINELS) {
    const reader = readK2Credential({
      NOUS_K2_JEV_TOKEN: sentinel,
      NOUS_K2_ACTIVE_SOURCE: 'keychain',
    });
    const cred = await reader.read();
    assert.equal(cred.token, sentinel);
    assert.equal(cred.activeSource, 'keychain');

    for (const sink of [
      inspect(reader),
      inspect(cred),
      JSON.stringify(reader),
      JSON.stringify(cred),
      String(reader),
      String(cred),
    ]) {
      assert.equal(sink.includes(sentinel), false, `sink leaked sentinel: ${sink}`);
    }

    const cliResult = await runK2DispatchOnce({
      argv: ['--project', 'nous'],
      env: {
        NOUS_DATABASE_URL: `postgresql://nous:${sentinel}@127.0.0.1:5432/nous`,
        NOUS_K2_ADAPTER: 'jev',
        NOUS_K2_JEV_ENDPOINT: 'https://jev.example/classify',
        NOUS_K2_MODEL: 'system-one',
        NOUS_K2_JEV_TOKEN: sentinel,
        NOUS_K2_ACTIVE_SOURCE: 'keychain',
      },
      createDispatchDeps: () => ({
        claim: async () => {
          throw new Error(`Authorization: Bearer ${sentinel}`);
        },
        submit: async () => ({ status: 'rejected' as const, reason: 'dispatch_failed' }),
      }),
    });
    assert.equal(cliResult.jsonLine.includes(sentinel), false);
  }
});

test('G4: mapAcpActivity and routeAcpActivity admit closed activeSource facts and refuse any secret-bearing payload', async () => {
  const persisted: LifecycleEventEnvelope[] = [];
  const ctx = {
    maxBodyBytes: 8192,
    activeProjectId: 'proj.nous.1',
    activeSessionId: 'sess.nous.1',
    now: () => '2026-12-07T06:00:00.000Z',
    appendHostEvent: async (envelope: LifecycleEventEnvelope) => {
      persisted.push(envelope);
      return { ok: true as const, status: 'deduped' as const, eventId: envelope.hostEventId };
    },
  };

  // Valid `provider_fallback` with closed `activeSource: 'keychain'` succeeds with zero secret fields.
  const validFallback = mockHttpPost(ACP_ACTIVITY_PATH, {
    executionId: 'exec.wp12.01',
    observationId: 'obs.wp12.01',
    activity: 'provider_fallback',
    harness: 'agy',
    fromHarness: 'cursor-agent',
    toHarness: 'agy',
    reasonCode: 'rate_limit',
    activeSource: 'keychain',
    status: 'running',
  });
  assert.equal(await routeAcpActivity(validFallback.req, validFallback.res, ctx), true);
  assert.equal(validFallback.readReply().status, 200);
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0]?.payload.activeSource, 'keychain');

  // Valid `turn_cancelled` with `reasonCode: 'consent_required'` (`OQ-4` denied/expired replay).
  const validConsentCancel = mockHttpPost(ACP_ACTIVITY_PATH, {
    executionId: 'exec.wp12.01',
    observationId: 'obs.wp12.02',
    activity: 'turn_cancelled',
    harness: 'cursor-agent',
    label: 'Turn cancelled',
    status: 'cancelled',
    outcome: 'cancelled',
    reasonCode: 'consent_required',
  });
  assert.equal(await routeAcpActivity(validConsentCancel.req, validConsentCancel.res, ctx), true);
  assert.equal(validConsentCancel.readReply().status, 200);
  assert.equal(persisted.length, 2);

  // Any bare secret in label, invalid `activeSource`, or extra secret key fails closed (HTTP 400)
  // and appends ZERO envelopes to `nous_events`!
  const skSentinel = SENTINELS[0]!;
  assert.equal(containsBareSecret(skSentinel), true);
  assert.equal(redactSecrets(`NOUS_K2_JEV_TOKEN=${skSentinel}`).redacted.includes(skSentinel), false);

  for (const hostile of [
    {
      executionId: 'exec.wp12.01',
      observationId: 'obs.hostile.01',
      activity: 'session_started',
      harness: 'cursor-agent',
      label: `Session ${skSentinel}`,
      activeSource: 'env',
    },
    {
      executionId: 'exec.wp12.01',
      observationId: 'obs.hostile.02',
      activity: 'session_started',
      harness: 'cursor-agent',
      label: 'Session started',
      activeSource: skSentinel,
    },
    {
      executionId: 'exec.wp12.01',
      observationId: 'obs.hostile.03',
      activity: 'session_started',
      harness: 'cursor-agent',
      label: 'Session started',
      activeSource: 'keychain',
      apiKey: skSentinel,
    },
  ]) {
    const mapped = mapAcpActivity(hostile, {
      projectId: 'proj.nous.1',
      sessionId: 'sess.nous.1',
      receivedAt: '2026-12-07T06:00:00.000Z',
    });
    assert.deepEqual(mapped, { ok: false, reason: 'invalid_activity' });

    const call = mockHttpPost(ACP_ACTIVITY_PATH, hostile);
    assert.equal(await routeAcpActivity(call.req, call.res, ctx), true);
    const reply = call.readReply();
    assert.equal(reply.status, 400);
    assert.equal(reply.bodyText.includes(skSentinel), false);
  }
  assert.equal(persisted.length, 2, 'zero hostile payloads may reach event persistence');
});
