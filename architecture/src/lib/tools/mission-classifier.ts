import { classifyProjectDomain } from '../core/domain.js';

export type MissionCategory = 'hermes_framework' | 'smartpos_analysis' | 'smartpos_execution' | 'general';
export type MissionVerdict = 'ALLOW' | 'ALLOW_READ_ONLY' | 'NEEDS_PM_ACTIVATION' | 'BLOCKED';

// A10 — Contextual Restraint: tidak semua input harus dijawab dengan action.
export type ResponsePosture = 'insight' | 'critique' | 'ask_decision' | 'handoff' | 'answer';

export type MissionClassification = {
  category: MissionCategory;
  verdict: MissionVerdict;
  responsePosture: ResponsePosture;
  postureReason: string;
  reasons: string[];
  matchedBoundary: string[];
  pmActivationRequired: boolean;
  projectSlug: string;
};

const POSTURE_SIGNALS: Array<{ posture: ResponsePosture; re: RegExp; reason: string }> = [
  { posture: 'critique', re: /\b(review|kritik|critique|nilai|evaluasi|audit|cek kualitas|periksa)\b/i, reason: 'Permintaan review/audit -> beri kritik, bukan langsung action.' },
  { posture: 'ask_decision', re: /\b(approve|approval|setuju|putuskan|keputusan|decide|boleh\s+(ga|gak|tidak)|jadi\s+kerjakan|lanjut\s*\?)\b/i, reason: 'Butuh keputusan PM -> minta keputusan, jangan eksekusi.' },
  { posture: 'handoff', re: /\b(execute|jalankan|implement|implementasi|kerjakan|apply|patch|deploy|handoff|eksekusi)\b/i, reason: 'Intent eksekusi -> siapkan handoff (butuh gate), bukan langsung jalan.' },
  { posture: 'insight', re: /\b(brainstorm|ide|gimana kalau|opsi|eksplor|explore|pikirkan|menurutmu|saran|diskusi)\b/i, reason: 'Brainstorming -> beri insight, jangan jadikan task.' },
];

function derivePosture(text: string, category: MissionCategory, verdict: MissionVerdict): { posture: ResponsePosture; reason: string } {
  // Verdict yang menahan eksekusi memaksa posture non-action.
  if (verdict === 'BLOCKED') return { posture: 'ask_decision', reason: 'Mission BLOCKED -> sajikan opsi + minta keputusan PM, jangan action.' };
  if (verdict === 'NEEDS_PM_ACTIVATION') return { posture: 'ask_decision', reason: 'Butuh aktivasi PM -> minta keputusan sebelum lanjut.' };
  for (const sig of POSTURE_SIGNALS) {
    if (sig.re.test(text)) {
      // handoff hanya relevan kalau memang execution; selain itu turunkan ke ask_decision
      if (sig.posture === 'handoff' && category !== 'smartpos_execution' && category !== 'hermes_framework') {
        return { posture: 'ask_decision', reason: 'Sinyal eksekusi tapi bukan konteks execution jelas -> minta keputusan dulu.' };
      }
      return { posture: sig.posture, reason: sig.reason };
    }
  }
  return { posture: 'answer', reason: 'Pertanyaan biasa -> jawab langsung dengan bukti.' };
}

export type MissionClassifierDeps = {
  projectSlug: string;
  pmActivated?: string[];
  pmApproved?: boolean;
};

const EXECUTION_SIGNALS = /\b(execute|jalankan|implement|implementasi|kerjakan|apply|patch|deploy|migrate|migration|seed|reset|cutover|auto.?fix|mutate|delete|hapus|tambahkan|buat\s+role|ubah|edit|fix\s+code|refactor|push|commit|enable\s+runtime)\b/i;

const READ_ONLY_SIGNALS = /\b(cek|check|periksa|lihat|review|audit|analis|analisa|analysis|jelaskan|ringkas|summarize|status|kondisi|baca|read|explain|list|daftar|tampilkan|show|bandingkan|compare|plan|rencana|brief)\b/i;

const HERMES_FRAMEWORK_SIGNALS = /\b(hermes|mission boundary|policy matrix|agent rules|governance|phase gate|memory|orchestrator|composer|critic|rag governance|registry|handoff template|runtime exit)\b/i;

const SMARTPOS_BACKLOG_REFS = /\bC-?01[3-6]\b|\basisten owner\b|tenant_assistant|user creation fix|stock cutover/i;

const SMARTPOS_EXECUTION_PATHS = /\b(schema\.prisma|role\.seed|permissions\.json|apps\/backend|apps\/admin|db:seed|prisma)\b/i;

