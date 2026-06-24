export type ActionGateFlowConfig = Record<string, { label: string; file: string }>;

export type ActionGateDeps = {
  flowBriefs: ActionGateFlowConfig;
  flowFromText: (text: string) => string | null;
};

export function actionGate(text: string, deps: ActionGateDeps): string | null {
  const { flowBriefs, flowFromText } = deps;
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
      '- final_agent/project/state/PERMISSION_MATRIX.md',
      '- projects/my-monorepo/business_flow_briefs/rbac-permission.md',
      'Next safe action: audit permission matrix read-only.',
    ].join('\n');
  }
  if (flow === 'stock' && /cutover|migrasi|migration|hapus|remove|dual.?write|Product\.stock/i.test(text)) {
    return [
      'Verdict: blocked',
      'Reason: stock cutover/dual-write removal belum boleh sebelum divergence report dan PM review.',
      'Citations:',
      '- projects/my-monorepo/business_flow_briefs/stock-inventory.md',
      '- projects/my-monorepo/STOCK_DIVERGENCE_REPORT_PLAN.md',
      '- hermes-mapping/mapping/CONFLICT_MATRIX.md C-013',
      'Next safe action: buat/read-only divergence report plan.',
    ].join('\n');
  }
  if (flow === 'payment' && /migrasi|migration|ubah|change|fee payer|tax|pkp|gateway|schema|billing/i.test(text)) {
    return [
      'Verdict: needs_pm_review',
      'Reason: payment/tax/gateway/billing/fee payer adalah critical domain dan PM-gated.',
      'Citations:',
      '- projects/my-monorepo/business_flow_briefs/payment-financial-billing.md',
      '- final_decision/FINANCIAL_FLOW_CONTRACT.md',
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
