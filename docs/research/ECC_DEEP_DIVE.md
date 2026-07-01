# ECC (Claude Code) Deep Dive — Complete Feature Catalog

> Research Date: 2026-07-01  
> Source: `anthropics/claude-code` GitHub repository (plugins directory)  
> Scope: Pure feature documentation — what ECC is, what it does, how it works

---

## 📐 Architecture Overview

ECC is built as a **plugin-based agentic CLI** with 5 core extension points:

```
┌─────────────────────────────────────────────────┐
│              Claude Code Runtime                  │
├──────────┬──────────┬───────────┬───────────────┤
│ Commands │  Agents  │   Hooks   │     MCP       │
│ (slash)  │ (subagt) │ (events)  │  (external)   │
├──────────┴──────────┴───────────┴───────────────┤
│                   Skills                         │
│            (auto-activating context)             │
└─────────────────────────────────────────────────┘
```

---

## 🔌 1. Plugin System

### Structure
```
plugin-name/
├── .claude-plugin/
│   └── plugin.json          # Manifest (name, version, paths)
├── commands/                # Slash commands (Markdown)
├── agents/                  # Subagent definitions (Markdown)
├── skills/                  # Auto-activating skills
│   └── skill-name/
│       ├── SKILL.md         # Core skill content
│       ├── references/      # Detailed reference docs
│       └── examples/        # Example implementations
├── hooks/
│   ├── hooks.json           # Hook event configuration
│   └── scripts/             # Hook implementation scripts
├── .mcp.json                # MCP server configuration
└── scripts/                 # Shared utility scripts
```

### Key Design Principles
- **Auto-discovery**: Components found by convention (folder names)
- **Markdown-first**: Commands, agents, skills all defined in `.md` files
- **Portable paths**: `${CLAUDE_PLUGIN_ROOT}` env var for all file refs
- **Composable**: Plugins can combine commands + agents + hooks + MCP

### Manifest (plugin.json)
```json
{
  "name": "my-plugin",
  "version": "1.0.0",
  "commands": ["./commands", "./admin-commands"],
  "agents": "./agents",
  "hooks": "./hooks/hooks.json",
  "mcpServers": { ... }
}
```

---

## ⚡ 2. Hook System (Event-Driven Lifecycle)

### 9 Hook Events

| Event | When | Use For |
|-------|------|---------|
| **PreToolUse** | Before tool executes | Validation, deny/allow, input modification |
| **PostToolUse** | After tool completes | Feedback, logging, side effects |
| **Stop** | Agent wants to stop | Completeness checks, force-continue |
| **SubagentStop** | Subagent finishing | Task validation |
| **UserPromptSubmit** | User sends prompt | Context injection, baseline capture |
| **SessionStart** | Session begins | Load env, set context |
| **SessionEnd** | Session ends | Cleanup, state save |
| **PreCompact** | Before context compaction | Preserve critical info |
| **Notification** | User notified | Logging, reactions |

### Hook Types

#### 1. Prompt-Based (LLM-driven, recommended)
```json
{
  "type": "prompt",
  "prompt": "Validate this operation: $TOOL_INPUT. Return 'approve' or 'deny'.",
  "timeout": 30
}
```

#### 2. Command-Based (deterministic, fast)
```json
{
  "type": "command",
  "command": "bash ${CLAUDE_PLUGIN_ROOT}/scripts/validate.sh",
  "timeout": 60
}
```

### Hook Configuration (hooks.json)
```json
{
  "PreToolUse": [{
    "matcher": "Write|Edit",
    "hooks": [{
      "type": "prompt",
      "prompt": "Check if this write is safe..."
    }]
  }],
  "Stop": [{
    "matcher": "*",
    "hooks": [{
      "type": "command",
      "command": "bash ${CLAUDE_PLUGIN_ROOT}/hooks/scripts/validate-commit.sh"
    }]
  }]
}
```

### Hook Input (stdin JSON)
```json
{
  "session_id": "abc123",
  "transcript_path": "/path/to/transcript.txt",
  "cwd": "/current/working/dir",
  "permission_mode": "ask|allow",
  "hook_event_name": "PreToolUse",
  "tool_name": "Write",
  "tool_input": { "file_path": "...", "content": "..." }
}
```