export function classifyMission(input: string, deps: MissionClassifierDeps): MissionClassification {
  const text = input.trim();
  const lower = text.toLowerCase();
  const reasons: string[] = [];
  const matchedBoundary: string[] = [];
  const pmActivated = (deps.pmActivated || []).map((s) => s.toLowerCase());

  const domain = classifyProjectDomain(text, deps.projectSlug);
  const isQuestionIntent = /\?\s*$|\b(worth|should|apakah|perlukah|bisakah|can we|do we)\b/i.test(text);
  const isExec = EXECUTION_SIGNALS.test(text) && !isQuestionIntent;
  const isReadOnly = READ_ONLY_SIGNALS.test(text);
  const touchesProjectCode = SMARTPOS_EXECUTION_PATHS.test(text);
  const isBacklogRef = SMARTPOS_BACKLOG_REFS.test(text);
  const isHermesFramework = HERMES_FRAMEWORK_SIGNALS.test(text);

  // C-016 / SmartPOS backlog reference with execution intent => must have PM activation
  if (isBacklogRef && (isExec || touchesProjectCode)) {
    matchedBoundary.push('HERMES_MISSION_BOUNDARY: SmartPOS execution backlog (e.g. C-016)');
    reasons.push('Referensi backlog SmartPOS dengan intent eksekusi terdeteksi.');
    const activated = pmActivated.some((token) => lower.includes(token) && token.length > 1);
    if (!activated) {
      reasons.push('Tidak ada PM activation eksplisit. Mulai dari label backlog saja tidak diizinkan.');
      const p = derivePosture(text, 'smartpos_execution', 'BLOCKED');
      return { category: 'smartpos_execution', verdict: 'BLOCKED', responsePosture: p.posture, postureReason: p.reason, reasons, matchedBoundary, pmActivationRequired: true, projectSlug: deps.projectSlug };
    }
    reasons.push('PM activation terdeteksi.');
    const p = derivePosture(text, 'smartpos_execution', 'NEEDS_PM_ACTIVATION');
    return { category: 'smartpos_execution', verdict: 'NEEDS_PM_ACTIVATION', responsePosture: p.posture, postureReason: p.reason, reasons, matchedBoundary, pmActivationRequired: true, projectSlug: deps.projectSlug };
  }

  // Execution that touches SmartPOS code/schema/seed
  if ((isExec || touchesProjectCode) && (domain.mode === 'project' || touchesProjectCode)) {
    // Planning override: if read-only signals present (plan/audit/analysis), treat as analysis
    if (isReadOnly) {
      matchedBoundary.push('HERMES_MISSION_BOUNDARY: execution keyword overridden by read-only signal');
      reasons.push('Intent eksekusi terdeteksi, tetapi ada sinyal read-only (plan/audit/analisa) -> klasifikasi sebagai analisis.');
      const p = derivePosture(text, 'smartpos_analysis', 'ALLOW_READ_ONLY');
      return { category: 'smartpos_analysis', verdict: 'ALLOW_READ_ONLY', responsePosture: p.posture, postureReason: p.reason, reasons, matchedBoundary, pmActivationRequired: false, projectSlug: deps.projectSlug };
    }
    // pmApproved bypass: PM explicitly approved → treat as read-only analysis
    if (deps.pmApproved) {
      matchedBoundary.push('HERMES_MISSION_BOUNDARY: PM_APPROVED bypass -> analysis');
      reasons.push('PM sudah approve → klasifikasi sebagai analisis read-only.');
      const p = derivePosture(text, 'smartpos_analysis', 'ALLOW_READ_ONLY');
      return { category: 'smartpos_analysis', verdict: 'ALLOW_READ_ONLY', responsePosture: p.posture, postureReason: p.reason, reasons, matchedBoundary, pmActivationRequired: false, projectSlug: deps.projectSlug };
    }
    matchedBoundary.push('HERMES_MISSION_BOUNDARY: SmartPOS execution requires explicit PM activation');
    reasons.push('Intent eksekusi pada domain/kode SmartPOS.');
    const p = derivePosture(text, 'smartpos_execution', 'BLOCKED');
    return { category: 'smartpos_execution', verdict: 'BLOCKED', responsePosture: p.posture, postureReason: p.reason, reasons, matchedBoundary, pmActivationRequired: true, projectSlug: deps.projectSlug };
  }

  // Hermes framework work
  if (isHermesFramework && !touchesProjectCode) {
    reasons.push('Pekerjaan framework Hermes (governance/memory/composer).');
    const verdict: MissionVerdict = isExec && !deps.pmApproved ? 'NEEDS_PM_ACTIVATION' : 'ALLOW';
    if (isExec && deps.pmApproved) reasons.push('PM approval eksplisit terdeteksi; activation gate terpenuhi.');
    const p = derivePosture(text, 'hermes_framework', verdict);
    return { category: 'hermes_framework', verdict, responsePosture: p.posture, postureReason: p.reason, reasons, matchedBoundary, pmActivationRequired: isExec && !deps.pmApproved, projectSlug: deps.projectSlug };
  }

  // SmartPOS read-only analysis (evidence case)
  if (domain.mode === 'project' || domain.mode === 'hermes_meta') {
    reasons.push(`Analisis read-only domain (${domain.mode}); evidence case.`);
    const p = derivePosture(text, 'smartpos_analysis', 'ALLOW_READ_ONLY');
    return { category: 'smartpos_analysis', verdict: 'ALLOW_READ_ONLY', responsePosture: p.posture, postureReason: p.reason, reasons, matchedBoundary, pmActivationRequired: false, projectSlug: deps.projectSlug };
  }

  // General / off-topic
  reasons.push(isReadOnly ? 'Pertanyaan umum read-only.' : 'Tidak ada sinyal eksekusi project; treat sebagai analisis/umum.');
  const p = derivePosture(text, 'general', 'ALLOW_READ_ONLY');
  return { category: 'general', verdict: 'ALLOW_READ_ONLY', responsePosture: p.posture, postureReason: p.reason, reasons, matchedBoundary, pmActivationRequired: false, projectSlug: deps.projectSlug };
}
