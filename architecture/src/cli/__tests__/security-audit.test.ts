import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  runSecurityAudit,
  SECRET_PATTERNS,
  SKIP_DIRS,
  TRACKED_TEXT_EXTENSIONS,
} from '../security-audit.js';
import {
  BARE_SECRET_DEFINITIONS,
  containsBareSecret,
  redactSecrets,
} from '../../lib/security/redaction.js';

// Construct realistic-shaped test tokens dynamically so this test file itself
// contains zero literal secret patterns when scanned by security:audit.
function buildTenSecretSamples(): ReadonlyArray<{ id: string; label: string; value: string }> {
  return [
    {
      id: 'OPENAI_ANTHROPIC_KEY',
      label: 'sk-ant- hyphenated key',
      value: ['sk', 'ant', 'q9w8e7r6t5y4u3i2'].join('-'),
    },
    {
      id: 'OPENAI_KEY',
      label: 'sk- generic key',
      value: ['sk', 'q9w8e7r6t5_y4u3i2o1p0z9x8'].join('-'),
    },
    {
      id: 'GITHUB_TOKEN',
      label: 'ghp_ GitHub token',
      value: ['ghp', 'K9xR2mQ7vP4wL8nB3cH6jF1yD5zA0e'].join('_'),
    },
    {
      id: 'XAI_KEY',
      label: 'xai- key',
      value: ['xai', 'K9xR2mQ7vP4wL8nB3cH6jF1y'].join('-'),
    },
    {
      id: 'GOOGLE_API_KEY',
      label: 'AIza Google API key',
      value: ['AIza', 'SyD9kXmQ7vP2wL5rN8tB4cH6jF1yD3zA0e-'].join(''),
    },
    {
      id: 'GENERIC_AWS_KEY',
      label: 'AWS AKIA key',
      value: ['AKIA', 'Q9W8E7R6T5Y4U3I2'].join(''),
    },
    {
      id: 'GENERIC_PRIVATE_KEY',
      label: 'PEM private key header',
      value: ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join(''),
    },
    {
      id: 'TELEGRAM_BOT_TOKEN',
      label: 'Telegram bot token',
      value: ['987654321', 'AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw'].join(':'),
    },
    {
      id: 'CREDENTIAL_DB_URL',
      label: 'postgres://u:p@ DB URL',
      value: ['postgres', '://u:p@'].join(''),
    },
    {
      id: 'SLACK_WEBHOOK',
      label: 'Slack webhook URL',
      value: ['https://hooks.slack.com/services', 'T9K8L7M6N', 'B5P4Q3R2S', 'K9xR2mQ7vP4wL8nB3cH6jF1y'].join('/'),
    },
  ];
}

function writeFile(root: string, relPath: string, content: string): void {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

function withTempWorkspace(fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'nous-security-audit-'));
  const prevRoot = process.env.NOUS_ROOT;
  try {
    writeFile(root, '.gitignore', '.env\n.env.*\n!.env.example\n');
    writeFile(root, '.env.example', 'NOUS_DATABASE_URL=postgresql://<user>:<password>@localhost:5432/<database>\n');
    process.env.NOUS_ROOT = root;
    fn(root);
  } finally {
    if (prevRoot === undefined) delete process.env.NOUS_ROOT;
    else process.env.NOUS_ROOT = prevRoot;
    rmSync(root, { recursive: true, force: true });
  }
}

test('security-audit shares the exact 10 bare-secret definitions with redaction.ts', () => {
  assert.equal(BARE_SECRET_DEFINITIONS.length, 10);
  assert.equal(SECRET_PATTERNS.length, 10);
  assert.deepEqual(
    SECRET_PATTERNS.map((p) => p.id),
    BARE_SECRET_DEFINITIONS.map((d) => d.id),
  );
  for (let i = 0; i < BARE_SECRET_DEFINITIONS.length; i += 1) {
    assert.equal(SECRET_PATTERNS[i]!.regex, BARE_SECRET_DEFINITIONS[i]!.regex);
    assert.equal(SECRET_PATTERNS[i]!.severity, 'high');
  }
  assert.equal(TRACKED_TEXT_EXTENSIONS.has('.rs'), true);
  assert.equal(TRACKED_TEXT_EXTENSIONS.has('.toml'), true);
  for (const dir of ['.git', '.n8n', '.nous', '.plan', '.review-scratch', 'node_modules']) {
    assert.equal(SKIP_DIRS.has(dir), true, `SKIP_DIRS must include ${dir}`);
  }

  for (const sample of buildTenSecretSamples()) {
    assert.equal(containsBareSecret(sample.value), true, `containsBareSecret missed ${sample.id}`);
    const r = redactSecrets(`prefix ${sample.value} suffix`);
    assert.ok(r.hits > 0, `redactSecrets missed ${sample.id}`);
    assert.equal(r.redacted.includes(sample.value), false, `redactSecrets left raw ${sample.id}`);
  }
});