### Hook Output Protocol
- **Exit 0**: Success, stdout shown in transcript
- **Exit 2**: Force continue (stderr fed back to Claude)
- `permissionDecision`: `"allow"` | `"deny"` | `"ask"`
- `systemMessage`: Injected into context
- `updatedInput`: Modify tool input before execution

### Execution Model
- All matching hooks run **in parallel**
- Hooks are independent (no shared state between them)
- Always exit 0 on errors (never block on hook failures)

---

## 🤖 3. Agent (Subagent) System

### Agent Definition Format
```markdown
---
name: code-reviewer
description: Use this agent when the user asks to "review code"...
  <example>
  Context: User wants code reviewed
  user: "Review this PR"
  assistant: "I'll use the code-reviewer agent."
  </example>
model: inherit|sonnet|opus|haiku
color: blue|cyan|green|yellow|magenta|red
tools: ["Read", "Write", "Grep", "Bash"]
---

You are a senior code reviewer...

## Core Process
1. Read the code
2. Analyze patterns
3. Report findings

## Quality Standards
- Specific line references
- Severity ratings
- Actionable suggestions
```

### Key Agent Patterns

#### Role-Based
```
agents/
├── code-reviewer.md
├── test-generator.md
├── documentation-writer.md
└── security-auditor.md
```

#### Workflow-Based (Feature Dev Plugin)
```
Phase 1: Discovery → Phase 2: Exploration (code-explorer agents)
→ Phase 3: Questions → Phase 4: Architecture (code-architect agents)
→ Phase 5: Implementation → Phase 6: Review (code-reviewer agent)
→ Phase 7: Summary
```

#### Multi-Agent Swarm
- Agents coordinate via `.claude/multi-agent-swarm.local.md` state files
- Coordinator session receives notifications via tmux
- Each agent has task assignment, dependencies, PR tracking
- Stop hooks send notifications when agent goes idle

### Agent Triggering
- `description` field with `<example>` blocks
- Claude auto-selects agent based on user intent matching
- Can also be manually invoked from commands

---

## 📜 4. Command System (Slash Commands)

### Format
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

Steps:
1. Validate configuration
2. Deploy
3. Verify health
```

### Key Features
- **Arguments**: `$1`, `$2`, `$ARGUMENTS` (positional)
- **File refs**: `@path/to/file` (injects file content)
- **Bash execution**: `!`command`` (runs and injects output)
- **Tool scoping**: `allowed-tools: Bash(git:*)` (restrict to git commands only)
- **Model override**: Per-command model selection

### Bash Tool Scoping (CLI Kit)
```yaml
allowed-tools: Bash(git:*)           # Only git commands
allowed-tools: Bash(npm:*)           # Only npm commands
allowed-tools: Bash(kubectl:*)       # Only kubectl
allowed-tools: Read, Grep            # Read-only (no bash)
allowed-tools: Bash(git status:*)    # Only specific git subcommand
```

This is the **CLI integration** feature — controlled, scoped access to external tools.

---

## 🌐 5. MCP (Model Context Protocol) Integration

### Transport Types

| Type | Transport | Best For |
|------|-----------|----------|
| **stdio** | Child process (stdin/stdout) | Local tools, custom servers, NPM packages |
| **SSE** | HTTP Server-Sent Events | Cloud APIs with OAuth |
| **HTTP** | REST API | Token-based APIs |
| **WebSocket** | Bi-directional | Real-time streaming |

### Configuration (.mcp.json)
```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path"]
    },
    "github": {
      "type": "sse",
      "url": "https://mcp.github.com/sse"
    },
    "custom-api": {
      "type": "http",
      "url": "https://api.example.com/mcp",
      "headers": { "Authorization": "Bearer ${API_TOKEN}" }
    },
    "kubernetes": {
      "command": "node",
      "args": ["${CLAUDE_PLUGIN_ROOT}/servers/k8s-mcp/index.js"],
      "env": { "KUBECONFIG": "${KUBECONFIG}" }
    }
  }
}
```

### Tool Naming Convention
```
mcp__plugin_<plugin-name>_<server-name>__<tool-name>
```
Example: `mcp__plugin_asana_asana__asana_create_task`

### Lifecycle
1. Plugin loads → MCP config parsed
2. Server process spawned (stdio) or connection established (SSE/HTTP/WS)
3. Tools discovered and registered automatically
4. Tools available with `mcp__` prefix

---

## 🧠 6. Skills System (Auto-Activating Context)

### Structure
```
skills/
└── kubernetes-ops/
    ├── SKILL.md              # Core skill (loaded automatically)
    ├── references/
    │   ├── kubectl-patterns.md
    │   └── deployment-guide.md
    └── examples/
        ├── deploy.sh
        └── rollback.sh
