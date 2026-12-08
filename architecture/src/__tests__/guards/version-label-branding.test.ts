/**
 * version-label-branding.test.ts — the product/design surface carries no
 * obsolete product-iteration version label.
 *
 * `v14` through `v17` were internal review-checkpoint names for successive design
 * iterations of the same workspace. They were never releases, never shipped
 * identity, and nothing resolves them today: no route, no build stamp, no
 * contract version, no changelog entry a reader could look up. On the current
 * surface they are worse than noise — a comment that justifies a column width
 * by "the approved v14 widths" points at a decision record that does not exist,
 * so the reader cannot check the claim and the code cannot be re-derived.
 *
 * Scope split, and why it is drawn here:
 *
 *  - **This guard owns source and design**: `src/`, the `architecture/`
 *    guard/library tree, and `docs/design/`. That is the surface where an
 *    iteration label masquerades as a design contract.
 *  - **`legacy-branding-docs-removed.test.ts` owns the Markdown docs surface**
 *    (`README.md`, `docs/`, `skills/`) under its own `VERSION_LABEL_SCOPE`.
 *    Two guards scanning the same Markdown would double-report one offender
 *    and disagree the moment one allowlist moved, so the docs surface is
 *    deliberately excluded here rather than duplicated.
 *
 * False-positive discipline: SVG path geometry is dense text where `v` is the
 * vertical-lineto command, so `h16v14z` reads as "horizontal 16, vertical 14,
 * close" and has nothing to do with a version. `runtime/graphify` staging and
 * generated bundles are machine output, not authored surface. The detector
 * below is asserted against both shapes so the exclusion is proven by
 * execution rather than asserted in a comment.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, normalize, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// <repo>/architecture/src/__tests__/guards/version-label-branding.test.ts
const REPO_ROOT = normalize(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..'));

/**
 * Obsolete product-iteration labels. Bounded to the four that existed: a broad
 * `v\d+` sweep would collide with contract versions (`knowledge_publication/v1`),
 * Tailwind v3/v4, and dependency majors, none of which are stale branding.
 */
const OBSOLETE_LABEL = /(?<![0-9A-Za-z])v1[4-7](?![0-9A-Za-z])/i;

const SCANNED_ROOTS = [
  { dir: join(REPO_ROOT, 'src'), label: 'src' },
  { dir: join(REPO_ROOT, 'architecture', 'src'), label: 'architecture/src' },
  { dir: join(REPO_ROOT, 'docs', 'design'), label: 'docs/design' },
];

/** Machine output and vendored trees are not the authored surface. */
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'runtime', '__pycache__']);
const SCANNED_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.css', '.html'];

/**
 * Allowlist. Every entry names a file whose `v14`/`v15`/`v16`/`v17` text is *not* current
 * identity — a frozen contract, a dated historical record, or a detector that
 * must spell the label in order to forbid it — plus the reason it cannot be
 * rewritten. An entry here is the only way a stale label survives, so a bare
 * path with no rationale is itself a failure, and so is an entry whose file no
 * longer carries a label (both asserted below).
 *
 * No frozen V1 contract and no historical changelog under the scanned roots
 * currently needs an entry; the one exemption is the sibling detector.
 */
const ALLOWED: Record<string, string> = {
  // The docs-surface guard owns the Markdown half of this rule and must name
  // both labels in its own regex and in the comment explaining that regex.
  // Rewriting them there would disarm the detector it exists to be.
  'architecture/src/__tests__/guards/legacy-branding-docs-removed.test.ts':
    'sibling detector: names the labels as its own search pattern, not as identity',
};

const SELF = 'architecture/src/__tests__/guards/version-label-branding.test.ts';

function walk(dir: string, out: string[]): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

const relToRepo = (p: string): string => relative(REPO_ROOT, p).split(sep).join('/');

function scannedFiles(): string[] {
  const files: string[] = [];
  for (const root of SCANNED_ROOTS) walk(root.dir, files);
  return files
    .filter((f) => SCANNED_EXTENSIONS.some((ext) => f.endsWith(ext)))
    .map(relToRepo)
    .filter((rel) => rel !== SELF)
    .sort();
}

