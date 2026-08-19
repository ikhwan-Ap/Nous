import test from 'node:test';
import assert from 'node:assert/strict';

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

test('NotFound exports a default function component', async () => {
  const mod = await import('../pages/NotFound');
  const NotFound = mod.default;
  assert.equal(typeof NotFound, 'function');
});