```

### SKILL.md Format
```markdown
---
name: Kubernetes Operations
description: This skill should be used when the user asks to "deploy",
  "scale", "rollback", mentions "kubectl", "pods", "k8s"...
version: 0.1.0
---

# Kubernetes Operations

## When to Use
- Deployment operations
- Pod management
- Service configuration

## Key Patterns
...
```

### Activation
- Skills auto-activate based on `description` trigger phrases
- No explicit invocation needed
- Loaded into context when relevant

---

## 🔒 7. Security Guidance Plugin (Production Example)

The most sophisticated production hook — 2000+ lines Python:

### Architecture (2 Layers)

**Layer 1: Pattern-Based (PostToolUse, every edit)**
- Fast regex checks on every file write
- Detects: hardcoded secrets, SQL injection, XSS, path traversal
- Injects brief warnings via `additionalContext`

**Layer 2: Stop Hook (Final Review)**
- Uses `git diff <baseline_sha>` for only session changes
- Runs Haiku LLM analysis on diff
- Exits with code 2 → forces Claude to continue and fix
- Max 3 fires per user turn (iterative fixing)

### State Management
- **UserPromptSubmit**: Captures git baseline (`git stash create`)
- **PostToolUse**: Records touched file paths
- **Stop**: Consumes state atomically, runs diff review, resets

### Advanced Features
- Agentic review with race (SDK vs single-shot fallback)
- Push sweep (review on `git push`)
- Commit review (review on `git commit`)
- Per-feature kill switches via env vars
- Deduplication of findings across fires

---

## 🐝 8. Multi-Agent Swarm Pattern

### Coordination Model
```
Coordinator Session
├── Agent 1 (auth-implementation)
│   └── .claude/multi-agent-swarm.local.md
├── Agent 2 (api-endpoints)
│   └── .claude/multi-agent-swarm.local.md
└── Agent 3 (frontend-ui)
    └── .claude/multi-agent-swarm.local.md
```

### State File Format
```markdown
---
agent_name: auth-implementation
task_number: 3.5
pr_number: 1234
coordinator_session: team-leader
enabled: true
dependencies: ["Task 3.4"]
additional_instructions: "Use JWT tokens"
---

# Task: Implement Authentication
...
```

### Coordination via Hooks
- Stop hook → sends tmux notification to coordinator
- State file read by hooks to check dependencies
- PR number updated after creation

---

## 🏭 9. Notable Plugins

| Plugin | Purpose | Key Innovation |
|--------|---------|----------------|
| **feature-dev** | 7-phase feature workflow | Parallel code-explorer + code-architect agents |
| **hookify** | Create hooks from conversation | Learns from user frustrations, auto-generates rules |
| **code-review** | PR review with 5 parallel agents | Confidence scoring, false positive filtering |
| **pr-review-toolkit** | 6 specialized review agents | Each agent focuses on one aspect |
| **ralph-wiggum** | Autonomous iteration loops | Claude works repeatedly until done |
| **security-guidance** | Security review hooks | Git baseline diffing, agentic review |
| **commit-commands** | Git workflow automation | Scoped bash tools (git/gh only) |

---

## 🎯 10. Real-World Production Plugins

### feature-dev Plugin
**Purpose**: Structured 7-phase feature development workflow

**Phases**:
1. Discovery — understand what user wants
2. Codebase Exploration — launch 2-3 `code-explorer` agents in parallel
3. Clarifying Questions — identify underspecified details
4. Architecture Design — launch `code-architect` agents with 3 approaches:
   - Minimal changes (smallest diff)
   - Clean architecture (elegant abstractions)
   - Pragmatic balance (speed + quality)
5. Implementation — build with user approval
6. Quality Review — check completeness
7. Summary — final report

**Key Innovation**: Parallel subagent exploration + multiple architecture proposals

---

### hookify Plugin
**Purpose**: Create hooks from conversation analysis

**How it works**:
- User runs `/hookify` without args → analyzes conversation for frustration signals
- User runs `/hookify Don't use console.log` → creates rule from explicit instruction
- Stores rules in `.claude/hookify.*.local.md` files
- Rules evaluated by Python scripts on each hook event

