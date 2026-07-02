# HERMES_TOPIC_15 — Skill Gap Audit & Per-Role Skill Packs

**Date:** 2026-07-01
**Status:** IN_PROGRESS
**Scope:** Identifying missing skills, adopting external patterns, per-role organization
**Evidence:** GitHub research (awesome-cursorrules, Claude Code plugins, OpenCode config)

---

## 1. Current Skill Inventory (17 total as of 2026-07-02)

| Category | Skill | Role |
|----------|-------|------|
| executor | folder-structure | executor |
| executor | security-execution | executor |
| executor | git-workflow | executor |
| executor | migration-safety | executor |
| executor | testing-strategy | executor |
| code-review | silent-failure-hunter | reviewer |
| code-review | type-design-analyzer | reviewer |
| code-review | code-simplifier | reviewer |
| governance | code-quality-audit | reviewer/audit |
| devops | deploy-hermes | executor |
| devops | hermes-ci-cd | executor |
| runtime-config | hermes-governance | planner/pm |
| runtime-config | task-query-routing | planner/pm |

---

## 2. Identified Gaps (Priority Order)

### P1 — High Impact

| Skill | Why | Source |
|-------|-----|--------|
| `ui-ux-design-system` | Frontend projects need design guidance | Cursor: `toss-style-design-system` |
| `devsecops-appsec` | Comprehensive security beyond code-level | Cursor: `security-devsecops-ssdls-appsec` |
| `anti-hallucination` | LLMs fabricate APIs/patterns | Cursor: `anti-sycophancy-code-discipline` |
| `structured-output` | All skills lack severity + confidence scoring | ECC: pr-review-toolkit patterns |

### P2 — Medium Impact

| Skill | Why | Source |
|-------|-----|--------|
| `accessibility` | All frontend projects should be WCAG-aware | Cursor: `playwright-accessibility-testing` |
| `performance-review` | N+1, bundle size, memory leaks | ECC: code-reviewer performance subset |
| `architect-patterns` | No skill for architect role decisions | Original |
| `planner-templates` | No skill for plan structure consistency | Original |

### P3 — Low Priority / Later

| Skill | Why | Source |
|-------|-----|--------|
| `comment-analyzer` | Comment rot detection | ECC: comment-analyzer |
| `pr-test-analyzer` | Behavioral coverage analysis | ECC: pr-test-analyzer |
| `documentation-writer` | Handoff/README generation | Covered by planner output |

---

## 3. External Sources Researched

### awesome-cursorrules (PatrickJS) — 14K+ stars

Format: `.mdc` files with `description`, `globs`, `alwaysApply` frontmatter.
Philosophy: Context injection per file type. Not agents, just rules.

**High-value rules to port:**

```
1. security-devsecops-ssdls-appsec.mdc
   - General security principles (no hardcoded secrets, no eval)
   - Database security (parameterized queries, least privilege)
   - Dependency management (verified sources, SCA scanning)
   - Auth & authorization (RBAC, bcrypt/argon2, MFA)
   - Secure SDLC (SAST, DAST, secret scanning, IaC scan)
   - Monitoring & feedback (RASP, WAF, pentesting)
   - Compliance (OWASP Top 10, NIST, ISO 27001)

2. toss-style-design-system.mdc
   - Typography scale with roles
   - Color: one accent + grayscale hierarchy
   - Layout rhythm: spacing tokens, section flow
   - Cards: subtle shadows, restrained radius
   - Dark mode: rebuild grayscale, don't invert
   - Accessibility: WCAG AA, focus states, touch targets, semantic HTML
   - Common mistakes: one-off spacing, mixed accents, overuse of cards

3. anti-sycophancy-code-discipline.mdc
   - 17 directives blocking LLM honesty failures:
     - Hallucinated APIs
     - Invented signatures
     - False-confidence validation
     - Manufactured-urgency capitulation
     - Authority-driven softening
     - Self-referential comments
```

### Claude Code Plugins — PR Review Toolkit

Format: Agent `.md` with YAML frontmatter + system prompt.
Philosophy: Autonomous agents with confidence scoring.

**Key patterns to adopt:**
- Confidence scoring (0-100 or CRITICAL/HIGH/MEDIUM)
- Structured output format per finding (Location, Severity, Issue, Impact, Fix)
- Model selection per complexity (haiku for simple, opus for deep)
- Proactive triggering based on context

### OpenCode (sst/opencode) — 181K stars

Format: JSON config + `.opencode/agents/*.md`
Philosophy: Simpler agents, config-driven tool restrictions.

