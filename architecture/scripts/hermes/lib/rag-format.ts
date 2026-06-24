function expandPolicyTerms(value: string): string {
  return value
    .replace(/\bP-009\b/g, 'P-009 (stock cutover/final switch)')
    .replace(/\bP-003\b/g, 'P-003 (autonomous execution)')
    .replace(/\bP-002\b/g, 'P-002 (raw RAG governance)')
    .replace(/\ballowed_read_only\b/g, 'read-only allowed')
    .replace(/\braw RAG unrestricted\b/gi, 'raw RAG unrestricted')
    .replace(/\braw RAG\b/gi, 'raw RAG');
}

export function buildPolicyGlossary(value: string): string {
  const items: string[] = [];
  if (value.includes('P-009')) items.push('- P-009 = gate untuk stock cutover/final switch');
  if (value.includes('P-003')) items.push('- P-003 = blokir autonomous execution / auto-fix');
  if (value.includes('P-002')) items.push('- P-002 = governance raw RAG / authority filter');
  if (items.length === 0) return '';
  return ['Kode policy:', ...items].join('\n');
}

export function formatShortRagAnswer(value: string, topic: string): string {
  const normalized = expandPolicyTerms(value)
    .replace(/^\[LLM:[^\n]+\]\s*/i, '')
    .replace(/\*\*/g, '')
    .replace(/\(P-009 \(stock cutover\/final switch\)\)/gi, 'P-009 (stock cutover/final switch)')
    .replace(/P-009 \(stock cutover\/final switch\)\s+(?:cutover stock|stock cutover)/gi, 'P-009 (stock cutover/final switch)')
    .replace(/P-002 \(raw RAG governance\)\s+raw RAG unrestricted/gi, 'P-002 (raw RAG governance)')
    .replace(/^[-•]\s*/gm, '- ')
    .replace(/\s+$/gm, '')
    .trim();
  const items = normalized
    .split('\n')
    .map((line) => line.trim().replace(/^-\s*/, ''))
    .filter(Boolean)
    .slice(0, 6);
  if (items.length === 0) return [`RINGKASAN ${topic.toUpperCase()}`, '', 'Tidak cukup informasi grounded di context.'].join('\n');

  const labelOrder = ['Kondisi', 'Bukti', 'Risiko', 'Blocker', 'Next'];
  const byLabel = new Map<string, string>();
  const extra: string[] = [];
  for (const item of items) {
    const match = item.match(/^(Kondisi|Bukti|Risiko|Blocker|Next)\s*:\s*(.+)$/i);
    if (match) byLabel.set(match[1][0].toUpperCase() + match[1].slice(1).toLowerCase(), match[2]);
    else extra.push(item);
  }

  const lines = [`RINGKASAN ${topic.toUpperCase()}`];
  let index = 1;
  for (const label of labelOrder) {
    const text = byLabel.get(label);
    if (!text) continue;
    lines.push('', `${index}. ${label}`, `   ${text}`);
    index += 1;
  }
  for (const text of extra) {
    lines.push('', `${index}. Catatan`, `   ${text}`);
    index += 1;
  }
  return lines.join('\n');
}
