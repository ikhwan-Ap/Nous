import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyProjectDomain, formatOffTopicRefusal, formatProjectScopeHeader, formatScopeChoice, scopeOptionsFor, isKnownProject, isNousMetaSlug, projectLabel, projectProfile, matchesKeywordTerm, NOUS_META_SLUG } from '../domain.js';

const DOMAIN_SOURCE = readFileSync(
  join(process.cwd(), 'architecture/src/lib/core/domain.ts'),
  'utf8',
);

const originalNousRoot = process.env.NOUS_ROOT;
const nousRoot = mkdtempSync(join(tmpdir(), 'nous-domain-'));
const projectRoot = join(nousRoot, 'source');
mkdirSync(join(nousRoot, 'projects', 'test-project', 'runtime'), { recursive: true });
mkdirSync(projectRoot);
writeFileSync(
  join(nousRoot, 'projects', 'test-project', 'runtime', 'profile.json'),
  JSON.stringify({
    slug: 'test-project',
    name: 'Test Project',
    aliases: ['TestApp'],
    root: projectRoot,
    // Literal terms, not patterns: keywords are untrusted project/user input
    // and are matched literally on word boundaries.
    keywords: [
      'testapp', 'test-project',
      'pos', 'rbac', 'role', 'cashier',
      'permissions.json', 'backend',
      'notification',
    ],
  }),
);
process.env.NOUS_ROOT = nousRoot;
after(() => {
  if (originalNousRoot === undefined) delete process.env.NOUS_ROOT;
  else process.env.NOUS_ROOT = originalNousRoot;
  rmSync(nousRoot, { recursive: true, force: true });
});

test('classifyProjectDomain detects TestApp project scope', () => {
  const result = classifyProjectDomain('list role rbac cashier di TestApp', 'test-project');
  assert.equal(result.mode, 'project');
  assert.ok(result.confidence >= 60);
});

test('classifyProjectDomain allows general software engineering without project authority', () => {
  const result = classifyProjectDomain('bagaimana cara debug TypeScript import error?', 'test-project');
  assert.equal(result.mode, 'general_tech');
});

test('classifyProjectDomain rejects non-project non-tech topic', () => {
  const result = classifyProjectDomain('resep nasi goreng paling enak apa?', 'test-project');
  assert.equal(result.mode, 'off_topic');
  assert.match(formatOffTopicRefusal(result), /NOUS DOMAIN GUARD/);
});

test('formatProjectScopeHeader includes slug and mode', () => {
  const result = classifyProjectDomain('role rbac', 'test-project');
  assert.match(formatProjectScopeHeader(result), /test-project/);
  assert.match(formatProjectScopeHeader(result), /PROJECT/);
});

test('classifyProjectDomain treats short definitional questions as general_tech', () => {
  for (const q of ['apa itu pos?', 'apa itu rbac', 'jelaskan konsep multi tenant', 'definisi tenant assistant']) {
    const r = classifyProjectDomain(q, 'test-project');
    assert.equal(r.mode, 'general_tech', `definitional "${q}" should be general_tech`);
  }
});

test('classifyProjectDomain keeps definitional with project signal as project scope', () => {
  const r = classifyProjectDomain('apa itu pos di sistem ini sekarang', 'test-project');
  assert.equal(r.mode, 'project');
});

test('classifyProjectDomain routes task/status/blocker mapping to project (not off_topic)', () => {
  for (const q of ['bantu saya untuk mapping task apa saja yang aktif saat ini', 'tampilkan task aktif', 'cek blocker sekarang']) {
    const r = classifyProjectDomain(q, 'test-project');
    assert.equal(r.mode, 'project', `project-state "${q}" should be project, got ${r.mode}`);
  }
});

test('classifyProjectDomain still rejects true off-topic even with a verb', () => {
  const r = classifyProjectDomain('tampilkan resep nasi goreng enak', 'test-project');
  assert.equal(r.mode, 'off_topic');
});

// nous_meta detection (G1)

test('classifyProjectDomain detects nous_meta from strong meta phrases', () => {
  const result = classifyProjectDomain('jelaskan project isolation dan topic lock di Nous', 'test-project');
  assert.equal(result.mode, 'nous_meta');
  assert.equal(result.projectSlug, NOUS_META_SLUG);
});

test('classifyProjectDomain detects nous_meta from runtime/governance signal', () => {
  const result = classifyProjectDomain('Nous runtime status saat ini?', 'test-project');
  assert.equal(result.mode, 'nous_meta');
});

test('classifyProjectDomain detects nous_meta from DEC/P-### identifiers', () => {
  const result = classifyProjectDomain('apa keputusan terakhir DEC-001 dan DEC-002?', 'test-project');
  assert.equal(result.mode, 'nous_meta');
});

