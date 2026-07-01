# ECC → Hermes v2 Gap Analysis & Adoption Feasibility

> Generated: 2026-07-01  
> Method: Deep cross-reference of ECC features vs Hermes v2 codebase  
> Verdict per gap: ✅ Adoptable | ⚠️ Partial | ❌ Not Needed / Conflict

---

## TL;DR

| # | Gap Topic | ECC Has | Hermes v2 Has | Verdict |
|---|-----------|---------|---------------|---------|
| 1 | Hook Lifecycle Events | 9 events | 0 formal hooks | ✅ Adopt |
| 2 | Plugin System | Full auto-discovery | Monolithic | ⚠️ Partial |
| 3 | Slash Commands (Declarative) | Markdown + args | Hardcoded handler | ✅ Adopt |
| 4 | CLI Scoping (`Bash(git:*)`) | Allowlist pattern | action-gate (domain-only) | ✅ Adopt |
| 5 | Subagent Parallel Spawn | Native | Sequential advisor | ⚠️ Partial |
| 6 | Skills Auto-Activation | Description triggers | Manual routing | ⚠️ Partial |
| 7 | Multi-MCP Server | 4 transports, N servers | 1 MCP server (stdio) | ✅ Adopt |
| 8 | Git Baseline Security Review | Per-session diff review | diff-awareness (no LLM review) | ✅ Adopt |
| 9 | Real-time Feedback Loop (hookify) | Auto-generates rules | Static rules only | ⚠️ Partial |
| 10 | Multi-Agent State Coordination | State files + tmux | Single advisor thread | ❌ Not Now |

---

## GAP 1: Hook Lifecycle Events

### ECC Has:
```
PreToolUse → PostToolUse → Stop → SubagentStop → UserPromptSubmit
→ SessionStart → SessionEnd → PreCompact → Notification
```
9 well-defined lifecycle hooks. Each hook can modify behavior, inject context, deny/allow actions, or force-continue.

### Hermes v2 Has:
**Nothing formal.** Hermes doesn't have a hook system — all logic is inline in the orchestrator flow:
- Signal detection (≈ UserPromptSubmit)
- Policy matrix check (≈ PreToolUse)
- Critic evaluation (≈ PostToolUse / Stop)
- Escalation tier (≈ Stop gate)

But these are NOT pluggable hooks. They're hardcoded pipeline stages.

### The Gap:
Hermes cannot be extended without modifying core `orchestrator.ts`. No way to:
- Inject custom validation before executor runs
- Add feedback after tool execution
- Run custom scripts on session start/end
- Intercept context compaction

### Adoption Path:
```
✅ ADOPT — Create a HermesHookRegistry

// architecture/scripts/hermes/lib/hooks.ts
export type HookEvent = 
  | 'pre_tool_use'      // Before advisor stage runs
  | 'post_tool_use'     // After advisor stage completes
  | 'pre_executor'      // Before executor pool applies patches
  | 'post_executor'     // After patches applied
  | 'session_start'     // Workspace state initialized
  | 'session_end'       // Session cleanup
  | 'pre_response'      // Before final answer returned
  | 'escalation'        // When escalation tier triggered
  | 'pm_gate'           // When PM approval needed

export type HookHandler = (ctx: HookContext) => Promise<HookResult>;
export type HookResult = { 
  action: 'continue' | 'deny' | 'force_continue' | 'inject_context';
  message?: string;
  updatedInput?: unknown;
};
```

**Effort: Medium (2-3 days)**  
**Risk: Low** — additive, doesn't break existing pipeline  
**Where in Hermes:** New `lib/hooks.ts` + wire into orchestrator at key points

---

## GAP 2: Plugin System

### ECC Has:
Full auto-discovery plugin architecture:
- `plugin.json` manifest
- Portable paths (`${CLAUDE_PLUGIN_ROOT}`)
- Auto-load from conventions (commands/, agents/, skills/, hooks/)
- Composable (plugin = commands + agents + hooks + MCP)

### Hermes v2 Has:
**Monolithic architecture.** Everything in `lib/`:
- 80+ TypeScript files in one flat directory
- No plugin boundary
- No way to add features without modifying core
- Config files exist (`hermes-llm.json`, `pipeline-presets.json`) but these are config, not plugins

### The Gap:
You can't "install" a new capability into Hermes without editing source code. Every feature is baked in.

