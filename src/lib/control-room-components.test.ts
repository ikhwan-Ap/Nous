import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const checklist = readFileSync(fileURLToPath(new URL('../components/shared/ControlRoomChecklist.tsx', import.meta.url)), 'utf8');
const statusGrid = readFileSync(fileURLToPath(new URL('../components/shared/ControlRoomStatusGrid.tsx', import.meta.url)), 'utf8');

test('control-room checklist is read-only and accessible', () => {
  assert.match(checklist, /aria-expanded=/);
  assert.match(checklist, /aria-controls=/);
  assert.match(checklist, /type="button"/);
  assert.doesNotMatch(checklist, /type="checkbox"|fetchWithAuth|useMutation/);
  assert.match(checklist, /deliveryLabels\[section\.delivery\]/);
  assert.match(checklist, /accepted: 'Accepted'/);
  assert.doesNotMatch(checklist, /PASS/);
});

test('control-room status grid never converts missing values to zero', () => {
  assert.match(statusGrid, /item\.value \?\? '—'/);
  assert.match(statusGrid, /unavailable: 'Unavailable'/);
  assert.doesNotMatch(statusGrid, /item\.value \|\| 0/);
});
