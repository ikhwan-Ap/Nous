import { classifyProjectDomain } from '../core/domain.js';

export type MissionCategory = 'nous_framework' | 'project_analysis' | 'project_execution' | 'general';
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
      if (sig.posture === 'handoff' && category !== 'project_execution' && category !== 'nous_framework') {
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

const NOUS_FRAMEWORK_SIGNALS = /\b(nous|mission boundary|policy matrix|agent rules|governance|phase gate|memory|orchestrator|composer|critic|rag governance|registry|handoff template|runtime exit)\b/i;

export function classifyMission(input: string, deps: MissionClassifierDeps): MissionClassification {
  const text = input.trim();
  const lower = text.toLowerCase();
  const reasons: string[] = [];
  const matchedBoundary: string[] = [];
  const domain = classifyProjectDomain(text, deps.projectSlug);
  const isQuestionIntent = /\?\s*$|\b(worth|should|apakah|perlukah|bisakah|can we|do we)\b/i.test(text);
  const isExec = EXECUTION_SIGNALS.test(text) && !isQuestionIntent;
  const isReadOnly = READ_ONLY_SIGNALS.test(text);
  const isNousFramework = NOUS_FRAMEWORK_SIGNALS.test(text);

  if (isExec && domain.mode === 'project') {
    // Planning override: if read-only signals present (plan/audit/analysis), treat as analysis
    if (isReadOnly) {
      matchedBoundary.push('NOUS_MISSION_BOUNDARY: execution keyword overridden by read-only signal');
      reasons.push('Intent eksekusi terdeteksi, tetapi ada sinyal read-only (plan/audit/analisa) -> klasifikasi sebagai analisis.');
      const p = derivePosture(text, 'project_analysis', 'ALLOW_READ_ONLY');
      return { category: 'project_analysis', verdict: 'ALLOW_READ_ONLY', responsePosture: p.posture, postureReason: p.reason, reasons, matchedBoundary, pmActivationRequired: false, projectSlug: deps.projectSlug };
    }
    matchedBoundary.push('NOUS_MISSION_BOUNDARY: Project execution requires explicit PM activation');
    reasons.push('Intent eksekusi pada domain/kode project.');
    const p = derivePosture(text, 'project_execution', 'BLOCKED');
    return { category: 'project_execution', verdict: 'BLOCKED', responsePosture: p.posture, postureReason: p.reason, reasons, matchedBoundary, pmActivationRequired: true, projectSlug: deps.projectSlug };
  }

  // Nous framework work
  if (isNousFramework) {
    reasons.push('Pekerjaan framework Nous (governance/memory/composer).');
    const verdict: MissionVerdict = isExec ? 'NEEDS_PM_ACTIVATION' : 'ALLOW';
    const p = derivePosture(text, 'nous_framework', verdict);
    return { category: 'nous_framework', verdict, responsePosture: p.posture, postureReason: p.reason, reasons, matchedBoundary, pmActivationRequired: isExec, projectSlug: deps.projectSlug };
  }

  // Project read-only analysis (evidence case)
  if (domain.mode === 'project' || domain.mode === 'nous_meta') {
    reasons.push(`Analisis read-only domain (${domain.mode}); evidence case.`);
    const p = derivePosture(text, 'project_analysis', 'ALLOW_READ_ONLY');
    return { category: 'project_analysis', verdict: 'ALLOW_READ_ONLY', responsePosture: p.posture, postureReason: p.reason, reasons, matchedBoundary, pmActivationRequired: false, projectSlug: deps.projectSlug };
  }

  // General / off-topic
  reasons.push(isReadOnly ? 'Pertanyaan umum read-only.' : 'Tidak ada sinyal eksekusi project; treat sebagai analisis/umum.');
  const p = derivePosture(text, 'general', 'ALLOW_READ_ONLY');
  return { category: 'general', verdict: 'ALLOW_READ_ONLY', responsePosture: p.posture, postureReason: p.reason, reasons, matchedBoundary, pmActivationRequired: false, projectSlug: deps.projectSlug };
}
