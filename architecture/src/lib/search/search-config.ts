/**
 * Adjustable, non-authority search defaults.
 *
 * SCOPE — what belongs here:
 *   Tuning knobs that change *reach and recall* only: which tokens survive
 *   tokenization, how aggressively terms are stemmed, how large a snippet
 *   window is, and how deep/wide each walker traverses. Changing any value here
 *   can make search find more or fewer files. It cannot grant access to a file
 *   the security layer blocks, and it cannot raise how much a hit is trusted.
 *
 * SCOPE — what must NEVER move here:
 *   - Trust labels, trust weights, and TRUST_RANK ordering (authority surface).
 *   - Score caps, density/coverage/priority bonuses, and confidence caps
 *     (bounded-by-default invariants).
 *   - Markdown retrieval blocking and restricted-sensitivity gating
 *     (`isMarkdownRetrievalBlocked`) and promoted-evidence path gating
 *     (security surface; fail-closed).
 *   - Critic verdict thresholds, contradiction detection, and the permanently
 *     false `authoritative` flag.
 *
 * These groups are frozen so a caller cannot mutate shared retrieval defaults at
 * runtime. Arrays are used rather than Set/Map because `Object.freeze` does not
 * prevent `Set.add`/`Map.set`; callers build their own Set from these arrays.
 */

export type TokenizationConfig = {
  readonly minTokenLength: number;
  readonly maxTokenLength: number;
  readonly maxQueryTerms: number;
  readonly stopwords: readonly string[];
};

export type MorphologyConfig = {
  readonly minSuffixTermLength: number;
  readonly minPrefixTermLength: number;
  readonly minStemLength: number;
  readonly minPrefixRootLength: number;
  readonly suffixes: readonly string[];
  readonly prefixes: readonly string[];
};

export type SnippetSizingConfig = {
  readonly defaultMaxChars: number;
  readonly maxCharsBeforeMatch: number;
  readonly beforeRatio: number;
  readonly minCharsAfterMatch: number;
};

export type RetrievalTraversalConfig = {
  readonly skipDirectories: readonly string[];
  readonly defaultMaxDepth: number;
  readonly codeMaxDepth: number;
  readonly defaultMaxFileSize: number;
  readonly codeMaxFileSize: number;
  readonly defaultExtensions: readonly string[];
  readonly codeExtensions: readonly string[];
};

export type SymbolIndexTraversalConfig = {
  readonly skipDirectories: readonly string[];
  readonly maxDepth: number;
  readonly maxFileSize: number;
  readonly extensions: readonly string[];
};

export type MarkdownIndexTraversalConfig = {
  readonly skipDirectories: readonly string[];
};

/** Query/document tokenization. Governs which words become searchable terms. */
export const SEARCH_TOKENIZATION: TokenizationConfig = Object.freeze({
  minTokenLength: 3,
  maxTokenLength: 40,
  /** Upper bound on distinct query terms; keeps scoring work bounded. */
  maxQueryTerms: 12,
  stopwords: Object.freeze([
    'review', 'cek', 'check', 'audit', 'status', 'lihat', 'tolong', 'bantu', 'saya', 'kamu', 'nous',
    'yang', 'untuk', 'dari', 'dengan', 'apa', 'apakah', 'gimana', 'bagaimana', 'tentang', 'terkait',
    'dong', 'nih', 'sih', 'aja', 'kah', 'and', 'the', 'for', 'with', 'about', 'this', 'that',
    'mau', 'ingin', 'pengin', 'coba', 'kasih', 'berikan', 'jelaskan', 'ringkas', 'detail',
    'ada', 'saat', 'ini', 'itu', 'belum', 'sudah', 'sekarang', 'current', 'currently', 'now', 'aktif', 'active',
  ] as const),
});

/**
 * Conservative bilingual (Indonesian/English) stemming. Length floors exist to
 * avoid producing false roots from short tokens; loosening them widens recall
 * and increases false positives.
 */
export const TERM_VARIANT_MORPHOLOGY: MorphologyConfig = Object.freeze({
  /** Suffix stripping only applies above this term length. */
  minSuffixTermLength: 5,
  /** Prefix stripping only applies at or above this term length. */
  minPrefixTermLength: 6,
  /** A produced stem is kept only at or above this length. */
  minStemLength: 4,
  /** A prefix-stripped root is kept only at or above this length. */
  minPrefixRootLength: 4,
  suffixes: Object.freeze(['nya', 'kan', 'ing', 'ed', 'an', 'er', 's'] as const),
  prefixes: Object.freeze(['meng', 'meny', 'mem', 'men', 'me', 'ber', 'di', 'peng', 'pen', 'pe', 'ter', 'ke', 'se'] as const),
});

/** Snippet window sizing around the best-scoring match. Presentation only. */
export const SNIPPET_SIZING: SnippetSizingConfig = Object.freeze({
  defaultMaxChars: 340,
  maxCharsBeforeMatch: 240,
  beforeRatio: 0.35,
  minCharsAfterMatch: 220,
});

/**
 * Retrieval walker (`search.ts`).
 *
 * Skips prose/history noise (`archive`, `__tests__`, `generated`, `logs`,
 * `coverage`) because those dilute ranked evidence. It intentionally does NOT
 * skip `vendor`: third-party files under a project root can still be legitimate
 * reference evidence for a retrieval answer.
 */
export const RETRIEVAL_TRAVERSAL: RetrievalTraversalConfig = Object.freeze({
  skipDirectories: Object.freeze([
    'node_modules', '.git', 'archive', '__tests__', 'generated', '.next', 'dist', 'build', 'coverage', 'logs',
  ] as const),
  defaultMaxDepth: 4,
  codeMaxDepth: 6,
  defaultMaxFileSize: 200_000,
  codeMaxFileSize: 400_000,
  defaultExtensions: Object.freeze(['.md'] as const),
  /**
   * Includes `.sql` and `.json` because retrieval reads them as prose evidence.
   * It omits `.mjs`/`.cjs`, which only the symbol index parses.
   */
  codeExtensions: Object.freeze(['.ts', '.tsx', '.js', '.jsx', '.prisma', '.sql', '.json', '.php'] as const),
});

/**
 * Symbol index walker (`code-index.ts`).
 *
 * Mirror image of the retrieval profile, and deliberately so. It skips `vendor`
 * (third-party code defines no first-party permissions) but must still walk
 * `archive`, `__tests__`, and `logs`: a permission string declared in a test or
 * an archived module is still a real symbol that governance checks must see.
 */
export const SYMBOL_INDEX_TRAVERSAL: SymbolIndexTraversalConfig = Object.freeze({
  skipDirectories: Object.freeze([
    'node_modules', '.next', 'dist', 'build', '.git', 'coverage', 'generated', 'vendor',
  ] as const),
  maxDepth: 6,
  maxFileSize: 600_000,
  /** Includes `.mjs`/`.cjs`; excludes `.sql`/`.json`, which declare no symbols. */
  extensions: Object.freeze(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.php', '.prisma'] as const),
});

/**
 * Markdown inventory walker (`md-index.ts`).
 *
 * The narrowest skip set of the three by design. This index is a *complete
 * inventory* used for lifecycle classification and coverage counting, so it must
 * still see archived and vendored markdown; excluding those would under-report
 * unclassified documents.
 */
export const MARKDOWN_INDEX_TRAVERSAL: MarkdownIndexTraversalConfig = Object.freeze({
  skipDirectories: Object.freeze(['node_modules', '.git', '.next', 'dist', 'build'] as const),
});
