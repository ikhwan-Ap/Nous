# Nous Workspace

Agent-owned workspace. Local only, do not commit.

## Structure

```
projects/<slug>/
├── nous-workspace/
│   ├── WORKSPACE.md    ← state: active plans, blocked, notes
│   ├── plans/          ← plans written from PM brief or own initiative
│   └── achieved/       ← done plans, moved here on completion
├── runtime/
│   └── evidence/       ← runtime proof: JSON, reports, composer/executor artifacts
└── test/               ← agent-owned test runners/scripts for proof
```

## Strict Rules

1. **Every task → MD first.** No work without paper trail.
   - PM says "audit X" → create `plans/AUDIT_X.md` first.
   - PM says "plan and execute Y" → create plan, then work.

2. **Update as you work.** Not just session end.
   - Composer dispatch → note case ID in plan.
   - Composer returns → synthesize result into plan.
   - Executor done → update plan status.
   - Blocked → note in WORKSPACE.md.

3. **Achieve yourself.** Don't wait PM.
   - Task complete → move `plans/X.md` → `achieved/X.md`.
   - Update WORKSPACE.md.

4. **Session start → read WORKSPACE.md.**
   - Know what's active before starting new work.
   - Check blocked items.

5. **Multi-agent.**
   - This workspace = yours (Nous).
   - Other agents have their own workspace.
   - Claim task → write in WORKSPACE.md.
   - Don't touch other agent's plans.

6. **Composer/executor results = internal.**
   - Raw JSON in `runtime/evidence/` = your reference.
   - YOU synthesize into readable plan updates.
   - PM reads your plan MD, not raw JSON.

## Data Sources for External Projects

| Need | Method |
|------|--------|
| File list | `projects/<slug>/.graphify/manifest.json` → keys = relative paths |
| Browse dirs | `GET /api/browse-dirs?path=<relative-from-workspaceRoot>` |
| Source root | `<workspaceRoot>/<path>` (e.g. `D:\App\laragon\www\JS-Project\my-monorepo`) |
| Read file | Direct filesystem: `<sourceRoot>/<relative-path>` |
| Project metadata | DB table `projects` + `project_topic_sources` |

**Finding source root:**
1. Check `WORKSPACE.md` first (cached value).
2. `Get-ChildItem "<workspaceRoot>/<path>" -ErrorAction SilentlyContinue`.
3. Browse API: `GET /api/browse-dirs?path=<relative>`.
4. Direct: `D:\App\laragon\www\<path>`.

**WARNING:** Graphify manifest may be STALE. Verify against live filesystem.

## Plan Template

```markdown
# [TASK_NAME]

## Brief
[What PM asked / what you're doing]

## Status
- [ ] Phase 1: ...
- [ ] Phase 2: ...

## Composer Cases
- R00x: [question] → [verdict]

## Conclusion
[Your synthesis when done]
```

## Cline Adaptation

- Do not create Nous workspace plans unless PM explicitly asks.
- If task needs paper trail, prefer smallest relevant `.clinerules/` or docs change.
- Composer/executor raw outputs are internal; final answer is synthesized.
