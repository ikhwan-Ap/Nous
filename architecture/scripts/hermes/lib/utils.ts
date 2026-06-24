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

export function safeCell(value: string): string {
  return value.replace(/\|/g, '/').replace(/\r?\n/g, ' ').slice(0, 240);
}

export function nowId(prefix: string): string {
  return `${prefix}-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}`;
}

export function firstCodeBlock(markdown: string): string {
  const match = markdown.match(/```txt\s*([\s\S]*?)```/);
  return match?.[1]?.trim() || 'unknown';
}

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
