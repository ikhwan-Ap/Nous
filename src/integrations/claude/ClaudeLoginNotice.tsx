// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra

import * as React from 'react';
import { CLAUDE_LOGIN_NOTE } from '@/lib/settings-types';

/**
 * Visible notice rendered on the Agent desk whenever Claude (`claude-code`) is
 * selected in the harness/model picker (US-25 Owner Decision #3).
 */
export function ClaudeLoginNotice({ harness }: { readonly harness: string }): React.ReactElement | null {
  if (harness !== 'claude-code') return null;
  return (
    <p
      role="note"
      data-claude-login-note="true"
      className="border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-[12px] leading-relaxed text-foreground"
    >
      {CLAUDE_LOGIN_NOTE}
    </p>
  );
}
