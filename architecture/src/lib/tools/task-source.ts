import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

/**
 * Stage B/C — Task source resolver + ownership/validity judge.
 *
 * Reads layers and produces a single normalized task list:
 *   1. Hermes-meta : TASK_LEDGER.md (built into Hermes repo).
 *   2. Project     : task dirs from profile.json taskSources config.
 *
 * Read-only. No source mutation. Recommends, never executes.
 */

export type TaskOwner = 'hermes_meta' | 'project' | 'pm_decision';
export type TaskStatus = 'completed' | 'in_progress' | 'planned' | 'cancelled' | 'unknown';
export type TaskValidity = 'real' | 'dangling' | 'duplicate' | 'unknown';
export type RecommendedAction = 'analyze_only' | 'verify_with_code' | 'wait_pm' | 'update_status' | 'archive_superseded';

export type TaskRecord = {
  id: string;
  title: string;
  rawStatus: string;
  status: TaskStatus;
  owner: TaskOwner;
  source: string;
  layer: 'hermes' | 'project';
  validity: TaskValidity;
  willHermesDoIt: boolean;
  recommended: RecommendedAction;
  reasons: string[];
};

export type TaskIndex = {
  hermes: TaskRecord[];
  project: TaskRecord[];
  duplicates: Array<{ id: string; layers: string[] }>;
  loadedFrom: { hermesRoot: string | null; projectTaskSources: string[] };
};

const EMPTY_INDEX: TaskIndex = { hermes: [], project: [], duplicates: [], loadedFrom: { hermesRoot: null, projectTaskSources: [] } };

function normalizeStatus(raw: string): TaskStatus {
  const t = (raw || '').trim().toUpperCase();
  if (!t) return 'unknown';
  if (/^DONE\b|^VERIFIED\b|^CONTROL-DONE\b/.test(t)) return 'completed';
  if (/^PARTIAL\b|^REVIEW\b|^READY[-_ ]FOR[-_ ]QA\b|^SPLIT-?READY\b|^REVIEW_FIX_APPLIED\b/.test(t)) return 'in_progress';
  if (/^BACKLOG\b|^PLANNED\b|^TODO\b/.test(t)) return 'planned';
  if (/^SUPERSEDED\b|^CANCELLED\b/.test(t)) return 'cancelled';
  return 'unknown';
}

function parseHermesTaskLedger(hermesRoot: string): TaskRecord[] {
  const file = join(hermesRoot, 'TASK_LEDGER.md');
  if (!existsSync(file)) return [];
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  const out: TaskRecord[] = [];
  // Match table rows like: | T-001 | Aktifkan ... | verified | medium | opencode | ...
  const rowRe = /^\|\s*(T-?\d{3,}|MY-T-\d+|TG-A-\d+|C-?\d{3}|MVP[-_]?\d+)\s*\|\s*([^|]+)\|\s*([^|]+)\|/gim;
  let m: RegExpExecArray | null;
  while ((m = rowRe.exec(text))) {
    const id = m[1].toUpperCase().replace(/^T(\d)/, 'T-$1');
    const title = m[2].trim();
    const raw = m[3].trim();
    out.push({
      id,
      title,
      rawStatus: raw,
      status: normalizeStatus(raw.toUpperCase().split(/\s+/)[0] || raw),
      owner: 'hermes_meta',
      source: 'TASK_LEDGER.md',
      layer: 'hermes',
      validity: 'real',
      willHermesDoIt: false, // default — Hermes is asisten, eksekusi butuh PM
      recommended: 'analyze_only',
      reasons: ['Hermes framework task; Hermes may analyze or update via PM-approved actions only.'],
    });
  }
  return out;
}

function readFirstLine(file: string): string {
  try {
    const text = readFileSync(file, 'utf8');
    return text.split(/\r?\n/)[0] ?? '';
  } catch { return ''; }
}

function listTaskDirs(root: string): string[] {
  if (!existsSync(root)) return [];
  let entries: string[] = [];
  try { entries = readdirSync(root); } catch { return []; }
  return entries
    .map((name) => join(root, name))
    .filter((p) => {
      try { return statSync(p).isDirectory(); } catch { return false; }
    });
}

