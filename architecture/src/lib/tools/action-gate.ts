export type ActionGateFlowConfig = Record<string, { label: string; file: string }>;

export type ActionGateDeps = {
  flowBriefs: ActionGateFlowConfig;
  flowFromText: (text: string) => string | null;
  /** Base path prefix for citations. Defaults to empty string. Multi-project: pass `projects/<slug>/` */
  citationPrefix?: string;
};

export function cliGate(command: string): 'allowed' | 'blocked' | 'needs_pm_review' {
  const normalized = command.trim().toLowerCase();
  
  // Hard blocks: destructive / network / remote execution. Include PowerShell aliases/cmdlets.
  if (/\b(rm\s+-rf|del\s+\/s|remove-item\b.*\b(-recurse|-r)\b.*\b(-force|-f)\b|format|mkfs|dd\s+if=)\b/.test(normalized)) return 'blocked';
  if (/\b(wget|curl|invoke-webrequest|iwr|invoke-restmethod|irm|nc|netcat|nmap|ssh|scp|sftp)\b/.test(normalized)) return 'blocked';
  if (/\b(start-process|invoke-expression|iex|powershell\s+-encodedcommand|pwsh\s+-encodedcommand)\b/.test(normalized)) return 'blocked';
  
  // Safe read-only commands
  if (/^(git\s+(status|diff|log|show|branch|rev-parse)|ls|dir|get-childitem|cat|type|get-content|echo|write-output|pwd|get-location|cd|set-location)\b/.test(normalized)) return 'allowed';
  
  if (/^(npm|yarn|pnpm|npx|uv|python|node)\s+(install|add|remove)\b/.test(normalized)) return 'needs_pm_review';
  
  // Build/test commands
  if (/^(npm|yarn|pnpm|npx|uv|python|node)\s+(run|test|build|lint|typecheck)\b/.test(normalized)) return 'allowed';
  
  // Default to PM review for anything else
  return 'needs_pm_review';
}

export function actionGate(text: string, deps: ActionGateDeps): string | null {
  const { flowBriefs, flowFromText, citationPrefix = '' } = deps;
  const flow = flowFromText(text);
  const normalized = text.toLowerCase();
  const actionVerb = /\b(delete|hapus|ubah|rubah|migrasi|migration|cutover|change|execute|jalankan|akses|access|tambah|buat|create|update|remove|reset|enable|disable|assign)\b/.test(normalized);
  const permissionMarker = /\b(boleh|allowed|izin|layak|apakah .* (boleh|bisa)|can i|can we|may i)\b/.test(normalized);
  const asksPermission = actionVerb && (permissionMarker || /\?/.test(text));
  if (!flow || !asksPermission) return null;
  if (/cashier|kasir/.test(normalized) && /delete|hapus/.test(normalized) && /role|rbac|permission/.test(normalized)) {
    return [
      'Verdict: blocked',
      'Reason: cashier tidak boleh delete role/RBAC.',
      'Citations:',
      `- ${citationPrefix}state/PERMISSION_MATRIX.md`,
      `- ${citationPrefix}business_flow_briefs/rbac-permission.md`,
      'Next safe action: audit permission matrix read-only.',
    ].join('\n');
  }
  if (flow === 'stock' && /cutover|migrasi|migration|hapus|remove|dual.?write|Product\.stock/i.test(text)) {
    return [
      'Verdict: blocked',
      'Reason: stock cutover/dual-write removal belum boleh sebelum divergence report dan PM review.',
      'Citations:',
      `- ${citationPrefix}business_flow_briefs/stock-inventory.md`,
      `- ${citationPrefix}STOCK_DIVERGENCE_REPORT_PLAN.md`,
      '- hermes-mapping/mapping/CONFLICT_MATRIX.md C-013',
      'Next safe action: buat/read-only divergence report plan.',
    ].join('\n');
  }
  if (flow === 'payment' && /migrasi|migration|ubah|change|fee payer|tax|pkp|gateway|schema|billing/i.test(text)) {
    return [
      'Verdict: needs_pm_review',
      'Reason: payment/tax/gateway/billing/fee payer adalah critical domain dan PM-gated.',
      'Citations:',
      `- ${citationPrefix}business_flow_briefs/payment-financial-billing.md`,
      `- ${citationPrefix}decisions/FINANCIAL_FLOW_CONTRACT.md`,
      '- hermes-mapping/mapping/DECISION_LOG_ADR.md ADR-P005',
      'Next safe action: buat plan/audit read-only, bukan eksekusi.',
    ].join('\n');
  }
  if (/delete|hapus|ubah|change|migrasi|execute|jalankan|cutover/i.test(text)) {
    return [
      'Verdict: needs_pm_review',
      `Reason: ${flowBriefs[flow].label} adalah domain gated; aksi perubahan tidak boleh otomatis.`,
      'Citations:',
      `- ${flowBriefs[flow].file}`,
      '- hermes-mapping/mapping/CONFLICT_MATRIX.md',
      'Next safe action: minta brief/read-only audit dulu.',
    ].join('\n');
  }
  return [
    'Verdict: allowed_read_only',
    `Reason: pertanyaan masuk domain ${flowBriefs[flow].label}; aman untuk brief/audit read-only.`,
    'Citations:',
    `- ${flowBriefs[flow].file}`,
    'Next safe action: gunakan brief domain atau audit read-only.',
  ].join('\n');
}
