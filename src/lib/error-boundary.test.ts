import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const readErrorBoundarySource = () =>
  readFileSync(join(process.cwd(), 'src', 'components', 'layout', 'ErrorBoundary.tsx'), 'utf8');

test('ErrorBoundary.getDerivedStateFromError returns error state', async () => {
  const { ErrorBoundary } = await import('../components/layout/ErrorBoundary');
  const error = new Error('Test render failure');
  const state = ErrorBoundary.getDerivedStateFromError(error);
  assert.equal(state.hasError, true);
  assert.equal(state.error, error);
  assert.equal(state.error.message, 'Test render failure');
});

test('ErrorBoundary initial state has no error', async () => {
  const { ErrorBoundary } = await import('../components/layout/ErrorBoundary');
  const boundary = new ErrorBoundary({ children: null });
  assert.equal(boundary.state.hasError, false);
  assert.equal(boundary.state.error, null);
});

test('render crash UI is a bounded generic message, not an API outage and not the raw error', async () => {
  const { ERROR_BOUNDARY_MESSAGE } = await import('../components/layout/ErrorBoundary');

  // A render exception is a UI crash, not evidence the local Nous service is down.
  assert.equal(
    ERROR_BOUNDARY_MESSAGE,
    'This page could not be rendered. Please reload the page to try again.',
  );
  assert.doesNotMatch(ERROR_BOUNDARY_MESSAGE, /unavailable|service|backend|Nous/i);
  assert.doesNotMatch(ERROR_BOUNDARY_MESSAGE, /Error|stack|undefined|null/i);

  const source = readErrorBoundarySource();
  // Render exceptions must not be routed through the API failure mapper.
  assert.equal(/import\s*\{[^}]*describeApiFailure[^}]*\}\s*from/.test(source), false);
  assert.equal(/describeApiFailure\s*\(/.test(source), false);
  // The crash UI must never expose err.message or stack traces.
  assert.equal(source.includes('this.state.error?.message'), false);
  assert.equal(source.includes('this.state.error.message'), false);
  assert.equal(source.includes('.stack'), false);
  assert.equal(source.includes('The local Nous service is unavailable'), false);
});

test('NotFound exports a default function component', async () => {
  const mod = await import('../pages/NotFound');
  const NotFound = mod.default;
  assert.equal(typeof NotFound, 'function');
});
