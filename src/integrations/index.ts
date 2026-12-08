// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import type { AcpHarnessKind } from '../lib/acp-types';
import { antigravityIntegration } from './antigravity/index';
import { claudeIntegration } from './claude/index';
import { cursorIntegration } from './cursor/index';
import { grokIntegration } from './grok/index';

export interface HarnessIntegrationDescriptor {
  readonly id: AcpHarnessKind;
  readonly label: string;
  readonly loginHint: string;
  readonly defaultEnvVar: string;
  readonly placeholder: string;
  readonly held: boolean;
}

export {
  antigravityIntegration,
  claudeIntegration,
  cursorIntegration,
  grokIntegration,
};

export const HARNESS_INTEGRATIONS: Readonly<Record<AcpHarnessKind, HarnessIntegrationDescriptor>> = Object.freeze({
  'cursor-agent': cursorIntegration,
  agy: antigravityIntegration,
  'claude-code': claudeIntegration,
  'grok-build': grokIntegration,
});

export const HARNESS_INTEGRATION_LIST: readonly HarnessIntegrationDescriptor[] = Object.freeze([
  cursorIntegration,
  antigravityIntegration,
  claudeIntegration,
  grokIntegration,
]);

export function getHarnessIntegration(harness: string): HarnessIntegrationDescriptor | undefined {
  if (!Object.prototype.hasOwnProperty.call(HARNESS_INTEGRATIONS, harness)) {
    return undefined;
  }
  return HARNESS_INTEGRATIONS[harness as AcpHarnessKind];
}
