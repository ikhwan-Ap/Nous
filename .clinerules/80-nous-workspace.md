# Nous Workspace

Agent-owned workspace. Local only, do not commit.

## Structure

```
projects/<slug>/
├── nous-workspace/
│   ├── WORKSPACE.md       ← state: active plans, blocked, notes; must say root AGENTS.md is followed first
│   ├── INDEX_EVIDENCE.md  ← hermes: human map of evidence/smoke/graphify (see MCP_LAYER_FOLDERS.md)
│   ├── plans/             ← plans written from PM brief or own initiative
│   └── achieved/          ← done plans, moved here on completion
├── runtime/
│   ├── evidence/          ← proof: audits, smoke/, composer/executor/jobs
│   └── graphify/          ← code graph ONLY (not memory dumps)
└── test/                  ← agent-owned test runners/scripts for proof; keep here unless PM asks for repo test suite
```

Hermes index: `projects/hermes/nous-workspace/INDEX_EVIDENCE.md`. Skill: `skills/governance/hermes-workspace/SKILL.md`.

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

External project source code lives outside Hermes repo. To get file paths/content:

| Need | Method |
|------|--------|
| File list | Prefer live FS / `repo_*`. Graphify (structure only): `projects/<slug>/runtime/graphify/graph.json` (legacy `.graphify/` read fallback; may be stale) |
| Browse dirs | `GET /api/browse-dirs?path=<relative-from-workspaceRoot>` (workspaceRoot = `D:\App\laragon\www`) |
| Source root | `<workspaceRoot>/<path>` (e.g. `D:\App\laragon\www\JS-Project\my-monorepo`) |
| Read file | Direct filesystem read: `<sourceRoot>/<relative-path>` |
| Project metadata | DB table `projects` + `project_topic_sources` (query via `HERMES_DATABASE_URL`) |
| Filter patterns | PowerShell: `(manifest.json).PSObject.Properties.Name \| Where-Object { $_ -match "pattern" }` |

**How to find source root:**
1. Check `WORKSPACE.md` first — if already discovered, use cached value
2. If not cached: `Get-ChildItem "<workspaceRoot>/<path>" -ErrorAction SilentlyContinue`
3. Or browse API: `GET /api/browse-dirs?path=<relative-from-workspaceRoot>` (needs auth token)
4. Filesystem direct read: `D:\App\laragon\www\<path>` (workspaceRoot may vary)

**WARNING:** Graphify manifest may be STALE (pre-refactor). Always verify against live filesystem.
Use `Get-ChildItem -Recurse -Filter "*Pattern*"` on source root for accurate file list.

**After discovering paths → write to WORKSPACE.md:**
```markdown
## Source Root
`D:\App\laragon\www\JS-Project\<slug>`

## Discovered Paths
- [date]: [what was found]
```
This avoids re-querying every session.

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
