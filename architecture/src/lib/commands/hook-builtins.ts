import { hooks } from './hooks.js';
import { recordCriticFeedback } from '../composer/feedback-loop.js';
import { validateChangedFilesAgainstSkills } from '../validation/skill-pr-validation.js';
import { createMemoryPostToolHandler, isMemoryAutoHookEnabled } from './memory-hook.js';

// ponytail: hermesRoot passed via payload when available; fallback to env
function resolveHermesRoot(payload: { hermesRoot?: string }): string {
  return payload.hermesRoot || process.env.HERMES_ROOT || '';
}

export function registerBuiltinHooks() {
  hooks.register('session_start', async (payload: { sessionId: string }) => {
    console.log(`[Hook] session_start: ${payload.sessionId}`);
  });

  hooks.register('pre_tool', async (payload: { toolName: string; args: any }) => {
    console.log(`[Hook] pre_tool: ${payload.toolName}`);
  });

  hooks.register('post_tool', async (payload: { toolName: string; result: any; hermesRoot?: string }) => {
    console.log(`[Hook] post_tool: ${payload.toolName}`);
  });

  // Selective memory auto-hook (fail-closed: HERMES_MEMORY_AUTO_HOOK default false)
  hooks.register(
    'post_tool',
    createMemoryPostToolHandler({
      defaultProjectSlug: process.env.HERMES_PROJECT_SLUG || 'hermes',
    }),
  );

  // Startup visibility (does not enable the hook)
  if (isMemoryAutoHookEnabled()) {
    console.log('[Hook] memory_auto: HERMES_MEMORY_AUTO_HOOK=on (selective retain/checkpoint)');
  }

  hooks.register('pre_executor', async (payload: { commands: string[]; patches: any[] }) => {
    console.log(`[Hook] pre_executor: ${payload.commands.length} commands, ${payload.patches.length} patches`);
  });

  // Feedback loop: capture critic findings for pattern analysis
  hooks.register('post_critic', async (payload: { 
    hermesRoot?: string;
    findings: Array<{ issue: string; file?: string; severity?: string }>;
  }) => {
    const hermesRoot = resolveHermesRoot(payload);
    if (!hermesRoot || !payload.findings?.length) return;
    
    for (const finding of payload.findings.slice(0, 10)) {
      try {
        const result = recordCriticFeedback(hermesRoot, {
          issue: finding.issue,
          file: finding.file,
        });
        if (result.proposalGenerated) {
          console.log(`[Hook] post_critic: new rule proposal generated for pattern ${result.patternId}`);
        }
      } catch {
        // ignore feedback recording errors
      }
    }
  });

  hooks.register('pre_merge', async (payload: {
    hermesRoot?: string;
    repoRoot: string;
    changedFiles: string[];
    question?: string;
  }) => {
    const hermesRoot = resolveHermesRoot(payload);
    if (!hermesRoot || !payload.repoRoot || !payload.changedFiles?.length) return;
    const result = validateChangedFilesAgainstSkills({
      hermesRoot,
      repoRoot: payload.repoRoot,
      changedFiles: payload.changedFiles,
      question: payload.question,
    });
    if (!result.ok) console.warn(`[Hook] pre_merge: ${result.findings.length} skill validation finding(s)`);
  });
}
