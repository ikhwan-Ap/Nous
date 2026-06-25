# Plan: Hermes v2 + Cline External Worker Integration

**Author**: Nous (Hermes governance)
**Date**: 2026-06-24
**Status**: SUPERSEDED / NOT ACTIVE — PM decided not to add Cline as worker lane because it is not stable enough
**Verdict**: needs_pm_review (plan only, no execution)

---

## 1. Goal

## Reconciliation 2026-06-25

Not achieved as written:

- `ExternalWorkerTool` currently supports `opencode | claude-code` only.
- `external-worker.ts` has no `cline` lane/tool support.
- `config/hermes-llm.json` has no Cline lane evidence.

Achieved adjacent work:

- executor_pool now replaces `delegate_task`/`new_task` for bounded mechanical execution.
- OpenCode and Claude Code external worker lanes remain the active worker implementation.

Decision needed:

- resolved: do not add Cline as third worker lane for now. Keep executor_pool on OpenCode/Claude Code.

---

Tambah Cline sebagai **lane #3** di Hermes v2 external-worker system, alongside existing `opencode` dan `claude-code`.

**Source of truth**: `config/hermes-llm.json` parallel pool (90+ model)
**Target**: Cline CLI (`cline`) sebagai harness worker
**Gateway**: 9router local (`localhost:20128/v1`)

---

## 2. Current State

### External worker lanes already working

| Lane | Tool | Status | Model routing |
|---|---|---|---|
| `opencode_generic` | `opencode` CLI | ✅ Working | 9router combo aliases |
| `claude_code_craft` | `claude` CLI | ✅ Working | `ANTHROPIC_BASE_URL` env |

### External worker infrastructure

- `architecture/scripts/hermes/lib/external-worker.ts` — command builder, runner, evidence parser
- `architecture/scripts/hermes/lib/advisor-loop.ts` — PM-gated executor stage
- `config/hermes-llm.json` → `externalWorkers` section — lane config (currently has `opencode` + `claude-code`)

### Cline status

- **Install**: `npm i -g cline` — not yet
- **Open source**: Apache 2.0, 63.8k GitHub stars
- **Model support**: OpenAI-compatible (direct), OpenRouter, Anthropic, Groq, Bedrock, Ollama
- **CLI**: headless mode via `cline -p "<prompt>"` or `cline "<task>"`
- **Multi-agent**: `cline --team-name <name> "<task>"`

---

## 3. Scope

### In Scope

- Add Cline as 3rd worker lane
- Cline → 9router (localhost:20128/v1) routing
- WorkerContract JSON output parsing (reuse existing `parseWorkerContract`)
- PM gate preserved — no autonomous execution without PM approval
- Lane selection: task-based inference (UI/executor/generic)
- Test smoke: spawn Cline from Hermes v2 advisor endpoint

### Out of Scope (for this plan)

- Multi-agent Cline teams (`--team-name`) — save for Phase 2
- Cline plugin system
- Cline MCP server integration
- Kilo Code / Cursor / Qoder integration
- Cline IDE extension (VS Code / JetBrains)

---

## 4. File Changes

### 4.1 `config/hermes-llm.json`

Add Cline lane config under `externalWorkers`:

```json
{
  "externalWorkers": {
    "enabled": true,
    "defaultLane": "opencode",
    "lanes": {
      "opencode": {
        "cli": "opencode",
        "description": "Generic executor for most tasks",
        "model": "anthropic/claude-sonnet-4",
        "provider": "9router_local",
        "roles": ["executor", "general", "qa"]
      },
      "claude_code": {
        "cli": "claude",
        "description": "Craft executor for UI/diff/test tasks",
        "model": "anthropic/claude-sonnet-4",
        "provider": "anthropic_direct",
        "roles": ["ui_executor", "diff_surgeon", "test_repair", "pr_reviewer_craft"]
      },
      "cline": {
        "cli": "cline",
        "description": "High-quality executor via Cline OSS",
        "model": "cx/gpt-5.5",
        "provider": "9router_local",
        "roles": ["executor", "architect", "planner"]
      }
    },
    "roleOverrides": {
      "ui_executor": { "lane": "claude_code", "model": "anthropic/claude-sonnet-4" },
      "diff_surgeon": { "lane": "claude_code", "model": "anthropic/claude-sonnet-4" },
      "test_repair": { "lane": "claude_code", "model": "anthropic/claude-sonnet-4" },
      "pr_reviewer_craft": { "lane": "claude_code", "model": "anthropic/claude-sonnet-4" },
      "executor": { "lane": "opencode", "model": "anthropic/claude-sonnet-4" }
    }
  }
}
```

### 4.2 `architecture/scripts/hermes/lib/external-worker.ts`

Changes:

