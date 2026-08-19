import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * Source guard: production files must not name the deleted root ledger files.
 * The root runtime reader was removed, so claiming/reading those filenames is stale.
 *
 */
const ROOT = process.cwd();

const PRODUCTION_FILES = [
  'architecture/src/lib/core/domain.ts',
  'architecture/src/lib/tools/task-source.ts',
];

const DELETED_FILENAMES = [
  'TASK_LEDGER',
  'FINAL_DECISIONS',
  'PM_DECISION_QUEUE',
  'NOUS_COMMAND_AUDIT',
  'ACTIVE_STATE',
];

test('production files never name deleted root ledger filenames', () => {
  for (const rel of PRODUCTION_FILES) {
    const src = readFileSync(join(ROOT, rel), 'utf8');
    for (const name of DELETED_FILENAMES) {
      assert.ok(!src.includes(name), `${rel} must not mention deleted ledger "${name}"`);
    }
  }
});
