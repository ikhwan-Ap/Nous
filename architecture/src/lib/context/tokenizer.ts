export function countTokens(text: string): number {
  return Math.ceil(String(text || '').length / 4);
}

export function trimContextByTokens(text: string, maxTokens: number): string {
  const raw = String(text || '');
  const maxChars = Math.max(0, Math.floor(maxTokens * 4));
  if (!maxChars || raw.length <= maxChars) return raw;
  return raw.slice(0, maxChars) + '\n...[trimmed]';
}
