export function countTokens(text: string): number {
  return Math.ceil(String(text || '').length / 4);
}

export function trimContextByTokens(text: string, maxTokens: number): string {
  const raw = String(text || '');
  const maxChars = Math.max(0, Math.floor(maxTokens * 4));
  if (!maxChars || raw.length <= maxChars) return raw;
  return raw.slice(0, maxChars) + '\n...[trimmed]';
}

export function prioritizedTrim(text: string, maxTokens: number, question?: string): string {
  const raw = String(text || '');
  const maxChars = Math.max(0, Math.floor(maxTokens * 4));
  if (!maxChars || raw.length <= maxChars) return raw;

  const q = String(question || '').trim();
  const sections = raw.split(/\n(?=##\s+)/g).filter((section) => section.trim());
  if (!sections.length) return trimContextByTokens(raw, maxTokens);

  const score = (section: string): number => {
    const lower = section.toLowerCase();
    if (q && lower.includes(q.toLowerCase().slice(0, 120))) return 0;
    if (/^##\s*(case packet|task|question|pertanyaan|original task)/i.test(section)) return 1;
    if (/^##\s*(scanned files evidence|evidence|target|file|files)/i.test(section)) return 2;
    if (/^##\s*(memory recall|role outputs|worker role outputs|read-only worker evidence)/i.test(section)) return 3;
    return 4;
  };

  const ordered = sections
    .map((section, index) => ({ section, index, score: score(section) }))
    .sort((a, b) => a.score - b.score || a.index - b.index);

  const kept: Array<{ section: string; index: number }> = [];
  let used = 0;
  for (const item of ordered) {
    const chunk = item.section.trim();
    if (!chunk) continue;
    const add = chunk.length + 2;
    if (used + add > maxChars) {
      const remaining = maxChars - used - 20;
      if (remaining > 500) kept.push({ section: chunk.slice(0, remaining) + '\n...[trimmed]', index: item.index });
      break;
    }
    kept.push({ section: chunk, index: item.index });
    used += add;
  }

  return kept.sort((a, b) => a.index - b.index).map((item) => item.section).join('\n\n');
}