1. **Line 6** — extend type:
```ts
// OLD
export type ExternalWorkerTool = 'opencode' | 'claude-code';

// NEW
export type ExternalWorkerTool = 'opencode' | 'claude-code' | 'cline';
```

2. **Line 138** — update lane inference:
```ts
// ADD after line 139 (inferExternalWorkerLane)
export function inferClineLane(role: ExternalWorkerRole, task = ''): boolean {
  // Cline for: architect, planner, or generic executor heavy tasks
  if (['architect', 'planner'].includes(String(role))) return true;
  // Not for craft roles (those go to claude_code)
  if (inferExternalWorkerCraftRole(role, task)) return false;
  return false;
}
```

3. **Line 196** — update tool chooser:
```ts
// UPDATE chooseWorkerTool to include cline
export function chooseWorkerTool(model: string, preferred: ExternalWorkerTool[] = ['opencode', 'claude-code', 'cline'], lane: ExternalWorkerLane = 'opencode_generic'): ExternalWorkerTool {
  // Keep existing logic for opencode/claude-code
  if (lane === 'claude_code_craft' && isClaudeFamilyModel(model) && preferred.includes('claude-code')) return 'claude-code';
  // ADD: Cline for architect/planner roles
  if (lane === 'cline_executor' && preferred.includes('cline')) return 'cline';
  if (preferred.includes('opencode')) return 'opencode';
  return preferred[0] || 'opencode';
}
```

4. **Line 301** — add Cline command builder:
```ts
// ADD after buildExternalWorkerCommand (around line 324)

function resolveClineCommand(env: NodeJS.ProcessEnv): string {
  if (env.CLINE_BIN) return env.CLINE_BIN;
  const home = homeFromEnv(env);
  if (process.platform === 'win32') {
    return existingCommand([
      home ? join(home, '.cline', 'bin', 'cline.exe') : '',
      home ? join(home, '.cline', 'bin', 'cline.cmd') : '',
    ], 'cline.cmd');
  }
  return 'cline';
}

export function buildClineCommand(batch: ExternalWorkerBatch, prompt: string, env: NodeJS.ProcessEnv = process.env): ExternalWorkerCommand {
  const resolvedModel = resolveOpenCodeModel(batch); // reuse helper
  return {
    command: resolveClineCommand(env),
    args: [
      '-p', prompt,
      '--output-format', 'json',
      '--max-turns', '10',
    ],
    env: {
      ...env,
      OPENAI_API_BASE: 'http://localhost:20128/v1',
      OPENAI_API_KEY: process.env.HERMES_9ROUTER_LOCAL_KEY || 'sk-hermes-local',
    },
  };
}
```

5. **Line 301** — update buildExternalWorkerCommand to handle Cline:
```ts
// UPDATE buildExternalWorkerCommand (around line 302)

export function buildExternalWorkerCommand(batch: ExternalWorkerBatch, prompt: string, env: NodeJS.ProcessEnv = process.env): ExternalWorkerCommand {
  if (batch.tool === 'claude-code') {
    return {
      command: resolveClaudeCommand(env),
      args: [
        '-p', prompt,
        '--max-turns', '8',
        '--allowedTools', ...claudeAllowedToolsForRole(batch.role),
      ],
      env: {
        ...env,
        ANTHROPIC_DEFAULT_OPUS_MODEL: batch.model,
        ANTHROPIC_DEFAULT_SONNET_MODEL: batch.model,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: batch.model,
      },
    };
  }

  // ADD: Cline lane
  if (batch.tool === 'cline') {
    return buildClineCommand(batch, prompt, env);
  }

  // DEFAULT: OpenCode
  return {
    command: resolveOpenCodeCommand(env),
    args: ['run', '--model', resolveOpenCodeModel(batch), prompt],
    env: { ...env },
  };
}
```

6. **Line 107** — update `loadHermesLlmRuntimeConfig` return type (no change needed, just note)

### 4.3 `architecture/scripts/hermes/lib/advisor-loop.ts`

No changes needed. Cline will be selected automatically via `planExternalWorkerBatches` + `resolveExternalWorkerRouting` using the new lane config.

### 4.4 `architecture/scripts/hermes/lib/__tests__/external-worker.test.ts`

Add tests for Cline:

```ts
test('cline command builder generates correct args', () => {
  const batch: ExternalWorkerBatch = {
    id: 'executor-cline-1',
    role: 'executor',
    tool: 'cline',
    model: 'cx/gpt-5.5',
    batchIndex: 0,
    source: 'primary',
  };
  const cmd = buildExternalWorkerCommand(batch, 'Fix the login bug', process.env);
  expect(cmd.command).toMatch(/cline/);
  expect(cmd.args).toContain('-p');
  expect(cmd.env.OPENAI_API_BASE).toBe('http://localhost:20128/v1');
});

test('chooseWorkerTool selects cline for architect role', () => {
  const tool = chooseWorkerTool('cx/gpt-5.5', ['opencode', 'claude-code', 'cline'], 'cline_executor' as any);
  expect(tool).toBe('cline');
});
```