```json
{
  "agent": {
    "code-reviewer": {
      "prompt": "...",
      "tools": { "write": false, "edit": false }
    }
  }
}
```

**Key insight:** Agent = role + tool restrictions. Read-only agents (plan mode) vs full-access agents (build mode).

---

## 4. Per-LLM Skill Loading (Target State)

Skills are loaded as context per-LLM session based on the task type (not Hermes role).
Each LLM gets relevant skills injected — no role reorganization needed.

```
skills/
├── coding/
│   ├── folder-structure/SKILL.md        ✅ exists
│   ├── security-execution/SKILL.md      ✅ exists
│   ├── git-workflow/SKILL.md            ✅ exists
│   ├── migration-safety/SKILL.md        ✅ exists
│   ├── testing-strategy/SKILL.md        ✅ exists
│   └── anti-hallucination/SKILL.md      ← NEW: prevent LLM fabrication
├── review/
│   ├── silent-failure-hunter/SKILL.md   ✅ exists
│   ├── type-design-analyzer/SKILL.md    ✅ exists
│   ├── code-simplifier/SKILL.md         ✅ exists
│   ├── performance-review/SKILL.md      ← NEW
│   └── accessibility/SKILL.md           ← NEW
├── governance/
│   ├── code-quality-audit/SKILL.md      ✅ exists
│   ├── devsecops-appsec/SKILL.md        ← NEW: from Cursor rule
│   └── hermes-governance/SKILL.md       ✅ exists
├── ui-ux/
│   ├── design-system/SKILL.md           ← NEW: from Toss-style
│   └── responsive-patterns/SKILL.md     ← NEW
└── devops/
    ├── deploy-hermes/SKILL.md           ✅ exists
    └── hermes-ci-cd/SKILL.md            ✅ exists
```

**Loading strategy:** LLM gets skills injected based on what it's doing:
- Writing code → `coding/*` skills
- Reviewing PR → `review/*` skills
- UI work → `ui-ux/*` + `coding/*` skills
- Security audit → `governance/devsecops-appsec` skill
- Any LLM task → `anti-hallucination` always loaded

---

## 5. Implementation Priority

### Phase 1: Port External Rules (Now)
- [ ] Port `devsecops-appsec` → `skills/governance/devsecops-appsec/`
- [ ] Port `toss-style-design-system` → `skills/ui-ux/design-system/`
- [ ] Create `anti-hallucination` → `skills/executor/anti-hallucination/`

### Phase 2: Add Structured Output (Next)
- [ ] Define universal finding format for all review skills
- [ ] Add confidence/severity scoring to existing skills
- [ ] Add output format spec to each skill

### Phase 3: Skill Loading in Context Pack
- [ ] Update context-pack.ts to load skills by task type
- [ ] `anti-hallucination` always injected
- [ ] UI tasks get `ui-ux/*` automatically

### Phase 4: Integration with Forensight
- [ ] Skills auto-load based on active role in pipeline
- [ ] Skill references available via MCP tool
- [ ] Skill validation on PR (is the skill followed?)

---

## 6. Notes

- Skills = context text injected to any LLM, not tied to Hermes roles
- Any LLM (OpenCode, Claude Code, Cursor, Copilot) can consume these skills
- No need to change Hermes role system — skills are orthogonal
- Loading logic lives in context-pack.ts (task-type detection)
- Product-specific references (SmartPOS etc) do NOT belong in skills
- Skills are GENERAL purpose — applicable to any project PM manages

---

## 7. References

- https://github.com/PatrickJS/awesome-cursorrules (14K+ stars)
- https://github.com/anthropics/claude-code/tree/main/plugins/pr-review-toolkit
- https://github.com/anthropics/claude-code/tree/main/plugins/security-guidance
- https://opencode.ai/docs/config (agents, skills, rules)
- https://opencode.ai/docs/skills (skill format)

---

## Current Truth Update — 2026-07-02

Current known gaps:
- `skills/README.md` format spec was missing; add it before expanding skills further.
- Direct `skill-loader` selection tests are still needed.
- High-risk domain selection must force relevant governance/security skills for RBAC/tenant/payment/stock/schema.
- Skill selection should be role-aware, capped, deduped, and budgeted after injection.
- Anti-hallucination order must match docs/code; current loader behavior should be tested before changing semantics.
- Product-specific SmartPOS references do not belong in generic skills.

*Status: UPDATED_FOLLOW_UP — inventory reconciled; hardening remains active follow-up.*
