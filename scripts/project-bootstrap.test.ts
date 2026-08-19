import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidProjectSlug, resolveProjectSlug } from './project-bootstrap.js';

test('resolveProjectSlug accepts a positional slug', () => {
  assert.equal(resolveProjectSlug(['alpha-project'], {}), 'alpha-project');
});

test('resolveProjectSlug does NOT bind the value of an unrelated flag', () => {
  assert.equal(
    resolveProjectSlug(['--unknown', 'value'], { NOUS_PROJECT_SLUG: 'env-project' }),
    'env-project'
  );
  assert.equal(resolveProjectSlug(['--unknown', 'value'], {}), null);
});

test('resolveProjectSlug falls back to NOUS_PROJECT_SLUG when argv[0] is a flag', () => {
  assert.equal(resolveProjectSlug(['--verbose'], { NOUS_PROJECT_SLUG: 'env-project' }), 'env-project');
});

test('resolveProjectSlug returns null when both CLI and env are missing', () => {
  assert.equal(resolveProjectSlug([], {}), null);
});

test('resolveProjectSlug rejects blank env slug', () => {
  assert.equal(resolveProjectSlug([], { NOUS_PROJECT_SLUG: '   ' }), null);
});

test('resolveProjectSlug rejects traversal and invalid shapes', () => {
  assert.equal(resolveProjectSlug(['../evil'], {}), null);
  assert.equal(resolveProjectSlug(['bad slug'], {}), null);
  assert.equal(resolveProjectSlug(['.hidden'], {}), null);
  assert.equal(resolveProjectSlug(['-leading-dash'], {}), null);
});

test('isValidProjectSlug accepts shared ID shape and rejects blanks', () => {
  assert.equal(isValidProjectSlug('alpha-project'), true);
  assert.equal(isValidProjectSlug('Alpha_Project.v1'), true);
  assert.equal(isValidProjectSlug(''), false);
  assert.equal(isValidProjectSlug('  '), false);
  assert.equal(isValidProjectSlug('../evil'), false);
});
