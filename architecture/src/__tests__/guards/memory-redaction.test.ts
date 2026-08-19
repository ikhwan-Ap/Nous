import test from 'node:test';
import assert from 'node:assert/strict';
import {
  insertValidatedMemoryCheckpointWithClient,
  type MemoryQueryClient,
} from '../../lib/persistence/memory-hybrid.js';

// Synthetic, non-functional AWS-shaped key. Never a real credential.
const SYNTHETIC_AWS_KEY = 'AKIAIOSFODNN7EXAMPLE';

/** In-memory stand-in for Postgres; records the content actually persisted. */
function fakeClient(): { client: MemoryQueryClient; stored: string[] } {
  const stored: string[] = [];
  const client: MemoryQueryClient = {
    async query(sql: string, params: unknown[] = []) {
      if (/^\s*INSERT INTO memory_records/i.test(sql)) {
        stored.push(String(params[5]));
        return { rows: [{ id: 'mem_test' }] };
      }
      if (/^\s*SELECT \* FROM memory_records/i.test(sql)) {
        return {
          rows: [{
            id: 'mem_test',
            project_slug: 'test',
            kind: 'checkpoint',
            content: stored[stored.length - 1] ?? '',
            evidence_ref: null,
            verification_level: 'informational',
            trust_tier: 'checkpoint_pointer',
            session_id: null,
            metadata: {},
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }],
        };
      }
      return { rows: [] };
    },
  };
  return { client, stored };
}

test('memory checkpoint redacts secrets before persisting content', async () => {
  const { client, stored } = fakeClient();
  const result = await insertValidatedMemoryCheckpointWithClient(
    {
      content: `deploy notes\nAWS key ${SYNTHETIC_AWS_KEY} used here`,
      projectSlug: 'test',
      evidenceFreshness: 'fresh',
      artifactId: 'art_1',
    } as never,
    { resolveProjectId: async () => 'proj_1' } as never,
    client,
  );

  assert.equal(result.ok, true);
  assert.ok(stored.length > 0, 'expected an insert');
  assert.equal(stored[0].includes(SYNTHETIC_AWS_KEY), false, 'raw AWS key must not be persisted');
  assert.match(stored[0], /REDACTED_AWS_ACCESS_KEY/);
  assert.match(stored[0], /deploy notes/, 'benign content must survive');
});
