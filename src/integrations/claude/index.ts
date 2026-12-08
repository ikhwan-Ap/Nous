// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import type { HarnessIntegrationDescriptor } from '../index';

export const claudeIntegration: HarnessIntegrationDescriptor = Object.freeze({
  id: 'claude-code',
  label: 'Claude',
  loginHint: 'Run `claude` in a terminal to sign in.',
  defaultEnvVar: 'ANTHROPIC_API_KEY',
  placeholder: 'Message Claude…',
  held: true,
});
