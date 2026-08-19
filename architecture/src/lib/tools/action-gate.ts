import { isReadOnlyIntent } from './ownership.js';

export function cliGate(command: string): 'allowed' | 'blocked' | 'needs_pm_review' {
  const normalized = command.trim().toLowerCase();
  
  // Hard blocks: destructive / network / remote execution. Include PowerShell aliases/cmdlets.
  if (/\b(rm\s+-rf|del\s+\/s|remove-item\b.*\b(-recurse|-r)\b.*\b(-force|-f)\b|format|mkfs|dd\s+if=)\b/.test(normalized)) return 'blocked';
  if (/\b(wget|curl|invoke-webrequest|iwr|invoke-restmethod|irm|nc|netcat|nmap|ssh|scp|sftp)\b/.test(normalized)) return 'blocked';
  if (/\b(start-process|invoke-expression|iex|powershell\s+-encodedcommand|pwsh\s+-encodedcommand)\b/.test(normalized)) return 'blocked';
  
  // Safe read-only commands
  if (/^(git\s+(status|diff|log|show|rev-parse)|ls|dir|get-childitem|cat|type|get-content|echo|write-output|pwd|get-location|cd|set-location)\b/.test(normalized)) return 'allowed';
  if (/^git\s+branch(?:\s+(?:--list|-a|-r|-v|-vv|--show-current))*\s*$/.test(normalized)) return 'allowed';
  
  if (/^(npm|yarn|pnpm|npx|uv|python|node)\s+(install|add|remove)\b/.test(normalized)) return 'needs_pm_review';
  
  // Build/test commands
  if (/^(npm|yarn|pnpm|npx|uv|python|node)\s+(run|test|build|lint|typecheck)\b/.test(normalized)) return 'allowed';

  if (isReadOnlyIntent(normalized) && !/[;&|`$<>]/.test(normalized)) return 'allowed';

  // Default to PM review for anything else
  return 'needs_pm_review';
}