test('classifyProjectDomain stays project when project keywords dominate without meta-strong phrase', () => {
  const result = classifyProjectDomain('cek role rbac cashier dan permissions.json di backend', 'test-project');
  assert.equal(result.mode, 'project');
});

// collision / ambiguous (G1)

test('classifyProjectDomain returns ambiguous when meta-strong collides with strong project domain', () => {
  const result = classifyProjectDomain('runtime nous vs rbac cashier permissions.json di backend TestApp', 'test-project');
  assert.equal(result.mode, 'ambiguous');
  assert.ok(result.scopeOptions && result.scopeOptions.length >= 4);
});

test('classifyProjectDomain returns ambiguous when weak meta and weak project match evenly', () => {
  const result = classifyProjectDomain('nous notification', 'test-project');
  assert.equal(result.mode, 'ambiguous');
});

// reserved _nous slug

test('isKnownProject accepts reserved _nous slug', () => {
  assert.equal(isKnownProject(NOUS_META_SLUG), true);
  assert.equal(isNousMetaSlug(NOUS_META_SLUG), true);
});

test('projectLabel describes reserved _nous slug clearly', () => {
  assert.match(projectLabel(NOUS_META_SLUG), /Nous/i);
});

// scope options + scope-choice formatting

test('scopeOptionsFor returns nous + projects + general + off_topic', () => {
  const opts = scopeOptionsFor('test-project');
  assert.ok(opts.length >= 4, `expected at least 4 options, got ${opts.length}`);
  assert.equal(opts[0].id, 'nous_meta');
  assert.ok(opts.some(o => o.id.startsWith('project:')));
  assert.ok(opts.some(o => o.id === 'general_tech'));
  assert.ok(opts.some(o => o.id === 'off_topic'));
});

test('formatScopeChoice renders numbered options when ambiguous', () => {
  const result = classifyProjectDomain('runtime nous vs rbac cashier permissions.json di backend TestApp', 'test-project');
  const text = formatScopeChoice(result);
  assert.match(text, /NOUS SCOPE CHOICE/);
  assert.match(text, /1\. Nous Runtime/);
  assert.match(text, /Project:/);
  assert.match(text, /scope \d+\/\d+/);
});

test('classifyProjectDomain forces general_tech when user asks outside test-project', () => {
  const result = classifyProjectDomain('tentang rbac yang baik di luar project', 'test-project');
  assert.equal(result.mode, 'general_tech');
});

test('classifyProjectDomain forces general_tech for industry/best-practice phrasing', () => {
  const result = classifyProjectDomain('best practice rbac secara umum di industri', 'test-project');
  assert.equal(result.mode, 'general_tech');
});

// ---------------------------------------------------------------------------
// Project keyword vocabulary: bounded literal terms, never compiled patterns.
//
// Keywords arrive from project-owned profile.json and (soon) a user-facing
// vocabulary UI. Compiling them with `new RegExp` hands untrusted input the
// regex engine: `.*` matches every question, and a nested-quantifier term
// stalls the classifier. These tests pin literal-term semantics.
// ---------------------------------------------------------------------------

/** Build an isolated NOUS_ROOT whose single project declares `keywords`. */
function withKeywords<T>(keywords: unknown, run: (slug: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'nous-domain-kw-'));
  const source = join(root, 'source');
  mkdirSync(join(root, 'projects', 'kw-project', 'runtime'), { recursive: true });
  mkdirSync(source, { recursive: true });
  writeFileSync(
    join(root, 'projects', 'kw-project', 'runtime', 'profile.json'),
    JSON.stringify({ slug: 'kw-project', name: 'KW Project', root: source, keywords }),
  );
  const previous = process.env.NOUS_ROOT;
  process.env.NOUS_ROOT = root;
  try {
    return run('kw-project');
  } finally {
    if (previous === undefined) delete process.env.NOUS_ROOT;
    else process.env.NOUS_ROOT = previous;
    rmSync(root, { recursive: true, force: true });
  }
}

test('domain builds no RegExp from project-supplied keyword strings', () => {
  const compiledFromKeywords = DOMAIN_SOURCE.split('\n').filter(
    (line) => /new RegExp/.test(line) && /keyword/i.test(line),
  );
  assert.deepEqual(
    compiledFromKeywords,
    [],
    'no line may compile a RegExp out of profile keyword data',
  );
});

test('a wildcard keyword does not match every question', () => {
  withKeywords(['.*'], (slug) => {
    const result = classifyProjectDomain('resep nasi goreng paling enak apa?', slug);
    assert.notEqual(
      result.mode,
      'project',
      '".*" must be an inert literal term, not a catch-all pattern',
    );
  });
});