### Adoption Path:
```
⚠️ PARTIAL — Don't adopt full plugin system, but adopt extension points

Reason: Hermes is a SINGLE deployment (not a CLI tool used across many projects).
Full plugin system = over-engineering for one deployment.

Instead, adopt:
1. Hook registry (GAP 1) — extensibility via hooks
2. Config-driven pipeline presets — already exists
3. MCP tool registry — already has pattern for this

Skip:
- Auto-discovery (overkill for single deployment)
- Plugin manifest (no marketplace needed)
- Portable paths (single machine)
```

**Effort: N/A (don't adopt)**  
**Risk: N/A**

---

## GAP 3: Declarative Slash Commands

### ECC Has:
```markdown
---
description: Deploy to specified environment
argument-hint: [environment] [version]
allowed-tools: Bash(kubectl:*), Read
model: sonnet
---

Deploy to $1 environment using version $2
Pre-checks: !`kubectl cluster-info`
Config: @${CLAUDE_PLUGIN_ROOT}/config/$1-deploy.json
```

Features: positional args, file injection, bash execution, tool scoping, model override.

### Hermes v2 Has:
```typescript
// commands.ts — just a type + resolver
export type CommandHandler = (context: CommandContext) => Promise<CommandResult | null>;
export async function resolveCommand(commands: CommandHandler[], context: CommandContext)
```

Hardcoded handlers per integration (Telegram bot). No declarative command definition. Adding a new command = write TypeScript + redeploy.

### The Gap:
No way to define new commands without code. Power users (PM) can't create custom workflows.

### Adoption Path:
```
✅ ADOPT — Markdown command definitions

Location: config/commands/*.md (or hermes-commands/)

Format:
---
name: audit-risk
description: Run risk audit for a specific domain
argument-hint: [domain]
pipeline: high
pm-gate: false
---

Audit risk register for $1 domain. 
Context: @projects/$ACTIVE_PROJECT/business_flow_briefs/$1.md
Policy check: run policy matrix evaluation first.
Output: structured risk report.

Implementation:
- Parser reads .md files with YAML frontmatter
- Maps to existing pipeline (signal tier, advisor loop)
- Arguments expand via $1, $2, $ARGUMENTS
- @file refs inject file content into context
- pipeline: selects advisor preset (low/medium/high/critical)
```

**Effort: Low-Medium (1-2 days)**  
**Risk: Low** — pure addition  
**Where in Hermes:** New `lib/command-loader.ts` + `config/commands/` directory

---

## GAP 4: CLI Scoping (Bash Allowlist)

### ECC Has:
```yaml
allowed-tools: Bash(git:*)       # Only git commands
allowed-tools: Bash(npm:*)       # Only npm commands  
allowed-tools: Bash(kubectl:*)   # Only kubectl
```

Fine-grained CLI tool access. Agent can use bash but ONLY for specific commands.

### Hermes v2 Has:
```typescript
// action-gate.ts — domain-level gates only
// Checks: "is this about stock?" → block/allow
// executor-pool.ts — safe command allowlist
runSafeExecutorCommands() // internal allowlist, not configurable
```

Hermes has domain-level access control (payment domain = blocked) but NOT CLI-command-level scoping. The executor pool has a hardcoded safe command list.

### The Gap:
When external workers (OpenCode/Claude Code) run, there's no way to restrict WHAT CLI commands they can use. They either have full bash or nothing.

### Adoption Path:
```
✅ ADOPT — Add CLI allowlist to external worker config

Location: config/hermes-llm.json → externalWorkers.cliAllowlist

{
  "externalWorkers": {
    "cliAllowlist": {
      "executor": ["git *", "npm test", "npm run build", "npx prisma *"],
      "reviewer": ["git diff *", "git log *", "git show *"],
      "qa": ["npm test *", "npm run lint *"]
    },
    "cliDenylist": ["rm -rf *", "chmod 777 *", "curl * | bash"]
  }
}

Wire into: external-worker.ts → validate spawned commands against allowlist
before execFile/spawn.
```

**Effort: Low (half day)**  
**Risk: Low** — additive  
**Where in Hermes:** Extend `external-worker.ts` + config entry

---

## GAP 5: Subagent Parallel Spawn

### ECC Has:
- `Task` tool spawns subagents with separate context
- Multiple agents run in parallel (e.g., 3 code-explorers)
- Each agent has own tool scope, model, color
- Results merged by parent

### Hermes v2 Has:
```typescript
// advisor-loop.ts
parallel?: boolean; // CAN run stages in parallel

// composer-chain.ts  
runParallelComposerChain() // Runs multiple roles in parallel with stagger

// executor-pool.ts
planExternalWorkerBatches() // Multiple external workers
```

Hermes ALREADY has parallel execution:
- Composer chain runs roles in parallel
- External worker batches run in parallel
- Pipeline presets define stages

But: stages are ROLES (planner, reviewer), not independent AGENTS with custom prompts.

### The Gap:
- Can't spawn ad-hoc agent with custom system prompt
- Can't run "3 different exploration approaches" in parallel
- Agent definition is role-based (fixed), not prompt-based (flexible)

### Adoption Path:
```
⚠️ PARTIAL — Extend composer chain with custom prompt injection

Hermes already has parallel infra. Gap is only "custom agent prompt".

Add to composer-chain.ts:
- Accept optional `systemPrompt` override per role
- Allow ad-hoc role names beyond the 8 built-in ones
- Route unknown roles to "general" model with custom prompt

DON'T adopt:
- Full subagent subprocess spawn (Hermes already has external workers)
- Separate tool scopes per agent (overkill, external workers handle this)
- Agent color/display (CLI-only concern)
```

**Effort: Low (few hours)**  
**Risk: Low**  
**Where in Hermes:** Extend `ChainOptions` type in `composer-chain.ts`

---

## GAP 6: Skills Auto-Activation

### ECC Has:
```markdown
---
name: Kubernetes Operations
description: Use when user mentions "deploy", "kubectl", "pods", "k8s"...
---
# Context loaded automatically when relevant
```

Skills auto-load into context based on description trigger phrases.

### Hermes v2 Has:
```typescript
// signal-rules.ts — rule-based routing
// domain.ts — domain classification
// project-context-router.ts — project scoping
```

Hermes has CLASSIFICATION (mission, domain, signal) but no auto-loading of context docs based on topic. Context Pack builds from evidence search, not from skill manifests.

### The Gap:
- No "skills" directory with auto-activating documents
- Business flow briefs exist but are loaded by explicit search, not by topic trigger
- No declarative "load this doc when user says X"

### Adoption Path:
```
⚠️ PARTIAL — Not needed in current form

Reason: Hermes's search + context-pack already loads relevant docs 
based on keyword matching and trust levels. This IS skill activation,
just not declarative.

What's ACTUALLY missing: priority injection.
Some docs should ALWAYS load for certain topics (like ECC skills).

Adopt: "pinned context" config
{
  "pinnedContext": {
    "stock": ["projects/my-monorepo/business_flow_briefs/stock-inventory.md"],
    "payment": ["projects/my-monorepo/business_flow_briefs/payment-financial-billing.md"],
    "hermes": ["docs/governance/HERMES_MISSION_BOUNDARY.md"]
  }
}

This gives the same effect as ECC skills but fits Hermes's existing search infra.
```

**Effort: Low (half day)**  
**Risk: Low**  
**Where in Hermes:** Extend `context-pack.ts` to load pinned docs by domain

---

## GAP 7: Multi-MCP Server Registry

### ECC Has:
```json
{
  "mcpServers": {
    "filesystem": { "command": "npx", "args": [...] },
    "github": { "type": "sse", "url": "..." },
    "custom-api": { "type": "http", "url": "..." }
  }
}
```
4 transports (stdio, SSE, HTTP, WebSocket). Multiple servers simultaneous.

### Hermes v2 Has:
```typescript
// hermes-mcp-server.ts — Hermes IS the MCP server (exposes tools)
// No concept of CONNECTING to other MCP servers
```

Hermes exposes MCP tools TO other agents. It does NOT consume MCP tools FROM other servers.

### The Gap:
- Can't connect to external MCP servers (GitHub MCP, filesystem MCP, custom tools)
- Hermes is MCP producer, not consumer
- No registry for managing multiple MCP connections

### Adoption Path:
```
✅ ADOPT — Add MCP client registry

Why: As Hermes grows, it needs to consume external tools:
- GitHub MCP (for PR creation, issue tracking)
- Filesystem MCP (for sandboxed file access)
- Custom tool servers (for project-specific automation)

Implementation:
// config/mcp-connections.json
{
  "connections": {
    "github": { "type": "sse", "url": "https://mcp.github.com/sse" },
    "project-tools": { 
      "command": "node", 
      "args": ["./tools/project-mcp-server.js"],
      "transport": "stdio"
    }
  }
}

// lib/mcp-client.ts — new module
- Connect to configured MCP servers
- Discover their tools
- Make tools available to advisor loop
- Route external tool calls through action-gate

DON'T adopt yet:
- WebSocket transport (no use case today)
- OAuth flows (not needed for local servers)
```

**Effort: Medium (2-3 days)**  
**Risk: Medium** — adds external dependencies  
**Where in Hermes:** New `lib/mcp-client.ts` + config

---

## GAP 8: Git Baseline Security Review

### ECC Has (security-guidance plugin):
```
Layer 1: PostToolUse → regex scan every file write
Layer 2: Stop hook → git diff <baseline> → LLM review → force-continue if issues
```

- Captures git baseline at session start
- Reviews ONLY new changes (not entire codebase)
- Agentic review with race pattern
- Max 3 fires per turn (iterative fixing)

### Hermes v2 Has:
```typescript
// diff-awareness.ts
readDiffState(cwd) → { modified, untracked, recentCommits }
// Adds risk tags (P-004, P-005, etc.) based on file paths

// context-pack.ts
repo.recentChanges → included in context
```

Hermes reads git diff and tags risky files. But it does NOT:
- Review changes with LLM for security issues
- Capture baseline at session start
- Force-continue if security issues found
- Do incremental (only new) review

### The Gap:
Hermes knows WHAT changed but doesn't ANALYZE whether changes are safe.

### Adoption Path:
```
✅ ADOPT — Add security review to post_executor hook

Implementation:
1. SessionStart hook: capture git stash create (baseline)
2. Post-executor hook: git diff <baseline> HEAD
3. Send diff to reviewer role with security prompt
4. If issues found: inject as escalation (force PM review)

Wire into: executor-pool.ts → after patches applied:
  const diff = git(repoRoot, ['diff', baselineSha, 'HEAD']);
  const review = await llm.chat(SECURITY_REVIEW_PROMPT, diff, 'reviewer');
  if (hasIssues(review)) escalate(tier: 2, 'Security issue in patch');

Benefits:
- Uses existing diff-awareness infra
- Uses existing escalation-tier system
- Uses existing reviewer role/model
- Only reviews executor output (not manual changes)
```

**Effort: Low-Medium (1 day)**  
**Risk: Low** — only adds review gate after executor  
**Where in Hermes:** Extend `executor-pool.ts` + use `diff-awareness.ts`

---

## GAP 9: hookify (Auto-Generated Rules)

### ECC Has:
- Analyzes conversation for frustration signals
- Auto-generates hook rules from user corrections
- Stores in `.claude/hookify.*.local.md`
- Rules evaluated on subsequent interactions

### Hermes v2 Has:
```typescript
// memory.ts → storeFeedback() — stores user corrections
// signal-rules.ts — static rules (hardcoded patterns)
// hermes-learning/ directory — learning artifacts
```

Hermes stores feedback and has a learning directory. But rules are STATIC — they don't auto-generate from conversation patterns.

### The Gap:
- No automatic rule creation from user frustrations
- Learning loop exists (docs/hermes-learning/) but is manual/PM-driven
- Signal rules are hardcoded TypeScript, not dynamic

### Adoption Path:
```
⚠️ PARTIAL — Extend memory feedback → dynamic rule generation

Hermes already stores feedback. The missing piece:
- Analyze stored feedback for patterns
- Generate signal rules from patterns
- Load dynamic rules at runtime

Implementation concept:
// lib/learning-loop.ts
export async function generateRulesFromFeedback(deps: MemoryDeps): Promise<DynamicRule[]> {
  // Query negative feedback from memory DB
  // Cluster by topic/pattern
  // Generate regex rules from clusters
  // Store in config/dynamic-rules.json
}

// signal-rules.ts — extend to load dynamic rules
const STATIC_RULES = [...]; // existing
const DYNAMIC_RULES = loadDynamicRules(); // new

BUT: This is lower priority because:
- Hermes's PM is the rule-maker (deliberate design)
- Auto-generated rules bypass PM governance
- Conflicts with AGENT_RULES.md "don't change guardrails"

Adopt only the ANALYSIS part (suggest rules to PM), NOT auto-apply.
```

**Effort: Medium (2 days)**  
**Risk: Medium** — could conflict with governance philosophy  
**Where in Hermes:** New `lib/learning-loop.ts` (suggest mode only)

---

## GAP 10: Multi-Agent State Coordination

### ECC Has:
- Multiple Claude instances in git worktrees
- State files (`.claude/multi-agent-swarm.local.md`)
- Stop hooks notify coordinator via tmux
- Dependencies between agents enforced
- Each agent tracks own task + PR

### Hermes v2 Has:
- Single server process
- Single advisor loop per request
- Workspace state tracks ONE active session
- No concept of parallel persistent agents
- External workers are fire-and-forget (no state)

### The Gap:
Hermes doesn't support long-running parallel agents that coordinate on a shared project.

### Adoption Path:
```
❌ NOT NOW — Architecture mismatch

Reason:
1. Hermes is a SERVER, not a CLI → no tmux, no worktrees
2. Hermes's governance model requires PM gate → autonomous parallel agents conflict
3. External worker pool already handles parallel batch work
4. Hermes is single-project focused (with multi-project config)

The ECC swarm pattern is for:
- Large feature development with multiple PRs
- Overnight autonomous work
- Independent git branches per agent

Hermes's current model is:
- Question-answer with governance
- PM-gated execution
- Single branch awareness

If needed later:
- Use executor-pool with persistent job IDs (already has job persistence)
- Add dependency tracking between executor jobs
- Add WebSocket notifications instead of tmux
- Route through existing PM gate

But this is a v3 concern, not v2.
```

**Effort: High (weeks)**  
**Risk: High** — conflicts with governance model  
**Where: N/A for now**

---

## 📊 Prioritized Adoption Roadmap

### Phase 1: Quick Wins (1-3 days each)

| # | Gap | Effort | Impact |
|---|-----|--------|--------|
| 4 | CLI Scoping (allowlist) | Half day | High — immediate safety |
| 6 | Pinned Context (skills-lite) | Half day | Medium — better answers |
| 5 | Custom prompt in composer | Few hours | Medium — flexibility |

### Phase 2: Structural Improvements (3-5 days each)

| # | Gap | Effort | Impact |
|---|-----|--------|--------|
| 1 | Hook Lifecycle Events | 2-3 days | High — extensibility |
| 3 | Declarative Commands | 1-2 days | Medium — PM can create workflows |
| 8 | Security Review Gate | 1 day | High — safety |

### Phase 3: Advanced (1-2 weeks)

| # | Gap | Effort | Impact |
|---|-----|--------|--------|
| 7 | MCP Client Registry | 2-3 days | High — ecosystem integration |
| 9 | Learning Loop (suggest mode) | 2 days | Medium — continuous improvement |

### Skip / Defer:

| # | Gap | Reason |
|---|-----|--------|
| 2 | Full Plugin System | Over-engineering for single deployment |
| 10 | Multi-Agent Swarm | Architecture mismatch, v3 concern |

---

## 🔑 Key Insight

**ECC dan Hermes v2 adalah arsitektur yang FUNDAMENTALLY DIFFERENT:**

| Dimension | ECC | Hermes v2 |
|-----------|-----|-----------|
| Model | Plugin-based CLI tool | Governance-first server |
| User | Developer using CLI | PM + agents via API |
| Extension | Install plugins | Config files + code |
| Security | Per-plugin hooks | Centralized policy matrix |
| Execution | Immediate (with permission) | PM-gated multi-stage |
| Scope | Per-session, ephemeral | Persistent, stateful |
| Philosophy | "Let the agent do it" | "Prove it's safe first" |

**ECC solves "how to let agents DO things safely"**  
**Hermes solves "how to PREVENT agents from doing unsafe things"**

They approach from opposite directions. Adopting ECC features into Hermes means taking the SAFETY mechanisms (hooks, CLI scoping, security review) and ignoring the ENABLEMENT mechanisms (plugins, swarm, auto-fix).

This is correct — Hermes should stay governance-heavy and adopt only the safety + extensibility patterns from ECC.

---

*End of Gap Analysis*