/** Offending lines, so a failure names the exact place instead of a filename. */
function offendingLines(rel: string): string[] {
  const abs = join(REPO_ROOT, rel);
  let source: string;
  try {
    source = readFileSync(abs, 'utf8');
  } catch {
    return [];
  }
  const hits: string[] = [];
  for (const [index, line] of source.split('\n').entries()) {
    if (!OBSOLETE_LABEL.test(line)) continue;
    hits.push(`${rel}:${index + 1}: ${line.trim().slice(0, 120)}`);
  }
  return hits;
}

const FILES = scannedFiles();

test('the version-label guard scans a real population', () => {
  // A scan that walks nothing makes every assertion below vacuously green.
  assert.ok(FILES.length > 50, `expected a populated scan, got ${FILES.length}`);
  assert.ok(
    FILES.some((rel) => rel.startsWith('src/lib/')),
    'the frontend library surface must be in scope',
  );
  assert.equal(
    existsSync(join(REPO_ROOT, 'docs', 'design', 'mockups', 'nous-product-workspace.html')),
    false,
    'removed legacy workspace mockup must remain absent',
  );
});

test('the detector ignores SVG path geometry and matches only real labels', () => {
  // `v` is the SVG vertical-lineto command, so version-shaped runs appear inside
  // ordinary icon geometry. Proving the exclusion by execution keeps a future
  // loosening of the pattern from silently reintroducing the false positive.
  const GEOMETRY = [
    'd="M4 19V5h16v14zM8 9h8M8 13h6"',
    '6v14z',
    'h16v14z',
    'M3 5h18v14H3z',
    'a16v15z',
  ];
  for (const sample of GEOMETRY) {
    assert.equal(OBSOLETE_LABEL.test(sample), false, `SVG geometry must not match: ${sample}`);
  }

  const LABELS = [
    'the approved v14 column widths',
    'Sections behind the icon rail, in the approved v15 order',
    '2026-08-23-nous-product-workspace-v15.html',
    'V14 BASE + ADAPTIVE MODES',
    '(v15).',
    'v16: focused local neighborhoods',
    'the v17 explorer mock',
  ];
  for (const sample of LABELS) {
    assert.equal(OBSOLETE_LABEL.test(sample), true, `a real label must match: ${sample}`);
  }

  // Neighbouring version vocabulary that is current identity, not stale
  // branding, and must never be swept up by this guard.
  const CURRENT = ['knowledge_publication/v1', 'NOUS_ARTIFACT_POINTER_V1.md', 'Tailwind v3', 'v150', 'v1.4'];
  for (const sample of CURRENT) {
    assert.equal(OBSOLETE_LABEL.test(sample), false, `current version vocabulary must not match: ${sample}`);
  }
});

test('every allowlist entry exists and states why it is frozen or historical', () => {
  for (const [rel, reason] of Object.entries(ALLOWED)) {
    assert.equal(existsSync(join(REPO_ROOT, rel)), true, `${rel} is allowlisted but does not exist`);
    assert.ok(reason.length > 10, `${rel} needs a stated frozen/historical justification`);
    assert.ok(
      offendingLines(rel).length > 0,
      `${rel} is allowlisted but carries no version label — remove the stale exemption`,
    );
  }
});

test('no product or design source presents an obsolete iteration label', () => {
  const offenders = FILES.filter((rel) => !(rel in ALLOWED)).flatMap(offendingLines);
  assert.deepEqual(
    offenders,
    [],
    'v14-v17 were review-checkpoint names, not versions; they must not appear as current design authority',
  );
});

test('no scanned path is named after an obsolete iteration label', () => {
  // A filename outlives its comments: `...-workspace-v15.html` reasserts the
  // dead label at every import, reference, and test that opens the file.
  const offenders = FILES.filter((rel) => OBSOLETE_LABEL.test(rel));
  assert.deepEqual(offenders, [], 'files must not be named after an obsolete iteration label');
});