test('arbitrary regex metacharacter keywords never execute as patterns', () => {
  withKeywords(['(rbac|.*)', '^role$', '[a-z]+'], (slug) => {
    // These constructs are outside the narrow legacy literal-alternation grammar.
    const result = classifyProjectDomain('cek role rbac cashier dan permissions.json', slug);
    assert.notEqual(
      result.mode,
      'project',
      'wildcards, anchors, and character classes must remain inert literals',
    );
  });
});

test('a catastrophic-backtracking keyword classifies promptly and inertly', () => {
  withKeywords(['(a+)+$'], (slug) => {
    const question = `${'a'.repeat(40)}!`;
    const started = Date.now();
    const result = classifyProjectDomain(question, slug);
    assert.ok(Date.now() - started < 1000, 'literal matching must not backtrack');
    assert.notEqual(result.mode, 'project');
  });
});

test('ordinary literal keywords still classify as project scope', () => {
  withKeywords(['rbac', 'cashier', 'permissions.json'], (slug) => {
    const result = classifyProjectDomain('cek rbac cashier dan permissions.json di backend', slug);
    assert.equal(result.mode, 'project');
    assert.ok(result.confidence >= 60);
  });
});

test('literal keyword matching is case-insensitive and deterministic', () => {
  withKeywords(['RBAC', 'Cashier'], (slug) => {
    for (const question of ['cek rbac sekarang', 'cek RBAC sekarang', 'cek RbAc sekarang']) {
      const result = classifyProjectDomain(question, slug);
      assert.equal(result.mode, 'project', `"${question}" must classify as project`);
    }
  });
});

test('literal keywords match whole terms, not substrings inside a longer word', () => {
  // Assert on the matcher directly: the classifier has other, fixed signal
  // paths (e.g. PROJECT_STACK_TERMS matches "composer" on its own), so a
  // classifier-level assertion would not isolate term-boundary behaviour.
  assert.equal(matchesKeywordTerm('pos', 'cek modul pos sekarang'), true, 'standalone term matches');
  assert.equal(matchesKeywordTerm('pos', 'bagaimana cara deposit dana'), false, 'not inside "deposit"');
  assert.equal(matchesKeywordTerm('pos', 'jalankan composer install'), false, 'not inside "composer"');
  assert.equal(matchesKeywordTerm('pos', 'cek foo_pos_bar'), false, 'underscore follows legacy JS word-boundary semantics');
  assert.equal(matchesKeywordTerm('pos', 'modul POS.'), true, 'punctuation is a boundary');
  assert.equal(matchesKeywordTerm('pos', 'pos'), true, 'whole question is the term');
  // A term whose own edge is non-alphanumeric keeps matching on that side.
  assert.equal(matchesKeywordTerm('permissions.json', 'cek permissions.json'), true);
  // Multi-word terms are matched literally as written.
  assert.equal(matchesKeywordTerm('test-project', 'di test-project sekarang'), true);

  withKeywords(['pos'], (slug) => {
    const standalone = classifyProjectDomain('cek modul pos sekarang', slug);
    assert.equal(standalone.mode, 'project', '"pos" must match as a standalone term');
  });
});

test('keyword terms are normalized to bounded lowercase literals', () => {
  withKeywords(['  RBAC  ', 'Cashier'], (slug) => {
    const profile = projectProfile(slug);
    assert.ok(profile, 'profile must load');
    for (const term of profile!.keywords) {
      assert.equal(typeof term, 'string', 'keywords must be literal strings, not RegExp');
      assert.equal(term, term.trim(), 'keyword terms must be trimmed');
      assert.equal(term, term.toLowerCase(), 'keyword terms must be lowercased');
    }
    assert.ok(profile!.keywords.includes('rbac'), 'normalized term must be present');
  });
});

test('the keyword term list is capped and over-long terms are dropped', () => {
  const many = Array.from({ length: 500 }, (_, i) => `term${i}`);
  withKeywords(many, (slug) => {
    const profile = projectProfile(slug);
    assert.ok(profile, 'profile must load');
    assert.ok(
      profile!.keywords.length < many.length,
      `keyword count must be capped, got ${profile!.keywords.length}`,
    );
    assert.ok(profile!.keywords.length <= 128, 'keyword cap must be bounded and small');
  });

  withKeywords(['rbac', 'x'.repeat(5000)], (slug) => {
    const profile = projectProfile(slug);
    assert.ok(profile, 'profile must load');
    for (const term of profile!.keywords) {
      assert.ok(term.length <= 128, `term length must be bounded, got ${term.length}`);
    }
    assert.ok(profile!.keywords.includes('rbac'), 'valid terms survive alongside a rejected one');
  });
});

