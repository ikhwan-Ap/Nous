// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import type { HarnessIntegrationDescriptor } from '../index';

export const grokIntegration: HarnessIntegrationDescriptor = Object.freeze({
  id: 'grok-build',
  label: 'Grok Build',
  loginHint: 'grok login --device-auth',
  defaultEnvVar: 'XAI_API_KEY',
  placeholder: 'Message Grok Build…',
  held: true,
});
