// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

/**
 * Browser executable for Playwright suites.
 *
 * Playwright's managed Chromium is not assumed to be installed. Resolution
 * is chromium's own path when that file exists, then CHROME_BIN, then the
 * system Google Chrome binary. A miss throws instead of skipping the suite.
 */

import { existsSync as fsExistsSync } from 'node:fs';
import { chromium } from 'playwright-core';

const SYSTEM_CHROME = '/usr/bin/google-chrome';

export interface BrowserExecutableProbe {
  readonly chromiumPath?: () => string;
  readonly existsSync?: (path: string) => boolean;
  readonly env?: NodeJS.ProcessEnv;
}

export function resolveBrowserExecutable(probe: BrowserExecutableProbe = {}): string {
  const exists = probe.existsSync ?? fsExistsSync;
  const env = probe.env ?? process.env;
  const chromiumPath = probe.chromiumPath ?? (() => chromium.executablePath());

  let fromChromium = '';
  try {
    fromChromium = chromiumPath() ?? '';
  } catch {
    fromChromium = '';
  }
  if (fromChromium && exists(fromChromium)) return fromChromium;

  const fromEnv = typeof env.CHROME_BIN === 'string' ? env.CHROME_BIN.trim() : '';
  if (fromEnv && exists(fromEnv)) return fromEnv;

  if (exists(SYSTEM_CHROME)) return SYSTEM_CHROME;

  throw new Error('browser_executable_missing');
}