test('the loaded keyword vocabulary is frozen against importer mutation', () => {
  withKeywords(['rbac'], (slug) => {
    const profile = projectProfile(slug);
    assert.ok(profile, 'profile must load');
    assert.equal(Object.isFrozen(profile!.keywords), true, 'keywords array must be frozen');
    assert.throws(
      () => (profile!.keywords as unknown as string[]).push('injected'),
      TypeError,
      'pushing a keyword must throw',
    );
  });
});

test('non-string and empty keyword entries are ignored without throwing', () => {
  withKeywords([null, 42, '', '   ', {}, ['rbac'], 'cashier'], (slug) => {
    const profile = projectProfile(slug);
    assert.ok(profile, 'profile must load');
    assert.ok(profile!.keywords.every((term) => typeof term === 'string' && term.length > 0));
    const result = classifyProjectDomain('cek cashier sekarang', slug);
    assert.equal(result.mode, 'project', 'the one valid term still classifies');
  });
});

test('a non-array keywords value degrades to an empty vocabulary', () => {
  withKeywords('rbac', (slug) => {
    const profile = projectProfile(slug);
    assert.ok(profile, 'profile must load');
    assert.deepEqual([...profile!.keywords], [], 'a bare string is not a term list');
  });
});

const ROUTER_DASHBOARD_KEYWORD = '\\b(9router|router|account|apikey|pool|health|provider)\\b';

test('legacy whole-word alternations expand into bounded literal terms', () => {
  withKeywords([ROUTER_DASHBOARD_KEYWORD], (slug) => {
    assert.deepEqual([...projectProfile(slug)!.keywords], [
      '9router', 'router', 'account', 'apikey', 'pool', 'health', 'provider',
    ]);
    for (const term of ['9router', 'router', 'account', 'apikey', 'pool', 'health', 'provider']) {
      assert.equal(classifyProjectDomain(`cek ${term} sekarang`, slug).mode, 'project');
    }
  });
});

test('legacy migration accepts only bounded literal alternation grammar', () => {
  const accepted: Array<[string, string[]]> = [
    ['\\b(pos|rbac)\\b', ['pos', 'rbac']],
    ['\\b(permissions\\.json|backend)\\b', ['permissions.json', 'backend']],
    ['\\bnotification\\b', ['notification']],
    ['(alpha|beta)', ['alpha', 'beta']],
    ['gamma|delta', ['gamma', 'delta']],
  ];
  for (const [entry, expected] of accepted) {
    withKeywords([entry], (slug) => {
      assert.deepEqual([...projectProfile(slug)!.keywords], expected, `accepted: ${entry}`);
    });
  }
});

test('arbitrary regex syntax stays inert and never executes', () => {
  const rejected: Array<[string, string]> = [
    ['.*', 'resep nasi goreng paling enak apa?'],
    ['\\b(.*)\\b', 'resep nasi goreng paling enak apa?'],
    ['^role$', 'cek role sekarang'],
    ['\\b(rbac|.*)\\b', 'resep nasi goreng paling enak apa?'],
    ['(a+)+$', `${'a'.repeat(40)}!`],
    ['[a-z]+', 'cek modul lain sekarang'],
    ['\\b(rbac|(pos|role))\\b', 'cek pos sekarang'],
    ['\\d{3}', 'cek 123 sekarang'],
  ];
  for (const [entry, question] of rejected) {
    withKeywords([entry], (slug) => {
      const profile = projectProfile(slug)!;
      assert.equal(profile.keywords.length, 1, `rejected entry stays inert: ${entry}`);
      const started = Date.now();
      assert.notEqual(classifyProjectDomain(question, slug).mode, 'project', entry);
      assert.ok(Date.now() - started < 1000, `rejected entry must not backtrack: ${entry}`);
    });
  }
});

test('legacy expansion preserves cap, dedupe, and freeze invariants', () => {
  const wide = `\\b(${Array.from({ length: 500 }, (_, i) => `term${i}`).join('|')})\\b`;
  withKeywords([wide], (slug) => {
    const keywords = projectProfile(slug)!.keywords;
    assert.ok(keywords.length <= 128);
    assert.equal(Object.isFrozen(keywords), true);
  });
  withKeywords(['\\b(rbac|pos)\\b', '\\b(pos|cashier)\\b', 'rbac'], (slug) => {
    assert.deepEqual([...projectProfile(slug)!.keywords], ['rbac', 'pos', 'cashier']);
  });
});

test('the legacy fixture profile keeps classifying after migration', () => {
  const result = classifyProjectDomain('list role rbac cashier di TestApp', 'test-project');
  assert.equal(result.mode, 'project');
  assert.ok(result.confidence >= 60);
});
