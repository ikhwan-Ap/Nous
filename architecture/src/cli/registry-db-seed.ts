import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { createHash } from 'crypto';
import { DEFAULTS } from '../lib/core/runtime-config.js';

const HERMES_ROOT = process.env.HERMES_ROOT || process.cwd();
const PROJECT_SLUG = process.env.HERMES_PROJECT_SLUG || DEFAULTS.PROJECT_SLUG;
const REGISTRY_ROOT = join(HERMES_ROOT, 'projects', PROJECT_SLUG, 'registry_split');

function hashPath(path: string): string {
  return createHash('sha256').update(path).digest('hex');
}

function parseYamlEntries(text: string): Array<{
  path: string;
  lifecycle: string;
  authority_level: number;
  sensitivity: string;
  domains: string[];
}> {
  const entries: Array<any> = [];
  const lines = text.split(/\r?\n/);
  let current: any = null;
  let inEntries = false;

  for (const line of lines) {
    if (line.trim() === 'entries:') {
      inEntries = true;
      continue;
    }
    if (!inEntries) continue;
    
    const trimmed = line.trim();
    if (trimmed.startsWith('- path:')) {
      if (current) entries.push(current);
      current = { path: trimmed.split('path:')[1].trim().replace(/"/g, '') };
    } else if (current && trimmed.startsWith('lifecycle:')) {
      current.lifecycle = trimmed.split('lifecycle:')[1].trim();
    } else if (current && trimmed.startsWith('authority_level:')) {
      current.authority_level = parseInt(trimmed.split('authority_level:')[1].trim());
    } else if (current && trimmed.startsWith('sensitivity:')) {
      current.sensitivity = trimmed.split('sensitivity:')[1].trim();
    } else if (current && trimmed.startsWith('domains:')) {
      const domainsText = trimmed.split('domains:')[1].trim();
      current.domains = domainsText.replace(/\[/g, '').replace(/\]/g, '').split(',').map((d: string) => d.trim().replace(/"/g, '')).filter(Boolean);
    } else if (current && trimmed.startsWith('- ')) {
      // Array continuation for domains
      const domainVal = trimmed.replace(/^- /, '').trim().replace(/"/g, '');
      if (domainVal && !domainVal.includes(':')) {
        if (!current.domains) current.domains = [];
        current.domains.push(domainVal);
      }
    }
  }
  if (current) entries.push(current);
  return entries;
}

async function run() {
  const client = new Client({
    connectionString: process.env.HERMES_DATABASE_URL || 'postgresql://postgres:password@localhost:5432/hermes_dev'
  });

  try {
    await client.connect();
    console.log('Connected to PostgreSQL');

    const levels = ['allow-default', 'allow-task-specific', 'block-default', 'context-only'];

    let totalInserted = 0;

    await client.query('BEGIN');
    
    // First ensure project exists
    await client.query(`
      INSERT INTO projects (slug, name, type, lifecycle_stage) 
      VALUES ($1, $2, 'metadata_scaffold', 'development_trial') 
      ON CONFLICT (slug) DO UPDATE SET updated_at = now()
    `, [PROJECT_SLUG, PROJECT_SLUG]);

    // Process level entries
    for (const level of levels) {
      const filePath = join(REGISTRY_ROOT, 'levels', `${level}.entries.yaml`);
      if (!exists(filePath)) {
        console.log(`Skip: ${filePath} not found`);
        continue;
      }

      const text = readFileSync(filePath, 'utf8');
      const entries = parseYamlEntries(text);
      console.log(`Processing ${level}: ${entries.length} entries`);

      for (const entry of entries) {
        const contentHash = hashPath(entry.path);
        const retrievalPolicy = level.replace(/-/g, '_');

        await client.query(`
          INSERT INTO document_metadata (
            project_id, path, title, category, freshness, trust_level, 
            authority_tier, retrieval_policy, sensitivity, status, 
            source_layer, content_hash, summary_pointer, raw_content_ingested, metadata
          ) 
          SELECT 
            (SELECT id FROM projects WHERE slug = $1),
            $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb
          ON CONFLICT (project_id, path) 
          DO UPDATE SET
            category = EXCLUDED.category,
            freshness = EXCLUDED.freshness,
            trust_level = EXCLUDED.trust_level,
            authority_tier = EXCLUDED.authority_tier,
            retrieval_policy = EXCLUDED.retrieval_policy,
            sensitivity = EXCLUDED.sensitivity,
            status = EXCLUDED.status,
            source_layer = EXCLUDED.source_layer,
            content_hash = EXCLUDED.content_hash,
            updated_at = now()
        `, [
          PROJECT_SLUG,
          entry.path,
          entry.path.split('/').pop()?.replace(/\.md$/, '') || entry.path,
          'registry',
          'likely_current',
          'medium',
          entry.authority_level,
          retrievalPolicy,
          entry.sensitivity,
          entry.lifecycle,
          'registry_split',
          contentHash,
          null,
          false,
          JSON.stringify({ domains: entry.domains, loader: 'registry-seed', level })
        ]);

        totalInserted++;
      }
    }

    await client.query('COMMIT');
    console.log(`Registry seed complete: ${totalInserted} paths inserted/updated`);

  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error:', err);
    process.exit(1);
  } finally {
    await client.end();
  }
}

function exists(path: string): boolean {
  try {
    readFileSync(path);
    return true;
  } catch {
    return false;
  }
}

run();