---

## 5. Pre-flight Checks (before execution)

| Check | Command | Expected |
|---|---|---|
| Cline installed | `cline --version` | version output |
| Cline connects to 9router | `OPENAI_API_BASE=http://localhost:20128/v1 OPENAI_API_KEY=sk-hermes-local cline --list-models` | list models |
| Cline headless prompt | `echo "Reply OK" \| cline -p "Reply exactly OK" --output-format json` | JSON with "OK" |
| Hermes v2 server up | `curl http://localhost:8731/api/health` | status ok |

---

## 6. Execution Sequence

### Phase 1: Verify (read-only, zero risk)

1. Install Cline: `npm i -g cline`
2. Test headless: `cline -p "Reply OK" --output-format json`
3. Test 9router routing: `OPENAI_API_BASE=http://localhost:20128/v1 cline --list-models`
4. Smoke Cline output format — confirm compatible with `WorkerContract` spec

**Acceptance**: Cline CLI works headless, can hit 9router models

### Phase 2: Code Changes

1. Backup `config/hermes-llm.json`
2. Backup `architecture/scripts/hermes/lib/external-worker.ts`
3. Edit `config/hermes-llm.json` — add `cline` lane
4. Edit `architecture/scripts/hermes/lib/external-worker.ts` — add Cline type + command builder
5. Add unit tests in `external-worker.test.ts`

**Acceptance**: TypeScript compiles, tests pass

### Phase 3: Runtime Smoke

1. Restart Hermes v2 server (load new config)
2. Call `POST /api/advisor` with `externalWorkers: true` + `externalWorkerTools: ['cline']`
3. Verify Cline CLI spawns + output parses to WorkerContract
4. Verify composer judge receives evidence

**Acceptance**: Cline lane produces `ExternalWorkerEvidence` with `parsed.ok === true`

### Phase 4: Parallel Test (optional, if time permits)

1. Test Cline + OpenCode + Claude Code spawn simultaneously
2. Verify 9router handles concurrent requests from 3 harnesses

**Acceptance**: No 429, no model lock, evidence from all 3 lanes collected

---

## 7. Risk Controls

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Cline output format incompatible with WorkerContract | Medium | High | Pre-flight check first — if fails, abort Phase 2 |
| Cline hangs / infinite loop | Low | Medium | Timeout 5min per batch, SIGTERM kill |
| 9router rate limit from 3 harnesses concurrent | Medium | Low | `maxActiveBatches: 2` already limits concurrency |
| Cline not installed on target machine | Low | High | Phase 1 includes install verification |
| WorkerContract parse fails | Low | Medium | Parse errors go to `parsed.ok = false`, not crash — judge still sees evidence |

---

## 8. Non-Goals (explicit)

- ❌ Cline multi-agent teams (`--team-name`) — Phase 2
- ❌ Cline plugin authoring
- ❌ Cline MCP server
- ❌ Replace OpenCode / Claude Code — Cline is **additional** lane
- ❌ Autonomous execution without PM gate

---

## 9. Verification Checklist

- [ ] Cline CLI installed and `--version` works
- [ ] Cline hits 9router models via `OPENAI_API_BASE`
- [ ] Cline headless output is JSON-parseable
- [ ] `config/hermes-llm.json` updated with `cline` lane
- [ ] `external-worker.ts` type updated (`'cline'` in union)
- [ ] `buildClineCommand()` generates correct args
- [ ] `buildExternalWorkerCommand()` dispatches to Cline for `tool === 'cline'`
- [ ] TypeScript compiles: `npm run typecheck`
- [ ] Unit tests pass: `npx tsx --test external-worker.test.ts`
- [ ] Hermes v2 server reads new config
- [ ] Smoke test: Cline spawns via `/api/advisor`
- [ ] WorkerContract parsed: `parsed.ok === true`
- [ ] No regression: OpenCode lane still works
- [ ] No regression: Claude Code lane still works

---

## 10. Post-Integration Notes

After Phase 1-4 complete, Cline lane is available alongside OpenCode and Claude Code. PM can route tasks by:

- **Explicit role override** in `hermes-llm.json` `roleOverrides`
- **Task-based inference** (architect/planner → Cline, UI tasks → Claude Code, generic → OpenCode)

---

## 11. PM Approval Required

Before Phase 2 execution:

```
PM Decision: APPROVE / REJECT / MODIFY

Approved scope:
- File changes: hermes-llm.json, external-worker.ts, external-worker.test.ts
- No autonomous execution (PM gate preserved)
- Test only (no production SmartPOS impact)

PM Name: ________________
Date: ________________
```
