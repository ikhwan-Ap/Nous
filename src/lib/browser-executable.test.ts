// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveBrowserExecutable } from './browser-executable';

test('a present Playwright chromium path is used before CHROME_BIN and system chrome', () => {
  const seen: string[] = [];
  const resolved = resolveBrowserExecutable({
    chromiumPath: () => '/opt/playwright/chrome',
    env: { CHROME_BIN: '/custom/chrome' },
    existsSync: (path) => {
      seen.push(path);
      return path === '/opt/playwright/chrome';
    },
  });
  assert.equal(resolved, '/opt/playwright/chrome');
  assert.deepEqual(seen, ['/opt/playwright/chrome']);
});

test('CHROME_BIN is used when the Playwright path is missing', () => {
  const resolved = resolveBrowserExecutable({
    chromiumPath: () => '/opt/playwright/missing',
    env: { CHROME_BIN: '/custom/chrome' },
    existsSync: (path) => path === '/custom/chrome',
  });
  assert.equal(resolved, '/custom/chrome');
});

test('system Google Chrome is used when Playwright and CHROME_BIN are missing', () => {
  const resolved = resolveBrowserExecutable({
    chromiumPath: () => '/opt/playwright/missing',
    env: { CHROME_BIN: '   ' },
    existsSync: (path) => path === '/usr/bin/google-chrome',
  });
  assert.equal(resolved, '/usr/bin/google-chrome');
});

test('a throwing Playwright lookup falls through to CHROME_BIN', () => {
  const resolved = resolveBrowserExecutable({
    chromiumPath: () => {
      throw new Error('not installed');
    },
    env: { CHROME_BIN: '/custom/chrome' },
    existsSync: (path) => path === '/custom/chrome',
  });
  assert.equal(resolved, '/custom/chrome');
});

test('resolution fails closed when no browser executable exists', () => {
  assert.throws(
    () => resolveBrowserExecutable({
      chromiumPath: () => '/opt/playwright/missing',
      env: {},
      existsSync: () => false,
    }),
    /browser_executable_missing/,
  );
});