function parseProjectTaskDir(dir: string, source: string): TaskRecord {
  const id = dir.split(/[\\/]/).pop() ?? 'unknown';
  const statusFile = join(dir, 'status.txt');
  let raw = '';
  let validity: TaskValidity = 'real';
  if (existsSync(statusFile)) {
    raw = readFirstLine(statusFile);
  } else {
    raw = '';
    validity = 'dangling';
  }
  const hasSpec = existsSync(join(dir, 'spec.md')) || existsSync(join(dir, 'impl.md')) || existsSync(join(dir, 'qa.md'));
  if (validity === 'real' && !hasSpec && !raw) validity = 'dangling';
  let title = id.replace(/-/g, ' ');
  for (const f of ['spec.md', 'impl.md', 'qa.md', 'CONTEXT.md']) {
    const p = join(dir, f);
    if (existsSync(p)) {
      const first = readFirstLine(p).replace(/^#+\s*/, '').trim();
      if (first) { title = first.slice(0, 200); break; }
    }
  }
  const status = normalizeStatus(raw);
  const willHermesDoIt = false;
  let recommended: RecommendedAction = 'analyze_only';
  if (status === 'in_progress') recommended = 'verify_with_code';
  else if (status === 'planned') recommended = 'wait_pm';
  else if (status === 'cancelled') recommended = 'archive_superseded';
  else if (status === 'unknown' && validity === 'dangling') recommended = 'update_status';
  return {
    id,
    title,
    rawStatus: raw,
    status,
    owner: 'project',
    source,
    layer: 'project',
    validity,
    willHermesDoIt,
    recommended,
    reasons: [validity === 'dangling' ? 'No status.txt or spec/impl/qa found.' : `Status from ${source}/status.txt.`],
  };
}

function detectDuplicates(records: TaskRecord[]): Array<{ id: string; layers: string[] }> {
  const map = new Map<string, Set<string>>();
  for (const r of records) {
    const baseId = r.id.toUpperCase().replace(/-/g, '');
    if (!map.has(baseId)) map.set(baseId, new Set());
    map.get(baseId)!.add(`${r.layer}:${r.source}`);
  }
  const out: Array<{ id: string; layers: string[] }> = [];
  for (const [id, layers] of map) if (layers.size > 1) out.push({ id, layers: [...layers] });
  return out;
}

export type TaskIndexOptions = {
  hermesRoot: string;
  monorepoRoot: string;
};

type TaskSourceConfig = { type: string; path: string };

function loadTaskSources(hermesRoot: string, projectSlug: string): TaskSourceConfig[] {
  const profilePath = join(hermesRoot, 'projects', projectSlug, 'runtime', 'profile.json');
  if (!existsSync(profilePath)) return [];
  try {
    const profile = JSON.parse(readFileSync(profilePath, 'utf8'));
    if (Array.isArray(profile.taskSources)) return profile.taskSources;
  } catch { /* ignore */ }
  return [];
}

let cached: { key: string; index: TaskIndex; ts: number } | null = null;

export function getTaskIndex(opts: TaskIndexOptions): TaskIndex {
  const key = `${opts.hermesRoot}|${opts.monorepoRoot}`;
  const now = Date.now();
  if (cached && cached.key === key && now - cached.ts < 30_000) return cached.index;
  const hermes = parseHermesTaskLedger(opts.hermesRoot);
  const projectTasks: TaskRecord[] = [];
  const loadedSources: string[] = [];

  const projectsDir = join(opts.hermesRoot, 'projects');
  if (existsSync(projectsDir)) {
    for (const entry of readdirSync(projectsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'hermes') continue;
      const profilePath = join(projectsDir, entry.name, 'runtime', 'profile.json');
      if (!existsSync(profilePath)) continue;
      let profile: { root?: string; taskSources?: TaskSourceConfig[] };
      try { profile = JSON.parse(readFileSync(profilePath, 'utf8')); } catch { continue; }
      const root = profile.root || opts.monorepoRoot;
      for (const src of (profile.taskSources || [])) {
        if (src.type === 'dir') {
          const taskDir = join(root, src.path);
          if (!existsSync(taskDir)) continue;
          loadedSources.push(taskDir);
          for (const dir of listTaskDirs(taskDir)) {
            const rel = `${src.path}/${dir.split(/[\\/]/).pop()}`;
            projectTasks.push(parseProjectTaskDir(dir, rel));
          }
        } else if (src.type === 'ledger') {
          const ledgerFile = join(root, src.path);
          if (!existsSync(ledgerFile)) continue;
          loadedSources.push(ledgerFile);
        }
      }
    }
  }

  if (!projectTasks.length) {
    const fallbackDirs = [join(opts.monorepoRoot, 'final_agent', 'tasks'), join(opts.monorepoRoot, 'tasks')];
    for (const taskDir of fallbackDirs) {
      if (!existsSync(taskDir)) continue;
      loadedSources.push(taskDir);
      for (const dir of listTaskDirs(taskDir)) {
        const rel = `${taskDir.split(/[\\/]/).pop()}/${dir.split(/[\\/]/).pop()}`;
        projectTasks.push(parseProjectTaskDir(dir, rel));
      }
    }
  }

  const duplicates = detectDuplicates([...hermes, ...projectTasks]);
  for (const r of [...hermes, ...projectTasks]) {
    const baseId = r.id.toUpperCase().replace(/-/g, '');
    if (duplicates.find((d) => d.id === baseId)) {
      r.validity = r.validity === 'real' ? 'duplicate' : r.validity;
      r.reasons.push('ID collides across hermes/project layers — disambiguate before action.');
    }
  }
  const index: TaskIndex = {
    hermes,
    project: projectTasks,
    duplicates,
    loadedFrom: {
      hermesRoot: existsSync(join(opts.hermesRoot, 'TASK_LEDGER.md')) ? opts.hermesRoot : null,
      projectTaskSources: loadedSources,
    },
  };
  cached = { key, index, ts: now };
  return index;
}

export function summarizeTaskIndex(index: TaskIndex): {
  hermes: Record<TaskStatus, number>;
  project: Record<TaskStatus, number>;
  projectActive: TaskRecord[];
  projectDangling: TaskRecord[];
} {
  const empty: Record<TaskStatus, number> = { completed: 0, in_progress: 0, planned: 0, cancelled: 0, unknown: 0 };
  const hermes = { ...empty };
  const project = { ...empty };
  for (const r of index.hermes) hermes[r.status] += 1;
  for (const r of index.project) project[r.status] += 1;
  const projectActive = index.project.filter((r) => r.status === 'in_progress' || r.status === 'planned');
  const projectDangling = index.project.filter((r) => r.validity === 'dangling');
  return { hermes, project, projectActive, projectDangling };
}

export function isTaskQuery(text: string): boolean {
  return /\b(task|tasks|tugas|kerjaan|pekerjaan|backlog|sprint|mission|misi|progress|aktif|active|in[- ]progress|todo|to[- ]do|prioritas|priority|done|verified|planned|approval queue)\b|final[_\-/\\ ]agent[\-/\\ ]tasks?|\btasks?[\-/\\]|\b(daftar|list|isi|mapping|ringkasan|summary)\s+(?:task|tasks|tugas|backlog)\b/i.test(text);
}

export function formatTaskAnswer(input: { question: string; index: TaskIndex; compact?: boolean; limit?: number }): string {
  const { question, index, compact = true, limit = 8 } = input;
  const summary = summarizeTaskIndex(index);
  const lines: string[] = [];
  lines.push('Mapping task aktif (multi-layer):');
  lines.push('');
  lines.push('Hermes (membangun framework):');
  lines.push(`- completed=${summary.hermes.completed}, in_progress=${summary.hermes.in_progress}, planned=${summary.hermes.planned}, cancelled=${summary.hermes.cancelled}, unknown=${summary.hermes.unknown}`);
  const hermesActive = index.hermes.filter((r) => r.status === 'in_progress' || r.status === 'planned').slice(0, limit);
  if (hermesActive.length) {
    lines.push('Hermes active (top):');
    for (const r of hermesActive) lines.push(`- ${r.id} ${r.title} [${r.status}] (${r.source})`);
  }
  lines.push('');
  lines.push('Project:');
  lines.push(`- completed=${summary.project.completed}, in_progress=${summary.project.in_progress}, planned=${summary.project.planned}, cancelled=${summary.project.cancelled}, unknown=${summary.project.unknown}`);
  if (summary.projectActive.length) {
    lines.push('Project active (top):');
    for (const r of summary.projectActive.slice(0, limit)) {
      lines.push(`- ${r.id} [${r.status}] → recommend: ${r.recommended} (${r.source})`);
    }
  }
  if (summary.projectDangling.length) {
    lines.push('');
    lines.push(`Project dangling (no status.txt/spec): ${summary.projectDangling.length} task — perlu update_status.`);
  }
  if (index.duplicates.length) {
    lines.push('');
    lines.push(`ID collisions: ${index.duplicates.length} — perlu disambiguate sebelum aksi.`);
    for (const d of index.duplicates.slice(0, 5)) lines.push(`- ${d.id}: ${d.layers.join(' vs ')}`);
  }
  lines.push('');
  lines.push('Catatan posture: Hermes adalah asisten. Tidak ada eksekusi tanpa persetujuan PM.');
  if (!compact) {
    lines.push('');
    lines.push(`Sumber: TASK_LEDGER (${index.hermes.length} entri Hermes); project tasks (${index.project.length} dir).`);
  }
  return lines.join('\n');
}

// === PROJECT BRIEF — Pre-processed task summary (≤500 token) ===

export type ProjectBrief = {
  activeCount: number;
  waitingPmCount: number;
  actionableCount: number;
  blockedCount: number;
  uncategorizedCount: number;
  topTasks: Array<{ id: string; title: string; status: string; blocker: string; priority: 'high' | 'medium' | 'low' }>;
  summary: string;
};

export function buildProjectBrief(index: TaskIndex, limit = 5): ProjectBrief {
  const allActive = [...index.hermes, ...index.project].filter(
    (r) => r.status === 'in_progress' || r.status === 'planned'
  );
  
  const waitingPm = allActive.filter((r) => 
    /pm\s+(smoke|review|gate|acceptance|browser|action|decision|approval)/i.test(r.rawStatus) ||
    /bloker.*pm/i.test(r.rawStatus)
  );
  
  const blocked = allActive.filter((r) => 
    /blocked|bloker|sandbox|waha|bug|deferred/i.test(r.rawStatus) && 
    !waitingPm.includes(r)
  );
  
  const actionable = allActive.filter((r) => 
    !waitingPm.includes(r) && 
    !blocked.includes(r) && 
    r.validity === 'real' && 
    r.status === 'in_progress'
  );
  
  // Catch-all: task aktif yang belum masuk ke kategori manapun
  const uncategorized = allActive.filter((r) => 
    !waitingPm.includes(r) && 
    !blocked.includes(r) && 
    !actionable.includes(r)
  );

  // Priority: review > partial > planned
  const priorityOrder = (r: TaskRecord): number => {
    if (r.status === 'in_progress') return 1;
    if (r.status === 'planned') return 2;
    return 3;
  };

  const topTasks = allActive
    .sort((a, b) => priorityOrder(a) - priorityOrder(b))
    .slice(0, limit)
    .map((r) => {
      let priority: 'high' | 'medium' | 'low' = 'medium';
      if (r.status === 'in_progress') priority = 'high';
      else if (r.status === 'planned') priority = 'low';
      
      const blocker = r.rawStatus || 'unknown';
      return {
        id: r.id,
        title: r.title.slice(0, 60),
        status: r.status,
        blocker: blocker.slice(0, 80),
        priority,
      };
    });

  const summary = [
    `Task aktif (total): ${allActive.length}`,
    `- Menunggu PM: ${waitingPm.length}`,
    `- Bisa dikerjakan: ${actionable.length}`,
    `- Blocked: ${blocked.length}`,
    uncategorized.length ? `- Belum terkategori: ${uncategorized.length}` : '',
    topTasks.length ? `\nTop ${topTasks.length}:` : '',
    ...topTasks.map((t, i) => `${i + 1}. ${t.id} [${t.status}] — ${t.blocker}`),
  ].filter(Boolean).join('\n');

  return {
    activeCount: allActive.length,
    waitingPmCount: waitingPm.length,
    actionableCount: actionable.length,
    blockedCount: blocked.length,
    uncategorizedCount: uncategorized.length,
    topTasks,
    summary,
  };
}

export function formatProjectBrief(brief: ProjectBrief): string {
  const lines: string[] = [];
  lines.push(`Task Aktif (total): ${brief.activeCount}`);
  lines.push(`- Menunggu PM: ${brief.waitingPmCount}`);
  lines.push(`- Bisa dikerjakan: ${brief.actionableCount}`);
  lines.push(`- Blocked: ${brief.blockedCount}`);
  if (brief.uncategorizedCount > 0) {
    lines.push(`- Belum terkategori: ${brief.uncategorizedCount}`);
  }
  
  if (brief.topTasks.length) {
    lines.push('');
    lines.push(`Top ${brief.topTasks.length} task:`);
    for (const t of brief.topTasks) {
      lines.push(`${t.id} [${t.status}] — ${t.blocker}`);
    }
  }
  
  return lines.join('\n');
}
