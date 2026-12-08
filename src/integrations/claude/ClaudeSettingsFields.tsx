// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import * as React from 'react';
import { Switch } from '@/components/ui/switch';
import { CLAUDE_LOGIN_NOTE } from '@/lib/settings-types';

export interface ClaudeSettingsFieldsProps {
  readonly claudeApiKeyOnly: boolean;
  readonly provenanceBadge: React.ReactNode;
  readonly saving: boolean;
  readonly onToggleApiKeyOnly: (checked: boolean) => void;
}

export function ClaudeSettingsFields({
  claudeApiKeyOnly,
  provenanceBadge,
  saving,
  onToggleApiKeyOnly,
}: ClaudeSettingsFieldsProps): React.ReactElement {
  return (
    <>
      <div
        role="note"
        data-claude-login-note="true"
        className="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-foreground"
      >
        {CLAUDE_LOGIN_NOTE}
      </div>

      <div className="flex items-start justify-between gap-3 rounded border border-border/80 bg-background/60 px-2.5 py-2 text-[11px]">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <label htmlFor="claude-api-key-only" className="font-medium text-foreground">
              API key only
            </label>
            {provenanceBadge}
          </div>
          <p className="text-[10px] text-muted-foreground">
            Passes <span className="font-mono">--hide-claude-auth</span> to block Claude.ai subscription logins and injects your configured Claude API key (or passes through Bedrock / Vertex env vars).
          </p>
        </div>
        <Switch
          id="claude-api-key-only"
          aria-label="API key only"
          checked={claudeApiKeyOnly}
          disabled={saving}
          onCheckedChange={onToggleApiKeyOnly}
        />
      </div>
    </>
  );
}
