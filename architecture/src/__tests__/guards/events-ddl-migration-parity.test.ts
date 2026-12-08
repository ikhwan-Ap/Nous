/**
 * REL-05 — DDL parity guard between `NOUS_EVENTS_SCHEMA_SQL` and the SQL
 * migrations under `architecture/db/migrations/*.sql`.
 *
 * `architecture/src/lib/events/store.ts` executes `NOUS_EVENTS_SCHEMA_SQL` on
 * startup/bootstrap while `architecture/db/migrations/*.sql` owns forward-only
 * schema evolution. This guard parses both DDL sources and fails closed if any
 * `nous_events` column definition, `ALTER COLUMN ... TYPE`, `DROP COLUMN`,
 * index (uniqueness, key expression, partial `WHERE` predicate), alias view,
 * or `INSERT INTO nous_events` target column drifts out of parity.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { NOUS_EVENTS_SCHEMA_SQL } from '../../lib/events/store.js';

const REPO_ROOT = normalize(
  join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..'),
);
const MIGRATIONS_DIR = join(REPO_ROOT, 'architecture', 'db', 'migrations');
const STORE_PATH = join(REPO_ROOT, 'architecture', 'src', 'lib', 'events', 'store.ts');

export type ParsedIndex = {
  name: string;
  unique: boolean;
  columns: string;
  where: string | null;
};

export type ParsedNousEventsDdl = {
  createColumns: Map<string, string>;
  addColumns: Map<string, string>;
  alterTypes: Map<string, { fullClause: string; targetType: string }>;
  dropColumns: Set<string>;
  indexes: Map<string, ParsedIndex>;
};

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\r\n]*/g, ' ');
}

function normalizeSql(fragment: string): string {
  return fragment
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*\(\s*/g, '(')
    .replace(/\s*\)/g, ')')
    .replace(/\s*,\s*/g, ', ')
    .toLowerCase();
}

function splitTopLevelCommas(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      const trimmed = current.trim();
      if (trimmed) parts.push(trimmed);
      current = '';
      continue;
    }
    current += ch;
  }
  const trailing = current.trim();
  if (trailing) parts.push(trailing);
  return parts;
}

function splitSqlStatements(sql: string): string[] {
  const cleaned = stripSqlComments(sql);
  const statements: string[] = [];
  let current = '';
  let inSingleQuote = false;
  let dollarTag: string | null = null;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (dollarTag !== null) {
      if (cleaned.startsWith(dollarTag, i)) {
        current += dollarTag;
        i += dollarTag.length - 1;
        dollarTag = null;
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === "'") {
      if (inSingleQuote && cleaned[i + 1] === "'") {
        current += "''";
        i += 1;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }
    if (!inSingleQuote && ch === '$') {
      const tagMatch = /^\$[a-zA-Z0-9_]*\$/.exec(cleaned.slice(i));
      if (tagMatch) {
        dollarTag = tagMatch[0];
        current += dollarTag;
        i += dollarTag.length - 1;
        continue;
      }
    }
    if (ch === ';' && !inSingleQuote) {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = '';
      continue;
    }
    current += ch;
  }
  const rest = current.trim();
  if (rest) statements.push(rest);
  return statements;
}

function extractBalancedParens(text: string, openIndex: number): { content: string; closeIndex: number } | null {
  if (text[openIndex] !== '(') return null;
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') {
      depth -= 1;
      if (depth === 0) {
        return { content: text.slice(openIndex + 1, i), closeIndex: i };
      }
    }
  }
  return null;
}

function parseColumnDef(clause: string): { name: string; definition: string } | null {
  const trimmed = clause.trim();
  if (!trimmed) return null;
  if (/^(?:primary\s+key|unique|check|foreign\s+key|constraint)\b/i.test(trimmed)) return null;
  const match = /^"?([a-z_][a-z0-9_]*)"?\s+([\s\S]+)$/i.exec(trimmed);
  if (!match) return null;
  return {
    name: match[1].toLowerCase(),
    definition: normalizeSql(match[2]),
  };
}

function parseBaseType(normalizedDef: string): string {
  const match = /^([a-z0-9_]+(?:\([^)]+\))?(?:\s+with\s+time\s+zone|\s+without\s+time\s+zone)?)/.exec(normalizedDef);
  return match ? match[1] : normalizedDef;
}

