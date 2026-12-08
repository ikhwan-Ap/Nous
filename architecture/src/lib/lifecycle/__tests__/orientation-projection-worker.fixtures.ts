import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  deriveOrientationContent,
  projectPendingOrientation,
  ORIENTATION_SCHEMA_VERSION,
  ORIENTATION_OWNER,
  ORIENTATION_LOCK_PREFIX,
  ORIENTATION_KNOWLEDGE_SUMMARY_KEYS,
  MAX_MD_BYTES,
  MAX_BLOCKER_CODES,
  checkPublicationContainment,
} from '../orientation-projection-worker.js';
import {
  buildKnowledgeOverview,
  OVERVIEW_ANSWER_MAX,
  OVERVIEW_MAX_BYTES,
} from '../../knowledge/knowledge-overview.js';
import type { LifecycleProjectionState } from '../../events/subscribers/host-event-projector.js';
export function createMockClient(options: {
  projection?: Record<string, unknown> | null;
  decisions?: Array<Record<string, unknown>>;
  checkpoints?: Array<Record<string, unknown>>;
  receipt?: Record<string, unknown> | null;
  failReceiptWrite?: boolean;
} = {}) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  let receipt = options.receipt ?? null;

  return {
    calls,
    getReceipt: () => receipt,
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (/SELECT pg_advisory_lock/.test(sql)) {
        return { rows: [{ pg_advisory_lock: null }] };
      }
      if (/SELECT pg_advisory_unlock/.test(sql)) {
        return { rows: [{ pg_advisory_unlock: true }] };
      }
      if (/SELECT state, last_event_id/.test(sql)) {
        return { rows: options.projection ? [options.projection] : [] };
      }
      if (/decision_authority_store/.test(sql)) {
        return { rows: options.decisions ?? [] };
      }
      if (/memory_records/.test(sql)) {
        return { rows: options.checkpoints ?? [] };
      }
      if (/FROM orientation_projection_receipts/.test(sql)) {
        return { rows: receipt ? [receipt] : [] };
      }
      if (/INSERT INTO orientation_projection_receipts/.test(sql)) {
        if (options.failReceiptWrite) {
          throw new Error('receipt write DB error');
        }
        receipt = {
          project_id: params[0],
          project_slug: params[1],
          authority_generation: params[2],
          input_digest: params[3],
          markdown_digest: params[4],
        };
        return { rows: [receipt] };
      }
      return { rows: [] };
    },
  };
}

export const sampleProjection: LifecycleProjectionState = {
  schemaVersion: '1',
  projectId: 'test-project-1',
  lastEventId: '42',
  plans: {
    'plan-1@v1': {
      plan: {
        schemaVersion: '1',
        planId: 'plan-1',
        planVersion: 'v1',
        state: 'active',
        requirements: [],
        acceptanceCriteria: [],
      },
      lastEventId: '30',
      lastGeneration: 2,
    },
  },
  tasks: {
    'task-1': {
      planId: 'plan-1',
      planVersion: 'v1',
      status: 'started',
      lastEventId: '40',
      lastGeneration: 3,
    },
    'task-2': {
      planId: 'plan-1',
      planVersion: 'v1',
      status: 'blocked',
      lastEventId: '41',
      lastGeneration: 3,
    },
  },
  hostSessions: {},
};