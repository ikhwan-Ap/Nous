// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import type { AcpConfigOption, AcpConfigOptionChoice } from '../../lib/acp-types';
import { THIRD_PARTY_AGY_BADGE } from '../../lib/settings-types';

/** OQ-2: true when an `agy` model identifier is a third-party `claude-*` model. */
export function isThirdPartyAgyModelId(modelId: string): boolean {
  return modelId.trim().toLowerCase().startsWith('claude-');
}

/** OQ-2: true when a config choice represents a third-party model exposed through `agy`. */
export function isThirdPartyAgyChoice(
  harness: string,
  option: Pick<AcpConfigOption, 'id' | 'category'>,
  choice: AcpConfigOptionChoice,
): boolean {
  if (harness !== 'agy') return false;
  if (option.id !== 'model' && option.category !== 'model') return false;
  return (
    isThirdPartyAgyModelId(choice.id)
    || (choice.description?.includes(THIRD_PARTY_AGY_BADGE) ?? false)
    || choice.label.includes(THIRD_PARTY_AGY_BADGE)
  );
}

/** OQ-2: true when a legacy `acp_models` choice is a third-party-via-agy model. */
export function isThirdPartyAgyModelOption(
  harness: string,
  option: { readonly id: string; readonly label: string },
): boolean {
  if (harness !== 'agy') return false;
  return (
    isThirdPartyAgyModelId(option.id)
    || option.label.includes(THIRD_PARTY_AGY_BADGE)
  );
}