test('clean workspace with dotfiles, Rust, and TOML passes with high=0 via NOUS_ROOT', () => {
  withTempWorkspace((root) => {
    writeFile(root, '.mcp.json', '{"mcpServers":{"nous":{"command":"npx"}}}\n');
    writeFile(root, '.claude/settings.json', '{"permissions":{"allow":["Read"]}}\n');
    writeFile(root, '.github/workflows/ci.yml', 'name: ci\non: [push]\n');
    writeFile(root, '.cargo/config.toml', '[build]\njobs = 4\n');
    writeFile(root, 'src-tauri/Cargo.toml', '[package]\nname = "nous"\nversion = "0.1.0"\n');
    writeFile(root, 'src-tauri/src/lib.rs', 'pub fn version() -> &\'static str { "0.1.0" }\n');

    const result = runSecurityAudit();
    assert.equal(result.ok, true);
    assert.equal(result.summary.high, 0);
    const backupFinding = result.findings.find((f) => f.id === 'BACKUP_DIR_MISSING');
    assert.ok(backupFinding, 'expected BACKUP_DIR_MISSING in fresh workspace');
    assert.match(backupFinding.message, /pg_dump/);
    assert.doesNotMatch(backupFinding.message, /\.ps1/i);
  });
});

test('catches all 10 secret classes inside .mcp.json, .claude/settings.json, .github/workflows/ci.yml, and .rs', () => {
  const samples = buildTenSecretSamples();
  const targets = [
    {
      rel: '.mcp.json',
      format: (val: string) => JSON.stringify({ mcpServers: { demo: { env: { SECRET: val } } } }, null, 2),
    },
    {
      rel: '.claude/settings.json',
      format: (val: string) => JSON.stringify({ env: { TOKEN: val } }, null, 2),
    },
    {
      rel: '.github/workflows/ci.yml',
      format: (val: string) => `jobs:\n  test:\n    env:\n      TOKEN: "${val}"\n`,
    },
    {
      rel: 'src-tauri/src/leak.rs',
      format: (val: string) => `pub const LEAKED: &str = "${val}";\n`,
    },
  ];

  for (const target of targets) {
    for (const sample of samples) {
      withTempWorkspace((root) => {
        writeFile(root, target.rel, target.format(sample.value));
        const result = runSecurityAudit();
        assert.equal(result.ok, false, `expected failure for ${sample.id} in ${target.rel}`);
        assert.equal(
          result.summary.high,
          1,
          `expected exactly 1 high finding for ${sample.id} in ${target.rel}, got ${JSON.stringify(result.findings)}`,
        );
        const match = result.findings.find((f) => f.id === sample.id && f.file === target.rel);
        assert.ok(
          match,
          `expected finding ${sample.id} in ${target.rel}, got ${JSON.stringify(result.findings)}`,
        );
        assert.equal(match.severity, 'high');
        assert.ok(typeof match.line === 'number' && match.line >= 1);
      });
    }
  }
});

test('scans .cargo/config.toml, Cargo.toml, and .gitignore and catches additional pattern variants', () => {
  const skLive = ['sk', 'live', 'q9w8e7r6t5y4u3i2'].join('-');
  const skProj = ['sk', 'proj', 'q9w8e7r6t5y4u3i2'].join('-');
  const ghRefresh = ['ghr', 'K9xR2mQ7vP4wL8nB3cH6jF1yD5zA0e'].join('_');
  const mongoSrv = ['mongodb+srv', '://svc:K9xR2mQ7vP@cluster.internal/prod'].join('');
  const redisUrl = ['redis', '://default:K9xR2mQ7vP@cache.internal:6379/0'].join('');
  const pgpPem = ['-----BEGIN ', 'PGP PRIVATE KEY-----'].join('');

  withTempWorkspace((root) => {
    writeFile(root, '.cargo/config.toml', `[env]\nAPI_KEY = "${skLive}"\n`);
    writeFile(root, 'src-tauri/Cargo.toml', `[package.metadata]\nkey = "${skProj}"\ndb = "${mongoSrv}"\n`);
    writeFile(root, '.gitignore', `.env\n.env.*\n!.env.example\n# ${ghRefresh}\n`);
    writeFile(root, 'src-tauri/src/extra.rs', `const R: &str = "${redisUrl}";\nconst P: &str = "${pgpPem}";\n`);

    const result = runSecurityAudit();
    assert.equal(result.ok, false);
    const byFileAndId = result.findings
      .filter((f) => f.severity === 'high')
      .map((f) => `${f.file}:${f.id}`)
      .sort();

    assert.deepEqual(byFileAndId, [
      '.cargo/config.toml:OPENAI_ANTHROPIC_KEY',
      '.gitignore:GITHUB_TOKEN',
      'src-tauri/Cargo.toml:CREDENTIAL_DB_URL',
      'src-tauri/Cargo.toml:OPENAI_ANTHROPIC_KEY',
      'src-tauri/src/extra.rs:CREDENTIAL_DB_URL',
      'src-tauri/src/extra.rs:GENERIC_PRIVATE_KEY',
    ]);
  });
});