export function parseNousEventsDdl(sql: string, target: ParsedNousEventsDdl = {
  createColumns: new Map(),
  addColumns: new Map(),
  alterTypes: new Map(),
  dropColumns: new Set(),
  indexes: new Map(),
}): ParsedNousEventsDdl {
  for (const statement of splitSqlStatements(sql)) {
    const doBlockMatch = /^DO\s+(\$[a-zA-Z0-9_]*\$)([\s\S]*?)\1(?:\s+LANGUAGE\s+[a-z_]+)?$/i.exec(statement);
    if (doBlockMatch) {
      for (const rawInner of splitSqlStatements(doBlockMatch[2])) {
        const stripped = rawInner
          .replace(/^(?:(?:DECLARE\b[\s\S]*?)?\bBEGIN\b\s*|(?:(?:ELS)?IF\b[\s\S]*?\bTHEN\b|ELSE|LOOP)\s*)+/i, '')
          .trim();
        if (stripped) parseNousEventsDdl(`${stripped};`, target);
      }
      continue;
    }

    const createTableMatch = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?"?nous_events"?\s*\(/i.exec(statement);
    if (createTableMatch) {
      const openIdx = createTableMatch[0].length - 1;
      const body = extractBalancedParens(statement, openIdx);
      assert.ok(body, 'CREATE TABLE nous_events must have balanced parentheses');
      for (const entry of splitTopLevelCommas(body.content)) {
        const parsed = parseColumnDef(entry);
        if (parsed) target.createColumns.set(parsed.name, parsed.definition);
      }
      continue;
    }

    const alterTableMatch = /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:public\.)?"?nous_events"?\s+([\s\S]+)$/i.exec(statement);
    if (alterTableMatch) {
      for (const action of splitTopLevelCommas(alterTableMatch[1])) {
        const addColMatch = /^ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?([\s\S]+)$/i.exec(action);
        if (addColMatch) {
          const parsed = parseColumnDef(addColMatch[1]);
          assert.ok(parsed, `unparseable ADD COLUMN on nous_events: ${action}`);
          target.addColumns.set(parsed.name, parsed.definition);
          continue;
        }
        const alterColMatch = /^ALTER\s+COLUMN\s+"?([a-z_][a-z0-9_]*)"?\s+(?:SET\s+DATA\s+)?TYPE\s+([\s\S]+)$/i.exec(action);
        if (alterColMatch) {
          const col = alterColMatch[1].toLowerCase();
          const fullClause = normalizeSql(alterColMatch[2]);
          const targetType = normalizeSql(alterColMatch[2].replace(/\s+USING\s+[\s\S]+$/i, ''));
          target.alterTypes.set(col, { fullClause, targetType });
          continue;
        }
        const dropColMatch = /^DROP\s+COLUMN\s+(?:IF\s+EXISTS\s+)?"?([a-z_][a-z0-9_]*)"?/i.exec(action);
        if (dropColMatch) {
          target.dropColumns.add(dropColMatch[1].toLowerCase());
        }
      }
      continue;
    }

    const indexMatch = /^CREATE\s+(UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?"?([a-z_][a-z0-9_]*)"?\s+ON\s+(?:public\.)?"?nous_events"?\s*(?:USING\s+[a-z_]+\s*)?\(/i.exec(statement);
    if (indexMatch) {
      const openIdx = indexMatch[0].length - 1;
      const cols = extractBalancedParens(statement, openIdx);
      assert.ok(cols, `CREATE INDEX on nous_events must have balanced parentheses: ${statement}`);
      const tail = statement.slice(cols.closeIndex + 1).trim();
      const whereMatch = /^WHERE\s+([\s\S]+)$/i.exec(tail);
      const name = indexMatch[2].toLowerCase();
      target.indexes.set(name, {
        name,
        unique: Boolean(indexMatch[1]),
        columns: normalizeSql(cols.content),
        where: whereMatch ? normalizeSql(whereMatch[1]) : null,
      });
    }
  }
  return target;
}

function loadAllMigrationsDdl(): { files: string[]; parsed: ParsedNousEventsDdl; rawByFile: Map<string, string> } {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  const parsed: ParsedNousEventsDdl = {
    createColumns: new Map(),
    addColumns: new Map(),
    alterTypes: new Map(),
    dropColumns: new Set(),
    indexes: new Map(),
  };
  const rawByFile = new Map<string, string>();
  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
    rawByFile.set(file, sql);
    parseNousEventsDdl(sql, parsed);
  }
  return { files, parsed, rawByFile };
}

function extractIndexedColumnIdentifiers(index: ParsedIndex): string[] {
  const cols: string[] = [];
  for (const part of splitTopLevelCommas(index.columns)) {
    const cleaned = part.replace(/\s+(?:asc|desc|nulls\s+first|nulls\s+last)\b/gi, '').trim();
    if (/^[a-z_][a-z0-9_]*$/.test(cleaned)) cols.push(cleaned);
  }
  return cols;
}

/**
 * Exact pre-migration baseline columns owned by `NOUS_EVENTS_SCHEMA_SQL`
 * (`CREATE TABLE IF NOT EXISTS nous_events`). Every other column on
 * `nous_events` MUST come from a forward-only SQL migration in
 * `architecture/db/migrations/*.sql` (10 baseline + 11 migrated = 21 total).
 */
const BASELINE_NOUS_EVENTS_COLUMNS: Readonly<Record<string, string>> = {
  id: 'bigserial primary key',
  event_type: 'varchar(80) not null',
  source: 'varchar(80) not null',
  subject_type: 'varchar(40)',
  subject_id: 'varchar(160)',
  task_id: 'text',
  session_id: 'varchar(160)',
  payload: 'jsonb not null',
  created_at: 'timestamptz default now()',
  consumed_at: 'timestamptz',
};

/**
 * Exact pre-migration baseline indexes owned by `NOUS_EVENTS_SCHEMA_SQL`.
 * Every other index on `nous_events` MUST come from a SQL migration
 * (4 baseline + 2 migrated = 6 total).
 */
const BASELINE_NOUS_EVENTS_INDEXES: Readonly<Record<string, ParsedIndex>> = {
  idx_events_unconsumed: {
    name: 'idx_events_unconsumed',
    unique: false,
    columns: 'created_at',
    where: 'consumed_at is null',
  },
  idx_events_type_created: {
    name: 'idx_events_type_created',
    unique: false,
    columns: 'event_type, created_at desc',
    where: null,
  },
  idx_events_subject: {
    name: 'idx_events_subject',
    unique: false,
    columns: 'subject_type, subject_id, created_at desc',
    where: null,
  },
  idx_events_task: {
    name: 'idx_events_task',
    unique: false,
    columns: 'task_id, created_at desc',
    where: 'task_id is not null',
  },
};

const SCHEMA_DDL = parseNousEventsDdl(NOUS_EVENTS_SCHEMA_SQL);
const MIGRATIONS = loadAllMigrationsDdl();

test('DDL parity guard scans all 49 migrations and pins exact baseline plus migrated nous_events shape', () => {
  assert.ok(
    MIGRATIONS.files.length >= 49,
    `expected at least 49 migration files, got ${MIGRATIONS.files.length}`,
  );
  const expectedColumns = [
    ...Object.keys(BASELINE_NOUS_EVENTS_COLUMNS),
    ...MIGRATIONS.parsed.addColumns.keys(),
  ].sort();
  assert.deepEqual(
    [...SCHEMA_DDL.createColumns.keys()].sort(),
    expectedColumns,
    'CREATE TABLE nous_events columns must equal exact baseline columns union migration ADD COLUMN set',
  );
  for (const [col, expectedDef] of Object.entries(BASELINE_NOUS_EVENTS_COLUMNS)) {
    assert.equal(
      MIGRATIONS.parsed.addColumns.has(col),
      false,
      `baseline column ${col} must not overlap migration ADD COLUMN set`,
    );
    assert.equal(
      SCHEMA_DDL.createColumns.get(col),
      expectedDef,
      `baseline column ${col} definition drifted in NOUS_EVENTS_SCHEMA_SQL`,
    );
  }
  assert.equal(
    SCHEMA_DDL.addColumns.size,
    MIGRATIONS.parsed.addColumns.size,
    'ALTER ADD COLUMN count must match migrations exactly',
  );
  assert.ok(
    MIGRATIONS.parsed.addColumns.size >= 11,
    `expected >= 11 ALTER ADD COLUMN clauses across migrations, got ${MIGRATIONS.parsed.addColumns.size}`,
  );
  assert.ok(
    MIGRATIONS.parsed.alterTypes.size >= 3,
    `expected >= 3 ALTER COLUMN TYPE clauses across migrations, got ${MIGRATIONS.parsed.alterTypes.size}`,
  );

  const expectedIndexes = [
    ...Object.keys(BASELINE_NOUS_EVENTS_INDEXES),
    ...MIGRATIONS.parsed.indexes.keys(),
  ].sort();
  assert.deepEqual(
    [...SCHEMA_DDL.indexes.keys()].sort(),
    expectedIndexes,
    'NOUS_EVENTS_SCHEMA_SQL indexes must equal exact baseline indexes union migration index set',
  );
  for (const [name, expectedIndex] of Object.entries(BASELINE_NOUS_EVENTS_INDEXES)) {
    assert.equal(
      MIGRATIONS.parsed.indexes.has(name),
      false,
      `baseline index ${name} must not overlap migration index set`,
    );
    assert.deepEqual(
      SCHEMA_DDL.indexes.get(name),
      expectedIndex,
      `baseline index ${name} definition drifted in NOUS_EVENTS_SCHEMA_SQL`,
    );
  }
  assert.ok(
    MIGRATIONS.parsed.indexes.size >= 2,
    `expected >= 2 nous_events indexes across migrations, got ${MIGRATIONS.parsed.indexes.size}`,
  );
});

test('NOUS_EVENTS_SCHEMA_SQL CREATE TABLE and ALTER TABLE upgrade clauses are internally consistent', () => {
  for (const [col, addDef] of SCHEMA_DDL.addColumns) {
    const createDef = SCHEMA_DDL.createColumns.get(col);
    assert.ok(createDef !== undefined, `ALTER ADD COLUMN ${col} is missing from CREATE TABLE nous_events`);
    assert.equal(
      createDef,
      addDef,
      `NOUS_EVENTS_SCHEMA_SQL column ${col} differs between CREATE TABLE ("${createDef}") and ALTER ADD COLUMN ("${addDef}")`,
    );
  }
  for (const [col, alter] of SCHEMA_DDL.alterTypes) {
    const createDef = SCHEMA_DDL.createColumns.get(col);
    assert.ok(createDef !== undefined, `ALTER COLUMN ${col} is missing from CREATE TABLE nous_events`);
    assert.equal(
      parseBaseType(createDef),
      alter.targetType,
      `NOUS_EVENTS_SCHEMA_SQL CREATE TABLE type for ${col} ("${parseBaseType(createDef)}") disagrees with ALTER COLUMN TYPE ("${alter.targetType}")`,
    );
  }
});

test('NOUS_EVENTS_SCHEMA_SQL columns match every nous_events migration ALTER across all 49 migrations', () => {
  assert.deepEqual(
    [...MIGRATIONS.parsed.dropColumns],
    [],
    'unexpected DROP COLUMN on nous_events in migrations; update NOUS_EVENTS_SCHEMA_SQL and this guard together',
  );

  // Bidirectional parity: every migration ADD COLUMN matches NOUS_EVENTS_SCHEMA_SQL CREATE + ALTER,
  // and no extra ALTER ADD COLUMN exists only in NOUS_EVENTS_SCHEMA_SQL.
  assert.deepEqual(
    [...SCHEMA_DDL.addColumns.keys()].sort(),
    [...MIGRATIONS.parsed.addColumns.keys()].sort(),
    'ALTER TABLE nous_events ADD COLUMN sets drifted between NOUS_EVENTS_SCHEMA_SQL and migrations',
  );
  for (const [col, migDef] of MIGRATIONS.parsed.addColumns) {
    assert.equal(
      SCHEMA_DDL.createColumns.get(col),
      migDef,
      `CREATE TABLE nous_events column ${col} drifted from migration definition`,
    );
    assert.equal(
      SCHEMA_DDL.addColumns.get(col),
      migDef,
      `NOUS_EVENTS_SCHEMA_SQL ALTER ADD COLUMN ${col} drifted from migration definition`,
    );
  }

  // Bidirectional parity for ALTER COLUMN TYPE clauses.
  assert.deepEqual(
    [...SCHEMA_DDL.alterTypes.keys()].sort(),
    [...MIGRATIONS.parsed.alterTypes.keys()].sort(),
    'ALTER TABLE nous_events ALTER COLUMN TYPE sets drifted between NOUS_EVENTS_SCHEMA_SQL and migrations',
  );
  for (const [col, migAlter] of MIGRATIONS.parsed.alterTypes) {
    const schemaAlter = SCHEMA_DDL.alterTypes.get(col);
    assert.ok(schemaAlter, `missing ALTER COLUMN ${col} in NOUS_EVENTS_SCHEMA_SQL`);
    assert.equal(
      schemaAlter.fullClause,
      migAlter.fullClause,
      `ALTER COLUMN ${col} clause drifted between NOUS_EVENTS_SCHEMA_SQL and migrations`,
    );
    assert.equal(
      parseBaseType(SCHEMA_DDL.createColumns.get(col) ?? ''),
      migAlter.targetType,
      `CREATE TABLE ${col} base type drifted from migration ALTER COLUMN TYPE`,
    );
  }
});

test('NOUS_EVENTS_SCHEMA_SQL indexes match every nous_events index across all 49 migrations', () => {
  for (const [name, migIndex] of MIGRATIONS.parsed.indexes) {
    const schemaIndex = SCHEMA_DDL.indexes.get(name);
    assert.ok(
      schemaIndex,
      `migration index ${name} on nous_events is missing from NOUS_EVENTS_SCHEMA_SQL`,
    );
    assert.deepEqual(
      schemaIndex,
      migIndex,
      `index ${name} on nous_events drifted between NOUS_EVENTS_SCHEMA_SQL and migrations`,
    );
  }

  // Every index column referenced by NOUS_EVENTS_SCHEMA_SQL or migrations must exist in nous_events.
  for (const index of [...SCHEMA_DDL.indexes.values(), ...MIGRATIONS.parsed.indexes.values()]) {
    const referencedCols = extractIndexedColumnIdentifiers(index);
    assert.ok(referencedCols.length > 0, `index ${index.name} must reference at least one column`);
    for (const col of referencedCols) {
      assert.ok(
        SCHEMA_DDL.createColumns.has(col),
        `index ${index.name} references unknown nous_events column "${col}"`,
      );
    }
  }
});

test('lifecycle_events alias view and store INSERT columns stay in parity with NOUS_EVENTS_SCHEMA_SQL', () => {
  const aliasMigration = MIGRATIONS.rawByFile.get('2026-12-07_01_nous_events_alias_view.sql');
  assert.ok(aliasMigration, 'expected migration 48 (2026-12-07_01_nous_events_alias_view.sql)');
  assert.match(
    stripSqlComments(aliasMigration),
    /CREATE\s+OR\s+REPLACE\s+VIEW\s+lifecycle_events\s+AS\s+SELECT\s+\*\s+FROM\s+nous_events\s*;/i,
    'lifecycle_events alias view must remain a non-divergent SELECT * over nous_events',
  );

  const storeSource = readFileSync(STORE_PATH, 'utf8');
  const insertMatch = /INSERT\s+INTO\s+nous_events\s*\(([\s\S]*?)\)\s*VALUES/i.exec(storeSource);
  assert.ok(insertMatch, 'expected INSERT INTO nous_events in architecture/src/lib/events/store.ts');
  const insertedColumns = insertMatch[1]
    .split(',')
    .map((col) => col.trim().toLowerCase())
    .filter(Boolean);
  assert.ok(insertedColumns.length >= 19, `expected >= 19 INSERT columns, got ${insertedColumns.length}`);
  for (const col of insertedColumns) {
    assert.ok(
      SCHEMA_DDL.createColumns.has(col),
      `store.ts INSERT references column "${col}" absent from NOUS_EVENTS_SCHEMA_SQL`,
    );
  }
});

test('DDL parity parser detects drifted column types, missing columns, and drifted partial indexes', () => {
  const drifted = parseNousEventsDdl(`
    ALTER TABLE nous_events
      ADD COLUMN IF NOT EXISTS phantom_col TEXT NOT NULL,
      ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(999);
    ALTER TABLE nous_events ALTER COLUMN task_id TYPE UUID;
    CREATE INDEX IF NOT EXISTS idx_nous_events_idempotency ON nous_events (idempotency_key);
  `);

  assert.equal(SCHEMA_DDL.createColumns.has('phantom_col'), false);
  assert.notEqual(
    SCHEMA_DDL.createColumns.get('idempotency_key'),
    drifted.addColumns.get('idempotency_key'),
  );
  assert.notEqual(
    SCHEMA_DDL.alterTypes.get('task_id')?.targetType,
    drifted.alterTypes.get('task_id')?.targetType,
  );
  assert.notDeepEqual(
    SCHEMA_DDL.indexes.get('idx_nous_events_idempotency'),
    drifted.indexes.get('idx_nous_events_idempotency'),
  );
});
