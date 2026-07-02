import { readFileSync, existsSync, statSync } from 'fs';
import { join } from 'path';

export type PmDecision = {
  id: string;
  date?: string;
  status?: string;
  scope?: string;
  decision?: string;
  reason?: string;
  source: string;
};

export type PmQueueEntry = {
  id: string;
  source: string;
  risk?: string;
  topic?: string;
  reviewStatus?: string;
};

export type PmTask = {
  id: string;
  title: string;
  status?: string;
  risk?: string;
};

export type PmPattern = { pattern: string; evidence: string };

export type PmPersona = {
  generatedAt: string;
  decisions: PmDecision[];
  queue: PmQueueEntry[];
  tasks: PmTask[];
  patterns: PmPattern[];
};

function parseFinalDecisions(root: string): PmDecision[] {
  const path = join(root, 'FINAL_DECISIONS.md');
  if (!existsSync(path)) return [];
  const text = readFileSync(path, 'utf8');
  const out: PmDecision[] = [];
  const re = /###\s+(DEC-\d+)\s+—\s+([^\n]+)\n+```txt\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const id = m[1];
    const body = m[3];
    const field = (name: string): string | undefined => {
      const fm = body.match(new RegExp(name + ':\\s*([^\\n]+)'));
      return fm ? fm[1].trim() : undefined;
    };
    out.push({
      id,
      date: field('Date'),
      status: field('Status'),
      scope: field('Scope'),
      decision: field('Decision') || m[2].trim(),
      reason: field('Reason'),
      source: 'FINAL_DECISIONS.md',
    });
  }
  return out;
}

function parsePmDecisionQueue(root: string): PmQueueEntry[] {
  const path = join(root, 'PM_DECISION_QUEUE.md');
  if (!existsSync(path)) return [];
  const text = readFileSync(path, 'utf8');
  const out: PmQueueEntry[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').map((c) => c.trim()).filter((_, i) => i > 0);
    // columns: Time | Source | Decision ID | Risk | Topic | Review Status
    if (cells.length < 6) continue;
    const id = cells[2];
    if (!id || /decision id/i.test(id) || /^-+$/.test(id)) continue;
    out.push({ id, source: cells[1], risk: cells[3], topic: cells[4], reviewStatus: cells[5] });
  }
  return out;
}

function parseTaskLedger(root: string): PmTask[] {
  const path = join(root, 'TASK_LEDGER.md');
  if (!existsSync(path)) return [];
  const text = readFileSync(path, 'utf8');
  const out: PmTask[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').map((c) => c.trim()).filter((_, i) => i > 0);
    if (cells.length < 2) continue;
    const id = cells[0];
    if (!id || /^-+$/.test(id) || /\btask\b/i.test(id) && cells.length < 3) continue;
    if (!/^(T-|TG-|TASK)/i.test(id)) continue;
    out.push({ id, title: cells[1] || '', status: cells[2], risk: cells[3] });
  }
  return out;
}

function derivePatterns(decisions: PmDecision[], extraText: string): PmPattern[] {
  const patterns: PmPattern[] = [];
  const corpus = (decisions.map((d) => `${d.decision} ${d.reason}`).join(' ') + ' ' + extraText).toLowerCase();
  const rules: Array<{ re: RegExp; pattern: string; evidence: string }> = [
    { re: /backward|default off|preserve|kompat/, pattern: 'Backward-compatible default (perubahan tidak boleh memecah perilaku lama).', evidence: 'FINAL_DECISIONS/resume_pm' },
    { re: /bertahap|phase|gate|berurutan/, pattern: 'Analysis-first dan bertahap per phase/gate, bukan loncat eksekusi.', evidence: 'DEC-001 phase flow' },
    { re: /pm|keputusan|approval|gate/, pattern: 'PM adalah gate akhir; agent menyajikan opsi + bukti, bukan memutuskan.', evidence: 'FINAL_DECISIONS authority' },
    { re: /defer|deferred|backlog|tidak.*sekarang/, pattern: 'Defer dengan alasan + trigger jelas, bukan asal tunda.', evidence: 'C-016 deferred' },
    { re: /drift|boundary|jangan.*mulai|tanpa.*aktivasi/, pattern: 'Anti-drift: jangan mulai eksekusi dari label backlog tanpa aktivasi PM.', evidence: 'HERMES_MISSION_BOUNDARY' },
    { re: /maker|checker|post.*update|irreversible/, pattern: 'Maker-checker untuk aksi berdampak finansial/irreversible.', evidence: 'stockOpname .post terpisah' },
    { re: /bukti|evidence|verifikasi|file:line/, pattern: 'Bukti sebelum klaim; pisahkan verified vs not-verified.', evidence: 'resume_pm verification style' },
  ];
  for (const rule of rules) if (rule.re.test(corpus)) patterns.push({ pattern: rule.pattern, evidence: rule.evidence });
  return patterns;
}

type PersonaCacheEntry = { persona: PmPersona; signature: string };
const personaCache = new Map<string, PersonaCacheEntry>();
const PERSONA_CACHE_MAX = 20;

const PERSONA_SOURCES = [
  'FINAL_DECISIONS.md',
  'PM_DECISION_QUEUE.md',
  'TASK_LEDGER.md',
  'HERMES_MISSION_BOUNDARY.md',
  'docs/governance/HERMES_MISSION_BOUNDARY.md',
  'drafts/C-016-handoff.md',
  'drafts/C-015-rbac-redesign.md',
  'drafts/C-014-PM-DECISION.md',
];

function sourceSignature(root: string): string {
  const parts: string[] = [];
  for (const rel of PERSONA_SOURCES) {
    const p = join(root, rel);
    try {
      const st = statSync(p);
      parts.push(`${rel}:${st.size}:${Math.round(st.mtimeMs)}`);
    } catch { parts.push(`${rel}:absent`); }
  }
  return parts.join('|');
}

export function buildPmPersona(root: string, options: { noCache?: boolean } = {}): PmPersona {
  const signature = sourceSignature(root);
  if (!options.noCache) {
    const cached = personaCache.get(root);
    if (cached && cached.signature === signature) return cached.persona;
  }
  const decisions = parseFinalDecisions(root);
  const queue = parsePmDecisionQueue(root);
  const tasks = parseTaskLedger(root);
  const extras: string[] = [];
  for (const rel of ['HERMES_MISSION_BOUNDARY.md', 'docs/governance/HERMES_MISSION_BOUNDARY.md', 'drafts/C-016-handoff.md', 'drafts/C-015-rbac-redesign.md', 'drafts/C-014-PM-DECISION.md']) {
    const p = join(root, rel);
    if (existsSync(p)) extras.push(readFileSync(p, 'utf8'));
  }
  const extraCorpus = [extras.join('\n'), queue.map((q) => `${q.topic} ${q.reviewStatus}`).join(' ')].join('\n');
  const patterns = derivePatterns(decisions, extraCorpus);
  const persona: PmPersona = { generatedAt: new Date().toISOString(), decisions, queue, tasks, patterns };
  if (personaCache.size >= PERSONA_CACHE_MAX) {
    const firstKey = personaCache.keys().next().value;
    if (firstKey) personaCache.delete(firstKey);
  }
  personaCache.set(root, { persona, signature });
  return persona;
}

export function pmPersonaContextBlock(persona: PmPersona, maxPatterns = 5): string {
  if (!persona.patterns.length) return '';
  const lines = ['Pola keputusan PM (gunakan sebagai panduan posture, jangan diabaikan):'];
  for (const p of persona.patterns.slice(0, maxPatterns)) lines.push(`- ${p.pattern}`);
  return lines.join('\n');
}
