import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const rootDir = process.cwd();
const srcDir = join(rootDir, 'src');
const readControlRoomPage = () => readFileSync(join(srcDir, 'pages', 'control-room', 'index.tsx'), 'utf8');
const readTypes = () => readFileSync(join(srcDir, 'types.ts'), 'utf8');
const readPackage = () => readFileSync(join(rootDir, 'package.json'), 'utf8');

test('control-room page uses independent TanStack queries instead of monolithic useEffect / Promise.allSettled', () => {
  const source = readControlRoomPage();
  assert.match(source, /useQuery/);
  assert.match(source, /useQueryClient/);
  assert.doesNotMatch(source, /Promise\.allSettled/);
  assert.doesNotMatch(source, /useEffect\(/);
});

test('control-room page wires all required live endpoints', () => {
  const source = readControlRoomPage();
  assert.match(source, /\/api\/control-room\/health/);
  assert.match(source, /\/api\/project/);
  assert.match(source, /\/api\/sessions/);
  assert.match(source, /\/api\/audit\/events/);
  assert.match(source, /\/api\/risk\/logs/);
  assert.match(source, /\/api\/graphify\/status/);
  assert.match(source, /\/api\/lifecycle\/overview/);
});

test('control-room page feeds query states into buildControlRoomModel and renders status grid + checklist', () => {
  const source = readControlRoomPage();
  assert.match(source, /buildControlRoomModel\(/);
  assert.match(source, /<ControlRoomStatusGrid\s+items=\{model\.kpis\}/);
  assert.match(source, /<ControlRoomChecklist\s+sections=\{model\.sections\}/);
});

test('control-room page preserves ImportProjectCard and invalidates queries on success', () => {
  const source = readControlRoomPage();
  assert.match(source, /<ImportProjectCard/);
  assert.match(source, /invalidateQueries/);
});

test('control-room page protects against raw error leakage with describeApiFailure', () => {
  const source = readControlRoomPage();
  assert.match(source, /describeApiFailure/);
  assert.doesNotMatch(source, /controlDiag/);
  assert.doesNotMatch(source, /r\.reason\?\.message/);
});

test('control-room page is accessible with headings and aria attributes', () => {
  const source = readControlRoomPage();
  assert.match(source, /aria-labelledby="control-room-heading"/);
  assert.match(source, /id="control-room-heading"/);
  assert.match(source, /aria-labelledby="delivery-checklist-heading"/);
  assert.match(source, /id="delivery-checklist-heading"/);
});

test('control-room sessions use the live session contract', () => {
  const source = readControlRoomPage();
  const types = readTypes();
  assert.match(types, /sessionToken: string;/);
  assert.match(types, /activeProject: string;/);
  assert.match(types, /eventSource: string;/);
  assert.match(types, /expiresAt: string;/);
  assert.match(source, /session\.sessionToken/);
  assert.match(source, /session\.activeProject/);
  assert.match(source, /session\.expiresAt/);
  assert.doesNotMatch(source, /session\.created_at|session\.projectSlug/);
});

test('project import reads the endpoint that exposes projectsRoot', () => {
  const source = readControlRoomPage();
  assert.match(source, /fetchWithAuth<ProjectListResponse>\('\/api\/projects'\)/);
});

test('bounded pagination cannot retain an out-of-range page', () => {
  const source = readControlRoomPage();
  assert.match(source, /const auditPage = boundedPage\(auditPageIndex, auditEvents\.length, PAGE_SIZE\)/);
  assert.match(source, /const riskPage = boundedPage\(riskPageIndex, riskLogs\.length, PAGE_SIZE\)/);
});

test('graphify overview renders unknown counts instead of zero', () => {
  const source = readControlRoomPage();
  assert.doesNotMatch(source, /nodes \?\? 0|edges \?\? 0/);
  assert.match(source, /unknownCount\(graphifyData\.nodes\)/);
  assert.match(source, /unknownCount\(graphifyData\.edges\)/);
});

test('folder preview failure surfaces a visible local error', () => {
  const card = readFileSync(join(srcDir, 'pages', 'control-room', 'ImportProjectCard.tsx'), 'utf8');
  assert.doesNotMatch(card, /catch\s*\{\s*\}/);
  assert.match(card, /Folder preview failed:/);
});

test('graphify cards distinguish loading from unavailable authority', () => {
  const source = readControlRoomPage();
  assert.match(source, /graphifyQuery\.isLoading \? 'Loading/);
  const graphifySection = source.slice(source.indexOf('Graphify Evidence Graph'), source.indexOf('Local Health'));
  assert.doesNotMatch(graphifySection, /\{UNAVAILABLE\}/);
  assert.match(graphifySection, /graphifyStatusText/);
});

test('npm test includes control-room model tests', () => {
  const scripts = JSON.parse(readPackage()).scripts as Record<string, string>;
  assert.match(scripts.test, /src\/pages\/control-room\/\*\.test\.ts/);
});
