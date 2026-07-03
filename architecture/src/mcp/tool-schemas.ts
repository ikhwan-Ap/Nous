/**
 * MCP Tool Schemas — extracted from hermes-mcp-server.ts (R2 split).
 * Pure data: no side effects, no imports from runtime modules.
 */

export const SERVER_INFO = { name: 'hermes-governance', version: '0.1.0' };

export const TOOLS = [
  {
    name: 'classify_project_context',
    description: 'Classify question -> subjectProject/knowledgeSource/llmRole. No LLM. Use first.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Mechanical task for external workers. Max 4000 chars.' },
        question: { type: 'string' },
        manualOverride: { type: 'string', enum: ['smartpos', 'hermes', 'general', 'unknown'] },
      },
      required: ['question'],
    },
  },
  {
    name: 'reconcile_high_risk',
    description: 'MD vs code reconcile (rbac/tenant/stock/payment). Verdicts: CONFIRMED_BY_CODE/MD_ONLY/CONFLICT/STALE.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        evidenceHits: { type: 'array' },
      },
      required: ['question'],
    },
  },
  {
    name: 'task_index',
    description: 'Task list. Default mode=active (in_progress+planned, slim). Pakai project_brief untuk ringkasan presentasi. mode=full hanya jika perlu semua row.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['summary', 'active', 'full'] },
        status: { type: 'string', enum: ['in_progress', 'planned', 'completed', 'cancelled', 'unknown'] },
        layer: { type: 'string', enum: ['hermes', 'smartpos', 'all'] },
        q: { type: 'string', description: 'Filter substring id/title/rawStatus.' },
        limit: { type: 'number', description: 'Default 20, max 100.' },
      },
    },
  },
  {
    name: 'registry_lookup',
    description: 'Cek path di registry: level/sensitivity/authority/blocked.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    },
  },
  {
    name: 'retrieval_failure_message',
    description: 'NEEDS_EVIDENCE message + footer untuk pertanyaan project tanpa hits.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        manualOverride: { type: 'string', enum: ['smartpos', 'hermes', 'general', 'unknown'] },
      },
      required: ['question'],
    },
  },
  {
    name: 'posture_footer',
    description: 'Footer subjectProject/knowledgeSource/confidence/llmRole untuk jawaban high-risk.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        manualOverride: { type: 'string', enum: ['smartpos', 'hermes', 'general', 'unknown'] },
      },
      required: ['question'],
    },
  },
  // Stage F — safety
  {
    name: 'action_gate',
    description: 'Action verdict: allowed_read_only / needs_pm_review / blocked. WAJIB sebelum propose action.',
    inputSchema: {
      type: 'object',
      properties: { action: { type: 'string' } },
      required: ['action'],
    },
  },
  {
    name: 'mission_boundary_check',
    description: 'Cek mission boundary: posture/scope/verdict/pmActivationRequired. C-013/14/15 closed; C-016 backlog.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        pmApproved: { type: 'boolean', description: 'PM explicit approval. For Hermes framework execution, this marks the mission as activated.' },
      },
      required: ['question'],
    },
  },
  {
    name: 'runtime_state',
    description: 'Snapshot: runtime/mode/autonomous/writeAccess. Default autonomous=false.',
    inputSchema: { type: 'object', properties: {} },
  },
  // Stage G — quick wins
  {
    name: 'quiet_decision_lookup',
    description: 'Lookup DEC-xxx / C-xxx decision summary tanpa LLM.',
    inputSchema: {
      type: 'object',
      properties: { question: { type: 'string' } },
      required: ['question'],
    },
  },
  {
    name: 'code_index_summary',
    description: 'SmartPOS code index agregat: roles/scopes/permissions/models/file count.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'registry_overview',
    description: 'Registry agregat: domain, level/sensitivity counts, hard_blocks.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_briefs',
    description: 'Daftar 10 curated business flow briefs SmartPOS.',
    inputSchema: { type: 'object', properties: {} },
  },
  // Stage H — governance memory (read-only)
  {
    name: 'governance_memory_search',
    description: 'Cari di curated/clean summary/drafts/TASK_LEDGER/ACTIVE_STATE/FINAL_DECISIONS. No LLM.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'number' },
      },
      required: ['query'],
    },
  },
  // Stage I — critic
  {
    name: 'critique_answer',
    description: 'Validasi answer vs evidence: verdict (usable/needs_review/discuss_further) + confidence.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        answer: { type: 'string' },
        iterations: { type: 'number' },
      },
      required: ['question', 'answer'],
    },
  },
  {
    name: 'synthesize_with_role',
    description: 'Hermes role model (architect/planner/audit/reviewer/rag/general/light) untuk deep reasoning. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        role: { type: 'string', enum: ['architect', 'planner', 'audit', 'reviewer', 'rag', 'general', 'light', 'executor'] },
        useProjectEvidence: { type: 'boolean' },
        context: { type: 'string', description: 'Pre-built context from compose_context (optional). When provided, synthesize_with_role will skip internal search and use this context directly.' },
        chunked: { type: 'boolean', description: 'Split large context into smaller LLM calls, then synthesize final answer.' },
        chunkSizeChars: { type: 'number', description: 'Context chunk size. Default 10000, min 4000, max 16000.' },
        chunkRole: { type: 'string', enum: ['light', 'reviewer', 'audit'], description: 'Role used to summarize each chunk. Default light.' },
        disableFallback: { type: 'boolean', description: 'Disable automatic fallback when selected role returns null.' },
      },
      required: ['question', 'role'],
    },
  },
  {
    name: 'record_answer_learning',
    description: 'Critique + simpan answer ke memory (assistant_knowledge/feedback) jika usable.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        answer: { type: 'string' },
        source: { type: 'string' },
      },
      required: ['question', 'answer'],
    },
  },
  {
    name: 'llm_models',
    description: 'Map role -> 9router model dari config/hermes-llm.json.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'compose_context',
    description: 'Composer: context pack + routing plan (complexity/primaryRole/escalateTo/verdict). Untuk task kompleks lalu lanjut synthesize_with_role.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        role: { type: 'string', enum: ['architect', 'planner', 'reviewer', 'qa', 'general'] },
      },
      required: ['question'],
    },
  },
  {
    name: 'project_brief',
    description: 'Pre-processed task summary (active/waiting_pm/actionable/blocked + top tasks, <=500 token). Pakai INI untuk pertanyaan task aktif, bukan task_index full.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Top tasks. Default 5, max 10.' },
      },
    },
  },
  // ========================================
  // TOPIC-0 Phase 3: Repo Tools (git status / diff / file read / search)
  // Scope-locked to active project. Read-only. Registry-gated for sensitive paths.
  // ========================================
  {
    name: 'repo_status',
    description: 'Git status snapshot dari project aktif (branch, ahead/behind, modified/staged/untracked counts). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectSlug: { type: 'string', description: 'Override project slug. Default: active project (HERMES_PROJECT_SLUG).' },
      },
    },
  },
  {
    name: 'repo_diff_stat',
    description: 'Ringkasan diff (files / insertions / deletions). Default vs HEAD. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectSlug: { type: 'string' },
        base: { type: 'string', description: 'Base ref (mis. "main" atau commit hash). Default: HEAD (working tree changes).' },
      },
    },
  },
  {
    name: 'repo_diff_files',
    description: 'Daftar file yang berubah dengan numstat per file. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectSlug: { type: 'string' },
        base: { type: 'string' },
      },
    },
  },
  {
    name: 'repo_diff_hunks',
    description: 'Diff hunks (actual lines added/removed). Bisa filter ke file tertentu. maxLines default 200. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectSlug: { type: 'string' },
        files: { type: 'array', items: { type: 'string' }, description: 'Filter ke file tertentu.' },
        maxLines: { type: 'number', description: 'Max lines per hunk. Default 200, max 1000.' },
      },
    },
  },
  {
    name: 'repo_show_commit',
    description: 'Detail commit (hash, author, date, subject, body, files). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectSlug: { type: 'string' },
        hash: { type: 'string', description: 'Commit hash atau ref.' },
      },
      required: ['hash'],
    },
  },
  {
    name: 'repo_recent_commits',
    description: 'List commit terakhir. Default 10. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectSlug: { type: 'string' },
        limit: { type: 'number', description: 'Default 10, max 50.' },
      },
    },
  },
  {
    name: 'repo_read_file',
    description: 'Baca isi file dari project aktif. Registry-gated (blocked path tidak bisa dibaca). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectSlug: { type: 'string' },
        path: { type: 'string', description: 'Path relatif terhadap repo root project.' },
        maxChars: { type: 'number', description: 'Max chars (default 60000).' },
      },
      required: ['path'],
    },
  },
  {
    name: 'repo_search',
    description: 'Git grep di project aktif (case-insensitive). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        projectSlug: { type: 'string' },
        query: { type: 'string', description: 'Kata kunci.' },
        limit: { type: 'number', description: 'Default 50, max 200.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'detect_signal',
    description: 'Deteksi signal tier (LIGHT/MEDIUM/HEAVY/CRITICAL) untuk routing optimal. Panggil SEBELUM memutuskan tool apa yang akan dipakai. Return: tier, handler recommendation, reason, estimated tokens.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Pertanyaan user.' },
      },
      required: ['question'],
    },
  },
  {
    name: 'composer_chain',
    description: 'Single-role composer call. USE: simple questions needing 1 perspective (e.g. quick planner draft, architect structure check). NOT: multi-perspective review (use parallel_composer_chain), file-by-file analysis (use task_swarm), code changes (use executor_pool).',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        role: { type: 'string', enum: ['architect', 'planner', 'reviewer', 'audit', 'general'], default: 'planner' },
        caseId: { type: 'string', description: 'Case ID untuk melanjutkan case yang sudah ada.' },
        targets: { type: 'array', items: { type: 'string' }, description: 'Target files/folders to scan before LLM call.' },
        includePaths: { type: 'array', items: { type: 'string' }, description: 'Paths to scan.' },
        patterns: { type: 'array', items: { type: 'string' }, description: 'Filename patterns to match.' },
        includeExtensions: { type: 'array', items: { type: 'string' }, description: 'File extensions to include.' },
        excludePaths: { type: 'array', items: { type: 'string' }, description: 'Paths to exclude.' },
        maxFileChars: { type: 'number', description: 'Max chars to read per file.' },
        evidenceWorkers: { type: 'boolean', description: 'Use read-only external worker to gather missing evidence before role answer. Requires clean git tree; no writes allowed.' },
        evidenceWorkerTools: { type: 'array', items: { type: 'string', enum: ['opencode', 'claude-code'] }, description: 'Allowed read-only evidence worker tools.' },
        evidenceWorkerCount: { type: 'number', description: 'Max read-only evidence workers (1-3).' },
        evidenceWorkerTimeoutMs: { type: 'number', description: 'Read-only evidence worker timeout. Default 45000ms.' },
      },
      required: ['question'],
    },
  },
  {
    name: 'parallel_composer_chain',
    description: 'Multi-role parallel composer. USE: team review needing multiple perspectives (reviewer+audit+qa), execution planning (architect+planner+reviewer+audit), batch_audit mode for project forensics. NOT: single-role queries (use composer_chain), per-file granular review (use task_swarm), applying code changes (use executor_pool).',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        roles: {
          type: 'array',
          items: { type: 'string', enum: ['architect', 'planner', 'reviewer', 'audit', 'qa', 'general'] },
          description: 'Roles yang akan dijalankan paralel. Contoh: ["reviewer","audit","qa"] untuk team_review, atau ["architect","planner","reviewer","audit"] untuk execution.',
        },
        mode: { type: 'string', enum: ['team_review', 'execution', 'batch_audit', 'file_review'], default: 'team_review', description: 'team_review/execution = multi-role parallel. file_review = per-file swarm (replaces task_swarm). batch_audit = project forensics (heavy, PM-gated).' },
        evidenceMode: { type: 'string', enum: ['packet_only', 'project_evidence', 'hybrid'], default: 'packet_only', description: 'packet_only untuk worker hemat; project_evidence untuk judge/final; hybrid untuk packet + capped context.' },
        targets: { type: 'array', items: { type: 'string' }, description: 'Target files/folders to scan before LLM call.' },
        includePaths: { type: 'array', items: { type: 'string' }, description: 'Paths to scan.' },
        patterns: { type: 'array', items: { type: 'string' }, description: 'Filename patterns to match.' },
        includeExtensions: { type: 'array', items: { type: 'string' }, description: 'File extensions to include.' },
        excludePaths: { type: 'array', items: { type: 'string' }, description: 'Paths to exclude.' },
        maxFileChars: { type: 'number', description: 'Max chars to read per file.' },
        timeoutMs: { type: 'number', description: 'Per-role hard timeout in ms. Default 45000, min 5000, max 180000.' },
        staggerMs: { type: 'number', description: 'Delay antar role in ms. Default 0.' },
        maxRetries: { type: 'number', description: 'Retry loops per role after model list exhausted. Default 0, max 3.' },
        enableFallback: { type: 'boolean', description: 'Try configured fallback models when primary times out/errors. Default true.' },
        maxContextChars: { type: 'number', description: 'Cap context passed to each role. Default 8000 for packet_only, 24000 otherwise.' },
        pmApproved: { type: 'boolean', description: 'PM explicit approval — bypass session identity check. Pass true when calling from external MCP client (Cline, VS Code extension) where PM session is not auto-detected. Equivalent to PM "lanjut/ok" from Telegram.' },
        projectSlug: { type: 'string', description: 'Project slug for multiproject routing. Default: HERMES_PROJECT_SLUG env or "hermes".' },
        applyPatches: { type: 'boolean', description: 'Allow bounded executor to apply patches. Default false. Requires pmApproved + approvalScope + allowedFiles.' },
        safeExecutor: { type: 'boolean', description: 'Enable safe executor mode (allowlisted commands only). Default false.' },
        allowedFiles: { type: 'array', items: { type: 'string' }, description: 'File paths executor may modify. Max 50 entries. Required if applyPatches=true.' },
        approvalScope: { type: 'string', description: 'Scope description for PM approval. Max 200 chars. Required if applyPatches=true.' },
        strictWorkerJson: { type: 'boolean', description: 'Enforce strict JSON contract for worker output. Default false.' },
        autoLoop: { type: 'boolean', description: 'Enable auto-loop for executor iterations. Default false.' },
        maxLoops: { type: 'number', description: 'Max executor loop iterations. 0-3, default 1.' },
        externalWorkers: { type: 'boolean', description: 'Dispatch to external worker processes. Default false.' },
        evidenceWorkers: { type: 'boolean', description: 'Use read-only external workers to gather missing evidence before composer roles answer. Requires clean git tree; no writes allowed.' },
        evidenceWorkerTools: { type: 'array', items: { type: 'string', enum: ['opencode', 'claude-code'] }, description: 'Allowed read-only evidence worker tools.' },
        evidenceWorkerCount: { type: 'number', description: 'Max read-only evidence workers per role (1-3).' },
        evidenceWorkerTimeoutMs: { type: 'number', description: 'Read-only evidence worker timeout per role. Default 45000ms.' },
        judgeMode: { type: 'string', enum: ['heuristic', 'llm', 'both'], description: 'batch_audit only: judge mode for project forensics. Default both.' },
        batchSize: { type: 'number', description: 'batch_audit only: files per batch. Default 12.' },
        maxBatches: { type: 'number', description: 'batch_audit only: max file batches. Default 8.' },
        prepareExecutorPack: { type: 'boolean', description: 'batch_audit only: prepare executor task pack from confirmed findings. Does not execute.' },
        judgeConsolidation: { type: 'boolean', description: 'batch_audit only: run consolidation judge after normalized report.' },
      },
      required: ['question'],
    },
  },
  {
    name: 'pm_approve_next_role',
    description: 'PM menyetujui langkah composer. Buka gate awaiting_pm → in_progress.',
    inputSchema: {
      type: 'object',
      properties: {
        caseId: { type: 'string', description: 'Case ID dari composer_chain.' },
      },
      required: ['caseId'],
    },
  },
  {
    name: 'promote_to_evidence',
    description: 'Promote composer chain output ke evidence. Artifacts disalin ke Hermes/evidence/.',
    inputSchema: {
      type: 'object',
      properties: {
        caseId: { type: 'string', description: 'Case ID dari composer_chain.' },
      },
      required: ['caseId'],
    },
  },
  {
    name: 'task_swarm',
    description: 'Per-file parallel review swarm. USE: reviewing multiple specific files with per-file verdict, granular file-by-file analysis where each file = 1 task. NOT: project-wide analysis (use parallel_composer_chain batch_audit), applying code changes (use executor_pool), single question/single role (use composer_chain).',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Review question or objective.' },
        targets: { type: 'array', items: { type: 'string' }, description: 'Target files to review. Each becomes 1 task. Max 50.' },
        roles: { type: 'array', items: { type: 'string', enum: ['reviewer', 'audit', 'qa'] }, description: 'Roles to run per task. Default: [reviewer, audit, qa].' },
        concurrencyWindow: { type: 'number', description: 'Max tasks running at once. Default 3, max 10.' },
        timeoutMs: { type: 'number', description: 'Per-role timeout. Default 30000.' },
        staggerMs: { type: 'number', description: 'Delay between role starts within a task. Default 0.' },
        maxFileChars: { type: 'number', description: 'Max chars to read per file. Default 6000.' },
        maxContextChars: { type: 'number', description: 'Max context chars for project_evidence mode. Default 16000.' },
        evidenceMode: { type: 'string', enum: ['packet_only', 'project_evidence'], description: 'packet_only: just file content. project_evidence: full context pack. Default packet_only.' },
        runId: { type: 'string', description: 'Optional artifact run id when persistAggregate=true.' },
        persistAggregate: { type: 'boolean', description: 'Write aggregate JSON under .hermes/task-swarm/. Default false.' },
      },
      required: ['question', 'targets'],
    },
  },
  {
    name: 'governance_health_check',
    description: 'Read-only health check for governance seams: compression cache, memory stats/recall, and parallel context-sharing readiness.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Optional representative question for context/recall checks.' },
      },
    },
  },
  {
    name: 'feedback_rules',
    description: 'Manage legacy feedback proposals and Phase 6 decision candidates. Actions: stats, list, approve, reject, detect, detail, approve_new, approve_update, approve_supersede, edit, defer, retire, migrate_legacy, link_artifact.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['stats', 'list', 'approve', 'reject', 'detect', 'detail', 'approve_new', 'approve_update', 'approve_supersede', 'edit', 'defer', 'retire', 'migrate_legacy', 'link_artifact'], description: 'Action to run.' },
        proposalId: { type: 'string', description: 'Legacy proposal id for approve/reject, or candidate id for candidate actions.' },
        reviewedBy: { type: 'string', description: 'Reviewer name/id for approve/reject/approve_*/defer/retire. Default PM.' },
        text: { type: 'string', description: 'Candidate text for detect.' },
        sourceKind: { type: 'string', enum: ['chat', 'artifact', 'memory', 'decision', 'file', 'critic'], description: 'Candidate source kind.' },
        sourceId: { type: 'string', description: 'Source identifier.' },
        sourcePath: { type: 'string', description: 'Source path.' },
        scope: { type: 'string', enum: ['global', 'workspace', 'project'], description: 'Candidate scope.' },
        projectSlug: { type: 'string', description: 'Project slug for project-scoped candidates.' },
        type: { type: 'string', enum: ['rule', 'decision_note', 'workflow_preference', 'evidence_note', 'supersession'], description: 'Candidate type.' },
        status: { type: 'string', description: 'List filter status.' },
        limit: { type: 'number', description: 'List limit.' },
        title: { type: 'string', description: 'Edited candidate title.' },
        summary: { type: 'string', description: 'Edited candidate summary.' },
        content: { type: 'string', description: 'Edited candidate content.' },
        proposedAction: { type: 'string', description: 'Edited candidate proposed action.' },
        artifactId: { type: 'string', description: 'Artifact id for link_artifact.' },
        relation: { type: 'string', enum: ['source', 'related', 'supersedes', 'contradicts', 'evidence'], description: 'Artifact relation.' },
      },
      required: ['action'],
    },
  },
  // EXECUTOR lane (Rule 15) — external worker LLM lane + bounded patch apply
  {
    name: 'executor_pool',
    description: 'Bounded mechanical execution via patches or external workers. USE: applying code changes with PM approval, batch file transformations, running safe commands. NOT: analysis/audit/planning (use composer tools), review without changes (use task_swarm). Requires pmApproved=true + allowedFiles.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Mechanical task for external workers. Required when externalWorkers=true and patches empty.' },
        patches: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Relative file path.' },
              oldString: { type: 'string', description: 'Exact text to find (must be unique in file).' },
              newString: { type: 'string', description: 'Replacement text.' },
            },
            required: ['path', 'oldString', 'newString'],
          },
          description: 'Array of patches to apply. Max 10.',
        },
        allowedFiles: {
          type: 'array',
          items: { type: 'string' },
          description: 'File paths executor may modify. Max 50 entries. Required with pmApproved=true.',
        },
        pmApproved: { type: 'boolean', description: 'PM explicit approval. Default false. MUST be true to execute.' },
        approvalScope: { type: 'string', description: 'Scope description for PM approval. Max 200 chars. Required with pmApproved=true.' },
        safeExecutor: { type: 'boolean', description: 'Enable safe executor mode (allowlisted commands only). Default false.' },
        externalWorkers: { type: 'boolean', description: 'Dispatch external LLM workers to produce WorkerContract JSON. Default false.' },
        workerCount: { type: 'number', description: 'Max external worker batches. Current clamp from config/code max 8.' },
        workerTools: { type: 'array', items: { type: 'string', enum: ['opencode', 'claude-code'] }, description: 'Preferred external worker tools.' },
        projectSlug: { type: 'string', description: 'Project slug for artifact/safe-command scoping. Defaults to MCP runtime project.' },
        commands: {
          type: 'array',
          items: { type: 'string' },
          description: 'Allowlisted commands to run after patches. Max 5.',
        },
      },
      required: ['allowedFiles', 'pmApproved', 'approvalScope'],
    },
  },
  // ASYNC EXECUTOR lane — non-blocking dispatch for long-running jobs
  {
    name: 'executor_dispatch',
    description: 'Fire-and-forget async executor. Spawns detached child process, returns jobId immediately. Poll executor_status for result. Use for long-running commands (Playwright, builds). Same args as executor_pool.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Task description for worker. Max 4000 chars.' },
        patches: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, oldString: { type: 'string' }, newString: { type: 'string' } }, required: ['path', 'oldString', 'newString'] }, description: 'Patches to apply. Max 10.' },
        allowedFiles: { type: 'array', items: { type: 'string' }, description: 'File paths executor may modify. Max 50.' },
        pmApproved: { type: 'boolean', description: 'PM explicit approval. MUST be true.' },
        approvalScope: { type: 'string', description: 'Scope description. Max 200 chars.' },
        safeExecutor: { type: 'boolean', description: 'Enable safe executor mode.' },
        externalWorkers: { type: 'boolean', description: 'Dispatch external LLM workers.' },
        workerCount: { type: 'number', description: 'Max worker batches (1-8).' },
        workerTools: { type: 'array', items: { type: 'string', enum: ['opencode', 'claude-code'] } },
        projectSlug: { type: 'string' },
        commands: { type: 'array', items: { type: 'string' }, description: 'Allowlisted commands. Max 5.' },
      },
      required: ['allowedFiles', 'pmApproved', 'approvalScope'],
    },
  },
  {
    name: 'executor_status',
    description: 'Poll status/result of a dispatched executor job. Returns status (queued/running/finished/failed) + result when done.',
    inputSchema: {
      type: 'object',
      properties: { jobId: { type: 'string', description: 'Job ID from executor_dispatch.' } },
      required: ['jobId'],
    },
  },
  {
    name: 'executor_list',
    description: 'List recent executor jobs (dispatched + pool). Shows status, verdict, timestamps.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', description: 'Max results. Default 20.' } },
    },
  },

  {
    name: 'request_context_compaction',
    description: 'Request context compaction when input exceeds budget. Agent can call this to compact active context safely. Returns compacted context summary.',
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Reason for compaction request.' },
        targetRatio: { type: 'number', description: 'Target compression ratio (optional).' },
        preserve: { type: 'array', items: { type: 'string' }, description: 'Array of context sections to preserve (optional).' },
      },
      required: ['reason'],
    },
  },
];
