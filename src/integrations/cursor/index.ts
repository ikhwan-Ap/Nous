// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import type { HarnessIntegrationDescriptor } from '../index';

export const cursorIntegration: HarnessIntegrationDescriptor = Object.freeze({
  id: 'cursor-agent',
  label: 'Cursor',
  loginHint: 'NO_OPEN_BROWSER=1 cursor-agent login',
  defaultEnvVar: 'CURSOR_API_KEY',
  placeholder: 'Message Cursor…',
  held: false,
});