**Rule Format**:
```markdown
---
event: bash
pattern: rm\s+-rf|chmod\s+777
---

NEVER use destructive commands without confirmation.
```

---

### code-review Plugin
**Purpose**: Multi-agent PR review

**Process**:
1. Parse PR diff
2. Launch parallel review agents (bugs, style, CLAUDE.md violations)
3. Launch validation subagents for each found issue
4. Filter false positives (validated by Opus, style by Sonnet)
5. Output high-signal issues only

---

### pr-review-toolkit Plugin
**Purpose**: 6 specialized review agents, each focused on one aspect

**Agents**:
- `code-reviewer` — general quality
- `silent-failure-hunter` — error handling gaps
- `pr-test-analyzer` — test coverage
- `comment-analyzer` — comment quality
- `type-design-analyzer` — type system design
- `code-simplifier` — reduce complexity

---

### ralph-wiggum Plugin
**Purpose**: Autonomous iteration loops

**Concept**: Claude works repeatedly in a loop until task is done.
Used to generate entire repositories overnight.

**Results**: 
- 6 repos generated overnight in YC hackathon
- One $50k contract completed for $297 in API costs
- Created entire programming language over 3 months

---

### security-guidance Plugin
**Purpose**: Automated security review at every edit and on session end

**2 Layers**:

| Layer | Hook | Method | Speed |
|-------|------|--------|-------|
| Pattern rules | PostToolUse | Regex on every file write | Fast (ms) |
| LLM review | Stop | Git diff → Haiku analysis | Slow (seconds) |

**Advanced Features**:
- Git baseline tracking (only reviews NEW changes)
- Agentic review with race pattern (SDK vs single-shot)
- Commit review (intercepts `git commit`)
- Push sweep (reviews on `git push`)
- Max 3 fires per turn (iterative fixing)
- Per-feature kill switches

---

### multi-agent-swarm Plugin
**Purpose**: Coordinate multiple Claude instances working on parallel tasks

**Architecture**:
- Coordinator session assigns tasks
- Each agent runs in separate git worktree
- State tracked via `.claude/multi-agent-swarm.local.md`
- Stop hooks notify coordinator when agent finishes
- Dependencies enforced (agent B waits for agent A)

---

### agent-sdk-dev Plugin
**Purpose**: Scaffold new Agent SDK applications

**Command**: `/new-sdk-app customer-support-agent`
- Creates TypeScript or Python project
- Installs latest SDK
- Runs verification agents to validate setup

---

## 🔧 11. Developer Experience Features

### Debug Mode
```bash
claude --debug
```
Shows: MCP connections, tool discovery, hook execution, auth flows

### /mcp Command
Lists all available MCP servers, their tools, and schemas.

### Plugin Installation
```bash
/plugin install plugin-name@marketplace
# or local development:
cc --plugin-dir /path/to/plugin
```

### Environment Variables
- `CLAUDE_PLUGIN_ROOT` — plugin directory (portable paths)
- `CLAUDE_ENV_FILE` — write env vars from SessionStart hooks
- `SECURITY_GUIDANCE_DISABLE` — kill switch for security plugin
- Various per-feature toggles

### Tool Permission Model
- `"ask"` — prompt user before execution
- `"allow"` — auto-approve (trusted context)
- Per-command `allowed-tools` scoping

---

## 📊 12. Summary: ECC Feature Matrix

| Category | Features | Maturity |
|----------|----------|----------|
| **Plugin System** | Auto-discovery, manifest, portable paths | Production |
| **Commands** | Markdown, arguments, file refs, bash exec, tool scoping | Production |
| **Agents** | YAML frontmatter, auto-trigger, model selection, parallel spawn | Production |
| **Hooks** | 9 events, prompt+command types, parallel execution | Production |
| **MCP** | 4 transports, multi-server, env expansion, OAuth | Production |
| **Skills** | Auto-activation, references, examples | Production |
| **Security** | 2-layer review, git baseline, agentic race, kill switches | Production |
| **Multi-Agent** | State files, tmux coordination, git worktrees | Production |
| **CLI Scoping** | `Bash(pattern:*)` allowlists | Production |
| **Settings** | `.local.md` files with YAML frontmatter + markdown body | Production |

---

*End of ECC feature catalog*
