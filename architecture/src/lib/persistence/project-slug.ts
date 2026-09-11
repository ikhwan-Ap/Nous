/** Pure project-slug validation shared by bootstrap and bounded hook readers. */
const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;

export function normalizeProjectSlug(raw: unknown): string {
  const slug = typeof raw === 'string' ? raw.trim() : '';
  if (!slug) throw new Error('slug is required');
  if (!SLUG_RE.test(slug)) {
    throw new Error('invalid slug: use 1–80 chars [a-zA-Z0-9_-], starting with alphanumeric');
  }
  return slug;
}
