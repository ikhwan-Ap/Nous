// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import type { HarnessIntegrationDescriptor } from '../index';

export const antigravityIntegration: HarnessIntegrationDescriptor = Object.freeze({
  id: 'agy',
  label: 'Agy',
  loginHint: 'agy acp --login',
  defaultEnvVar: 'GEMINI_API_KEY',
  placeholder: 'Message Antigravity…',
  held: false,
});
