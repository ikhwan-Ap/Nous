import Fuse from 'fuse.js';

export const SMALL_TALK_TERMS = [
  'halo', 'hallo', 'helo', 'hai', 'hello', 'hi', 'hey', 'hola',
  'pagi', 'siang', 'sore', 'malam',
  'test', 'tes', 'coba', 'ping',
  'ok', 'oke', 'sip', 'siap', 'yoi', 'yo', 'woi', 'bro', 'gan', 'p',
];

const smallTalkFuse = new Fuse(SMALL_TALK_TERMS, {
  includeScore: true,
  threshold: 0.35,
  ignoreLocation: true,
});

export function normalizeSmallTalk(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s]/gi, ' ')
    .replace(/([a-z])\1{2,}/gi, '$1$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isSmallTalk(text: string): boolean {
  const normalized = normalizeSmallTalk(text);
  if (!normalized) return false;
  if (normalized.length <= 2) return true;
  const words = normalized.split(' ').filter(Boolean);
  if (words.length === 0) return false;
  if (words.length > 3) return false;
  if (SMALL_TALK_TERMS.includes(normalized)) return true;
  if (words.every((word) => SMALL_TALK_TERMS.includes(word))) return true;
  if (words.length === 1) {
    const match = smallTalkFuse.search(words[0])[0];
    return !!match && (match.score ?? 1) <= 0.35;
  }
  const fuzzyHits = words.filter((word) => {
    const match = smallTalkFuse.search(word)[0];
    return !!match && (match.score ?? 1) <= 0.3;
  });
  return fuzzyHits.length === words.length;
}