test('skips explicitly ignored directories (.git, .cache*, .n8n, .nous, .plan, .review-scratch, build/vendor dirs)', () => {
  const secret = ['xai', 'K9xR2mQ7vP4wL8nB3cH6jF1y'].join('-');
  withTempWorkspace((root) => {
    const skippedFiles = [
      '.git/config.toml',
      '.cache/secrets.json',
      '.cache-local/keys.ts',
      '.cache-root.json',
      '.n8n/creds.json',
      '.nous/state.json',
      '.plan/notes.md',
      '.review-scratch/leak.ts',
      'node_modules/pkg/index.js',
      'archive/old.ts',
      'data/dump.json',
      'backups/latest.json',
      'dist/app.js',
      'build/out.ts',
      'src-tauri/target/debug/generated.rs',
      '.claude/worktrees/agent-1/src/leak.ts',
    ];
    for (const rel of skippedFiles) {
      writeFile(root, rel, `token = "${secret}"\n`);
    }

    const result = runSecurityAudit();
    assert.equal(result.ok, true);
    assert.equal(result.summary.high, 0);
  });
});

test('preserves safe exclusions while refusing to hide real secrets in tests, Rust #[cfg(test)], or docs', () => {
  const realAntKey = ['sk', 'ant', 'q9w8e7r6t5y4u3i2'].join('-');
  const realOpenAiKey = ['sk', 'q9w8e7r6t5y4u3i2o1p0z9x8'].join('-');
  const realXaiKey = ['xai', 'K9xR2mQ7vP4wL8nB3cH6jF1y'].join('-');
  const fakeXaiKey = ['xai', 'fake', 'SENTINEL-TOKEN-998877'].join('-');
  const realDbUrl = ['postgres', '://prod:K9xR2mQ7vP4wL8nB@prod.internal:5432/app'].join('');

  withTempWorkspace((root) => {
    // 1. .env.example is safely excluded
    writeFile(root, '.env.example', `KEY=${realAntKey}\nDB=${realDbUrl}\n`);

    // 2. Local untracked .env with 0600 permissions is not flagged as "in tracked file"
    const envPath = join(root, '.env');
    writeFileSync(envPath, `NOUS_DATABASE_URL=${realDbUrl}\n`, 'utf8');
    chmodSync(envPath, 0o600);

    // 3. Audit doc exception allows OPENAI_KEY, not unrelated XAI_KEY
    writeFile(
      root,
      'docs/audits/AUDIT_NOUS_2026-06-08_21-11.md',
      `old=${realOpenAiKey}\nunrelated=${realXaiKey}\n`,
    );

    // 4. Rust file: fake sentinel inside #[cfg(test)] mod tests is allowed,
    //    but a real key inside #[cfg(test)] or any key after mod tests closes is caught!
    writeFile(
      root,
      'src-tauri/src/sample.rs',
      [
        '#[cfg(test)]',
        'use std::fmt;',
        'pub fn ok() {}',
        '#[cfg(test)]',
        'mod tests {',
        '    const RAW_JSON: &str = r#"{',
        '        "nested": true',
        '    }"#;',
        `    const ALLOWED: &str = "${fakeXaiKey}";`,
        `    const REAL_LEAK: &str = "${realXaiKey}"; // example comment must not hide real key`,
        '}',
        `pub const AFTER_TEST_MOD: &str = "${fakeXaiKey}";`,
      ].join('\n'),
    );

    // 5. TS __tests__ file: real key + real DB URL are caught even with an example comment,
    //    and two distinct keys on one line are both caught.
    writeFile(
      root,
      'architecture/src/sample/__tests__/sample.test.ts',
      [
        `const both = "${realAntKey} ${realOpenAiKey}"; // example`,
        `const db = "${realDbUrl}";`,
      ].join('\n'),
    );

    const result = runSecurityAudit();
    assert.equal(result.ok, false);
    const highFindings = result.findings
      .filter((f) => f.severity === 'high')
      .map((f) => `${f.file}:${f.line}:${f.id}`)
      .sort();

    assert.deepEqual(highFindings, [
      'architecture/src/sample/__tests__/sample.test.ts:1:OPENAI_ANTHROPIC_KEY',
      'architecture/src/sample/__tests__/sample.test.ts:1:OPENAI_KEY',
      'architecture/src/sample/__tests__/sample.test.ts:2:CREDENTIAL_DB_URL',
      'docs/audits/AUDIT_NOUS_2026-06-08_21-11.md:2:XAI_KEY',
      'src-tauri/src/sample.rs:10:XAI_KEY',
      'src-tauri/src/sample.rs:12:XAI_KEY',
    ]);
  });
});
