import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

export function readMemory(root: string, relativePath: string): string {
  const target = join(root, relativePath);
  if (existsSync(target)) return readFileSync(target, 'utf8');
  const workspaceTarget = join(root, '..', relativePath);
  if (existsSync(workspaceTarget)) return readFileSync(workspaceTarget, 'utf8');
  return `${relativePath} not found`;
}

export function writeMemory(root: string, relativePath: string, value: string): void {
  writeFileSync(join(root, relativePath), value, 'utf8');
}

export function appendMemory(root: string, relativePath: string, value: string): void {
  appendFileSync(join(root, relativePath), value, 'utf8');
}

/** Escape pipe chars and newlines for safe table cell rendering. */
export function safeCell(value: string): string {
  return value.replace(/\|/g, '/').replace(/\r?\n/g, ' ').slice(0, 240);
}

/** Generate a timestamped ID with given prefix. */
export function nowId(prefix: string): string {
  return `${prefix}-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}`;
}

/** Extract first txt code block content from markdown string. */
export function firstCodeBlock(markdown: string): string {
  const match = markdown.match(/```txt\s*([\s\S]*?)```/);
  return match?.[1]?.trim() || 'unknown';
}

/** Extract markdown section content by heading. */
export function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(heading);
  if (start < 0) return markdown;
  const rest = markdown.slice(start + heading.length);
  const next = rest.search(/\n##\s+/);
  return next < 0 ? rest : rest.slice(0, next);
}

export function tableRows(markdown: string): string[][] {
  return markdown
    .split('\n')
    .filter((line) => line.startsWith('|') && !line.includes('---'))
    .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()))
    .filter((cells) => cells.length > 1 && !['ID', 'Phase', 'Change', 'Risk', 'Time'].includes(cells[0]));
}

/**
 * Shared minimal YAML frontmatter parser (no external deps).
 * Supports: string values, inline arrays [a, b], multi-line arrays with `- item`.
 */
export function parseFrontmatter(raw: string): { frontmatter: Record<string, unknown>; body: string } | null {
  const match = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) return null;
  const fm: Record<string, unknown> = {};
  let lastKey: string | null = null;
  for (const line of match[1].split('\n')) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (kv) {
      const key = kv[1];
      const val = kv[2].trim();
      lastKey = key;
      if (val.startsWith('[') && val.endsWith(']')) {
        fm[key] = val.slice(1, -1).split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
      } else if (val === '' || val === '[]') {
        fm[key] = [];
      } else {
        fm[key] = val.replace(/^['"]|['"]$/g, '');
      }
    } else if (line.trim().startsWith('- ') && lastKey && Array.isArray(fm[lastKey])) {
      (fm[lastKey] as string[]).push(line.trim().slice(2).replace(/^['"]|['"]$/g, ''));
    }
  }
  return { frontmatter: fm, body: match[2].trim() };
}

/**
 * Clamp a value between min and max bounds.
 * @param n - Value to clamp (converted to number)
 * @param fallback - Default if n is not a finite number
 * @param min - Minimum bound
 * @param max - Maximum bound
 * @returns Clamped integer within [min, max]
 */
export function clamp(n: unknown, fallback: number, min: number, max: number): number {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(v)));
}
