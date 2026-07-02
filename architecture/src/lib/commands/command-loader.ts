import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import type { AdvisorStageConfig, AdvisorStageRole } from '../persistence/advisor-loop.js';
import { parseFrontmatter } from '../core/utils.js';

export interface DeclarativeCommand {
  name: string;
  description: string;
  triggers: string[];
  risk: 'low' | 'medium' | 'high';
  pipeline?: AdvisorStageConfig[];
  body: string;
}

/** Parse a pipeline array from frontmatter value (string → array). */
function parsePipeline(raw: unknown): AdvisorStageConfig[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.map((s: any) => ({
    role: s.role as AdvisorStageRole,
    timeoutMs: s.timeoutMs as number,
    required: s.required as boolean,
    fallback: s.fallback as 'skip' | 'escalate',
  }));
}

/** Load all declarative commands from config/commands/ */
export function loadCommands(root: string): DeclarativeCommand[] {
  const dir = join(root, 'config', 'commands');
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'README.md');
  } catch {
    return [];
  }
  const commands: DeclarativeCommand[] = [];
  for (const file of files) {
    const raw = readFileSync(join(dir, file), 'utf-8');
    const parsed = parseFrontmatter(raw);
    if (!parsed) continue;
    const fm = parsed.frontmatter;
    commands.push({
      name: (fm.name as string) ?? file.replace('.md', ''),
      description: (fm.description as string) ?? '',
      triggers: (fm.triggers as string[]) ?? [],
      risk: (fm.risk as 'low' | 'medium' | 'high') ?? 'low',
      pipeline: parsePipeline(fm.pipeline),
      body: parsed.body,
    });
  }
  return commands;
}

/** Match user input against command triggers. Returns best match or null. */
export function matchCommand(input: string, commands: DeclarativeCommand[]): DeclarativeCommand | null {
  const tokens = input.toLowerCase().split(/\s+/);
  const matched: DeclarativeCommand[] = [];
  for (const cmd of commands) {
    if (cmd.triggers.some((t) => tokens.includes(t.toLowerCase()))) {
      matched.push(cmd);
    }
  }
  if (matched.length === 0) return null;
  // Highest risk wins; if tie, first match
  const riskOrder: Record<string, number> = { low: 0, medium: 1, high: 2 };
  matched.sort((a, b) => (riskOrder[b.risk] ?? 0) - (riskOrder[a.risk] ?? 0));
  return matched[0];
}
