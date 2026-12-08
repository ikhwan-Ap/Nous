// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import * as React from 'react';
import {
  describeConfigOptionChoice,
  filterVisibleConfigOption,
  resolveConfigOptionDisplayValue,
} from '@/lib/acp-desk-options';
import type { AcpConfigOption } from '@/lib/acp-types';

export interface AgentConfigOptionsPickerProps {
  readonly harness: string;
  readonly configOptions: readonly AcpConfigOption[];
  readonly hideThirdPartyAgyModels?: boolean;
  readonly explicitSelections?: Readonly<Record<string, string>>;
  readonly disabled?: boolean;
  readonly onSelectOption: (configId: string, value: string) => void;
}

/**
 * Dynamic advertised `configOptions` selectors (`model`, `mode`, `thought_level`).
 *
 * Enforces OQ-2 for `agy`: `claude-*` choices stay visible by default
 * (`hideThirdPartyAgyModels = false`), carry the `"third-party via agy"` badge,
 * fall back to a safe non-third-party default unless explicitly picked by the
 * operator, and allow explicit operator pick.
 */
export function AgentConfigOptionsPicker({
  harness,
  configOptions,
  hideThirdPartyAgyModels = false,
  explicitSelections,
  disabled = false,
  onSelectOption,
}: AgentConfigOptionsPickerProps): React.ReactElement | null {
  if (configOptions.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Session options">
      {configOptions.map((rawOption) => {
        const option = filterVisibleConfigOption(harness, rawOption, hideThirdPartyAgyModels);
        if (option.options.length === 0) return null;
        const selectedValue = resolveConfigOptionDisplayValue(
          harness,
          option,
          explicitSelections?.[option.id],
        );
        const selectedChoice = option.options.find((choice) => choice.id === selectedValue);
        const selectedMeta = selectedChoice
          ? describeConfigOptionChoice(harness, option, selectedChoice)
          : null;

        return (
          <div key={option.id} className="inline-flex items-center gap-1.5">
            <label className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
              <span>{option.label}</span>
              <select
                aria-label={option.label}
                disabled={disabled}
                value={selectedValue}
                onChange={(event) => {
                  const nextValue = event.target.value;
                  if (nextValue) onSelectOption(option.id, nextValue);
                }}
                className="rounded-[var(--radius)] border border-border bg-background px-1.5 py-0.5 text-[12px] text-foreground disabled:opacity-50"
              >
                {!selectedValue ? (
                  <option value="" disabled>
                    Select {option.label.toLowerCase()}…
                  </option>
                ) : null}
                {option.options.map((choice) => {
                  const meta = describeConfigOptionChoice(harness, option, choice);
                  return (
                    <option key={choice.id} value={choice.id}>
                      {meta.badge ? `${meta.label} — ${meta.badge}` : meta.label}
                    </option>
                  );
                })}
              </select>
            </label>
            {selectedMeta?.badge ? (
              <span
                data-badge="third-party-via-agy"
                className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-px text-[10px] font-medium text-amber-700 dark:text-amber-300"
              >
                {selectedMeta.badge}
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
