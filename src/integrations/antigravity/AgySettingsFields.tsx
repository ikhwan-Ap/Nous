// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import * as React from 'react';
import { Switch } from '@/components/ui/switch';

export interface AgySettingsFieldsProps {
  readonly hideThirdPartyAgyModels: boolean;
  readonly provenanceBadge: React.ReactNode;
  readonly saving: boolean;
  readonly onToggleHideThirdPartyAgyModels: (checked: boolean) => void;
}

export function AgySettingsFields({
  hideThirdPartyAgyModels,
  provenanceBadge,
  saving,
  onToggleHideThirdPartyAgyModels,
}: AgySettingsFieldsProps): React.ReactElement {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <label htmlFor="settings-hide-third-party-agy" className="font-medium text-foreground">
            Hide third-party models on Agy
          </label>
          {provenanceBadge}
        </div>
        <p className="text-[11px] text-muted-foreground">
          Off by default (OQ-2): claude-* models remain visible with a &quot;third-party via agy&quot; badge, are never default or auto-fallback, and can still be picked explicitly.
        </p>
      </div>
      <Switch
        id="settings-hide-third-party-agy"
        aria-label="Hide third-party models on Agy"
        checked={hideThirdPartyAgyModels}
        disabled={saving}
        onCheckedChange={onToggleHideThirdPartyAgyModels}
      />
    </div>
  );
}

export function AgyModelPolicyNote(): React.ReactElement {
  return (
    <span className="text-[10px] text-muted-foreground">
      Third-party claude-* models are never default or auto-fallback; explicit pick allowed (OQ-2).
    </span>
  );
}
