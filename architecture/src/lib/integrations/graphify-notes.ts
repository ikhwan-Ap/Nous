import { createHash } from 'crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, statSync, writeFileSync } from 'fs';
import { join } from 'path';
import { graphifyOutputDir } from './graphify-artifacts.js';
import { normalizeProjectSlug } from '../persistence/project-ensure.js';
import { viewScalar } from './graphify-view.js';

/** Cap on a relation/kind scalar rendered into a note; mirrors the view bound. */
const VIEW_MAX_KIND_CHARS = 64;

export interface GraphifyNotesResult {
  projectSlug: string;
  notesDir: string;
  files: string[];
  counts: { modules: number; routes: number; components: number; services: number; callflows: number };
}

/**
 * Note filename bounds.
 *
 * A code-point cap alone is not a filesystem cap: ext4 and APFS bound a single
 * name at 255 *bytes*, and one astral code point costs four UTF-8 bytes, so 120
 * code points can reach 480 bytes and fail to write on Linux/macOS while
 * succeeding on Windows, which counts UTF-16 units. The stem is therefore bounded
 * by BOTH a code-point cap (keeping ordinary names readable) and a UTF-8 byte
 * ceiling that leaves room for the digest suffix and the `.md` extension.
 */
const NOTE_MAX_STEM_CHARS = 120;
const NOTE_DIGEST_CHARS = 12;
/** POSIX NAME_MAX for a single filename component, in bytes. */
const NOTE_NAME_MAX_BYTES = 255;
/** `.md`, plus `-` and the digest when a colliding stem has to carry one. */
const NOTE_EXTENSION_BYTES = 3;
const NOTE_DIGEST_SUFFIX_BYTES = NOTE_DIGEST_CHARS + 1;
/**
 * Byte ceiling for the label part of a stem. Every basename reserves room for the
 * digest suffix even when it does not carry one, so a name that later has to be
 * disambiguated never crosses NAME_MAX.
 */
const NOTE_MAX_STEM_BYTES =
  NOTE_NAME_MAX_BYTES - NOTE_EXTENSION_BYTES - NOTE_DIGEST_SUFFIX_BYTES;
/** Cap on any single generated Markdown field (label, property, relation). */
const NOTE_MAX_INLINE_CHARS = 200;
/** Cap on properties and related links listed in one note. */
const NOTE_MAX_PROPERTIES = 40;
const NOTE_MAX_RELATED = 100;
/** Cap on the GRAPH_REPORT.md excerpt embedded in the index. */
const NOTE_MAX_REPORT_LINES = 20;
const NOTE_MAX_REPORT_CHARS = 4000;

/**
 * Ownership marker. Every file this function writes carries one of these
 * provenance lines near the top, so a later run can prove a file on a target path
 * was generated here rather than assume it from the path's location. Only a file
 * carrying the marker may be replaced; anything else is unknown content.
 */
const NOTE_OWNERSHIP_MARKERS = [
  '_generated evidence — not canonical truth_',
  '_generated evidence-tier notes — not canonical truth_',
];
/** The marker sits in the opening lines; reading further would be unbounded. */
const NOTE_OWNERSHIP_SCAN_LINES = 5;
/** A generated note is small; anything large is not one of ours. */
const NOTE_OWNERSHIP_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Refuse any path component that is a link rather than a real directory or file.
 *
 * A symlink, junction, or other reparse point redirects a write outside
 * `graphify-notes/` entirely. `existsSync`/`statSync` follow links, so the
 * conflict check would see an ordinary file and the generator would write through
 * the link into content it was never allowed to touch. `lstat` describes the link
 * itself, so the check is made before any mutation and fails closed: an
 * unreadable component is refused too, never assumed safe.
 */
function noteAssertNotLink(slug: string, path: string, what: string): void {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return; // absent is safe
    throw new Error(
      'graphify notes for project ' + slug + ' cannot verify ' + what
      + ' is a real path; refusing to write.',
    );
  }
  if (stat.isSymbolicLink()) {
    throw new Error(
      'graphify notes for project ' + slug + ' found a link or reparse point at ' + what
      + '; refusing to write outside the notes directory.',
    );
  }
}

/**
 * True only when the file at `path` proves it was written by this generator.
 * Unreadable, oversized, or unmarked files are treated as unknown content and
 * therefore never replaced — the check fails closed in every ambiguous case.
 */
function noteIsGeneratorOwned(path: string): boolean {
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > NOTE_OWNERSHIP_MAX_BYTES) return false;
    const head = readFileSync(path, 'utf8').split('\n', NOTE_OWNERSHIP_SCAN_LINES);
    return head.some((line) => NOTE_OWNERSHIP_MARKERS.includes(line.trim()));
  } catch {
    return false;
  }
}
const NOTE_UNSAFE_CHARS_RE = /[/\\:*?"<>|]/g;
// eslint-disable-next-line no-control-regex
const NOTE_CONTROL_CHARS_RE = new RegExp('[\\u0000-\\u001f\\u007f]', 'g');
/** Windows device names are unusable as files whatever extension follows them. */
const NOTE_RESERVED_STEMS = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

/** A classified node paired with the stable identity its note is addressed by. */
type GraphifyNoteNode = { id: string; entry: Record<string, string> };

/**
 * The identity a filesystem actually compares names by. Windows and macOS both
 * resolve `Foo.md` and `foo.md` to one file, and macOS treats canonically
 * equivalent Unicode spellings as the same name. A case- and form-sensitive
 * collision key reports "no collision" for exactly those pairs and the second
 * note silently overwrites the first, so collisions are detected on this key
 * while the note still displays its own safe stem.
 */
function noteCanonicalKey(value: string): string {
  return value.normalize('NFC').toLowerCase();
}

/**
 * An unpaired surrogate: a high one with no low after it, or a low one with no
 * high before it. A correctly paired surrogate (any astral character, such as an
 * emoji) is well-formed and does not match.
 */
const NOTE_LONE_SURROGATE_RE = /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g;

/**
 * Truncate by code point, never by UTF-16 code unit.
 *
 * `String.prototype.slice` cuts code units, so a cap landing inside a surrogate
 * pair leaves a lone surrogate — an ill-formed name that no filesystem should be
 * asked to store and that two different emoji can both truncate into.
 */
function noteTruncate(value: string, max: number): string {
  const points = [...value];
  return points.length <= max ? value : points.slice(0, max).join('');
}

/**
 * Trim to a UTF-8 byte ceiling, cutting only at whole code-point boundaries.
 *
 * Bytes are what the filesystem measures, but a byte-sliced string can split a
 * multi-byte sequence and produce an ill-formed name, so code points are appended
 * whole and the first one that would cross the ceiling ends the stem.
 */
function noteTruncateBytes(value: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(value).length <= maxBytes) return value;
  let out = '';
  let used = 0;
  for (const point of value) {
    const size = encoder.encode(point).length;
    if (used + size > maxBytes) break;
    out += point;
    used += size;
  }
  return out;
}

/** Filesystem-safe, bounded label part of a note filename. */
function noteLabelBase(entry: Record<string, string>): string {
  const raw = entry.label || entry.id || entry.path || 'unnamed';
  const base = noteTruncateBytes(
    noteTruncate(
      raw
        // Normalized before truncating so the same label always yields the same
        // bytes whichever Unicode form the producer emitted.
        .normalize('NFC')
        .replace(NOTE_UNSAFE_CHARS_RE, '_')
        .replace(NOTE_CONTROL_CHARS_RE, '_'),
      NOTE_MAX_STEM_CHARS,
    ),
    NOTE_MAX_STEM_BYTES,
  )
    // Trailing dots and spaces are silently dropped by Windows, which would turn
    // two distinct stems into the same file on disk.
    .replace(/[. ]+$/, '');
  // A malformed pair can still arrive from the producer itself, so any unpaired
  // surrogate is replaced rather than assumed well-formed. (`String.toWellFormed`
  // would do this but needs an ES2024 lib target this project does not set.)
  return base.replace(NOTE_LONE_SURROGATE_RE, '_');
}

/**
 * Bounded digest over the node's stable identity. Order of traversal, position in
 * `graph.json`, and neighbouring nodes cannot change it, so the same graph always
 * yields the same filename no matter how the producer ordered its output.
 */
function noteIdentityDigest(nodeId: string): string {
  return createHash('sha256').update(nodeId, 'utf8').digest('hex').slice(0, NOTE_DIGEST_CHARS);
}

/** A base that cannot stand alone as a filename must always carry its digest. */
function noteBaseNeedsDigest(base: string): boolean {
  if (!base || base === '.' || base === '..') return true;
  return NOTE_RESERVED_STEMS.has(base.replace(/\..*$/, '').toLowerCase());
}

/**
 * Resolve one note filename stem per classified node.
 *
 * Sanitization (`/` and `\` both collapse to `_`) and the 120-char bound are both
 * lossy, so distinct nodes routinely arrive at the same base. Writing them to the
 * same path overwrites the earlier note: two classified nodes, one file, an index
 * whose links both address it, and counts claiming both were written.
 *
 * Every member of a colliding group takes the digest suffix — not just the later
 * arrivals — so the resolved name depends on node identity alone and not on the
 * order the group happened to be discovered in.
 */
function resolveNoteStems(
  slug: string,
  byType: Record<string, GraphifyNoteNode[]>,
): Map<string, { category: string; stem: string }> {
  const groupSize = new Map<string, number>();
  for (const [category, entries] of Object.entries(byType)) {
    if (category === 'other') continue;
    for (const { entry } of entries) {
      const key = noteCanonicalKey(category + '/' + noteLabelBase(entry));
      groupSize.set(key, (groupSize.get(key) ?? 0) + 1);
    }
  }

  const stems = new Map<string, { category: string; stem: string }>();
  const takenPaths = new Set<string>();
  for (const [category, entries] of Object.entries(byType)) {
    if (category === 'other') continue;
    for (const { id, entry } of entries) {
      const base = noteLabelBase(entry);
      const collides = (groupSize.get(noteCanonicalKey(category + '/' + base)) ?? 0) > 1;
      const stem = collides || noteBaseNeedsDigest(base)
        ? (noteTruncateBytes(
          noteTruncate(base, NOTE_MAX_STEM_CHARS - NOTE_DIGEST_CHARS - 1),
          NOTE_MAX_STEM_BYTES,
        ) || 'node').replace(/[. ]+$/, '')
          + '-' + noteIdentityDigest(id)
        : base;
      // Compared on the filesystem's own key, not the display spelling, so a
      // case- or form-equivalent survivor is caught rather than silently merged.
      const path = noteCanonicalKey(category + '/' + stem);
      // Distinct identities produce distinct digests, so a survivor here means a
      // label collided with an already-suffixed stem. Fail closed rather than
      // overwrite a note that a different node's index link already addresses.
      if (takenPaths.has(path)) {
        throw new Error(
          'graph.json for project ' + slug
          + ' produced a colliding note filename that node identity cannot separate; refusing to overwrite notes.',
        );
      }
      takenPaths.add(path);
      stems.set(id, { category, stem });
    }
  }
  return stems;
}

/**
 * Bounded inline text for every generated Markdown field.
 *
 * Notes are generated evidence, never a sink for raw producer strings. A label,
 * property, or relation carrying newlines and Markdown syntax would otherwise
 * forge headings, open injected sections, and emit wiki links the resolver never
 * produced — all inside a document an operator reads as Nous output.
 *
 * Line breaks collapse to spaces so a value can never escape its own bullet;
 * wiki/Markdown delimiters are neutralized deterministically; and the result is
 * capped so one oversized scalar cannot dominate the note.
 */
function noteInlineText(value: string, max: number = NOTE_MAX_INLINE_CHARS): string {
  const flattened = value
    .normalize('NFC')
    // Line and paragraph separators break Markdown blocks just like \n does.
    .replace(new RegExp('[\\r\\n\\u2028\\u2029]+', 'g'), ' ')
    .replace(NOTE_CONTROL_CHARS_RE, ' ')
    // Wiki-link and table delimiters. This neutralizes the constructs these notes
    // actually emit — `[[target|label]]` links and `|` cells — not Markdown at
    // large: emphasis, autolinks, and HTML are left to render as written.
    .replace(/[[\]|]/g, '_')
    // `#` is the generator's heading marker. Once newlines are flattened a value
    // sits on a line the generator opened, so a `#` it carries would still read
    // as part of that heading.
    .replace(/#/g, '＃')
    // Backticks would open a code span that swallows the rest of the line.
    .replace(/`/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (flattened.length <= max) return flattened;
  // Truncation is visible rather than silent: the reader can tell evidence was cut.
  return flattened.slice(0, Math.max(1, max - 1)) + '…';
}

/**
 * Leading `#`, `-`, `>` and friends turn a value into a heading, list item, or
 * quote when it starts a line. Property values are emitted mid-line, but a key is
 * not, so anything that could open a block is neutralized at the front.
 */
function noteInlineLeading(value: string, max: number = NOTE_MAX_INLINE_CHARS): string {
  return noteInlineText(value, max).replace(/^[#>\-+*=\d.)\s]+/, (m) => '_'.repeat(Math.min(m.length, 4)));
}

/**
 * Relation shown in a note's Related list. `relation` is the current (0.17)
 * producer's typed edge; `kind`/`label`/`type` are legacy 0.8.x names kept so
 * graphs already on disk still read. Bounded scalars only — an object or array
 * would otherwise reach the note as `[object Object]`.
 */
function noteRelationLabel(link: Record<string, unknown>): string {
  return viewScalar(link.relation, VIEW_MAX_KIND_CHARS)
    ?? viewScalar(link.kind, VIEW_MAX_KIND_CHARS)
    ?? viewScalar(link.label, VIEW_MAX_KIND_CHARS)
    ?? viewScalar(link.type, VIEW_MAX_KIND_CHARS)
    ?? 'related';
}

/** Link endpoint as a comparable node identity; anything else is not an endpoint. */
function noteEndpoint(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Bounded string field read shared with the MCP summaries. */
function nodeStringField(node: Record<string, unknown>, key: string): string | undefined {
  const v = node[key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/**
 * Write seam. Production always writes real bytes; a test supplies its own
 * implementation to prove that a failure part way through the tree rolls back to
 * exactly the state it started in.
 */
export interface GraphifyNotesOptions {
  /**
   * `exclusive` is set for a target the preflight proved absent. The default
   * implementation then creates it with the `wx` flag, so if anything appeared on
   * that path between preflight and write the write fails instead of clobbering
   * it. A replaced generator-owned file is written without the flag.
   */
  writeFile?: (path: string, data: string, exclusive: boolean) => void;
}

export function generateGraphifyNotes(
  nousRoot: string,
  projectSlug: string,
  options: GraphifyNotesOptions = {},
): GraphifyNotesResult {
  const writeFile = options.writeFile
    ?? ((path: string, data: string, exclusive: boolean) =>
      writeFileSync(path, data, exclusive ? { encoding: 'utf8', flag: 'wx' } : { encoding: 'utf8' }));
  const slug = normalizeProjectSlug(projectSlug);
  const outDir = graphifyOutputDir(nousRoot, slug);
  const graphPath = join(outDir, 'graph.json');
  const reportPath = join(outDir, 'GRAPH_REPORT.md');
  const notesDir = join(nousRoot, 'projects', slug, 'graphify-notes');

  if (!existsSync(graphPath)) {
    throw new Error('graph.json not found for project ' + slug + '. Build Graphify first.');
  }

  let parsedGraph: unknown;
  try {
    parsedGraph = JSON.parse(readFileSync(graphPath, 'utf8'));
  } catch {
    throw new Error('graph.json for project ' + slug + ' is malformed JSON; refusing to generate notes.');
  }
  // A graph that is not an object — or whose `nodes`/`links` are present but not
  // arrays — is malformed. Without this the reads below yield `undefined`, a
  // malformed graph masquerades as an empty one, and a truthful-looking empty
  // notes tree gets published from unusable input.
  if (!parsedGraph || typeof parsedGraph !== 'object' || Array.isArray(parsedGraph)) {
    throw new Error('graph.json for project ' + slug + ' is malformed; refusing to generate notes.');
  }
  const graph = parsedGraph as {
    nodes?: Array<Record<string, unknown>>;
    links?: Array<Record<string, unknown>>;
  };
  for (const [field, value] of [['nodes', graph.nodes], ['links', graph.links]] as const) {
    if (value !== undefined && !Array.isArray(value)) {
      throw new Error(
        'graph.json for project ' + slug + ' has a malformed `' + field + '` collection;'
        + ' refusing to generate notes.',
      );
    }
  }
  const reportStr = existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : '';

  // Nothing below touches the filesystem. Parsing, validation, filename
  // resolution and Markdown rendering all complete first, so a graph that is
  // refused leaves no directory, no partial tree, and no index behind — "fail
  // closed" means no visible effect, not a half-built one.
  const files: string[] = [];
  const counts = { modules: 0, routes: 0, components: 0, services: 0, callflows: 0 };

  const byType: Record<string, GraphifyNoteNode[]> = {
    module: [], route: [], component: [], service: [], callflow: [], other: [],
  };
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
  const links = Array.isArray(graph.links) ? graph.links : [];

  // A non-object entry would reach `Object.entries(null)` and surface a raw
  // TypeError naming an internal field. The graph is refused with a stable
  // bounded message instead, before any of it is trusted.
  for (const node of nodes) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      throw new Error('graph.json for project ' + slug + ' has a malformed node entry; refusing to generate notes.');
    }
  }
  for (const link of links) {
    if (!link || typeof link !== 'object' || Array.isArray(link)) {
      throw new Error('graph.json for project ' + slug + ' has a malformed link entry; refusing to generate notes.');
    }
  }

  // Stable identity is what every note filename and every Related link is
  // addressed by. A repeated id makes two different nodes indistinguishable at
  // that address, so the count is taken over the whole graph before any note is
  // written rather than discovered halfway through the write.
  const identityCounts = new Map<string, number>();
  for (const node of nodes) {
    const id = nodeStringField(node, 'id');
    if (id) identityCounts.set(id, (identityCounts.get(id) ?? 0) + 1);
  }

  for (const node of nodes) {
    const entry: Record<string, string> = {};
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'string') entry[k] = v;
    }
    // Same producer precedence the read boundary uses (summarizeNode /
    // graphifyViewDto): `node_type` is the specific ontology type and outranks
    // `file_type`, the coarse corpus classification; `kind`/`type`/`group` are
    // legacy 0.8.x names kept so graphs already on disk still classify. Without
    // the producer names, every current node falls into `other` and the notes
    // tree comes back empty with all-zero counts.
    const kind = (nodeStringField(node, 'node_type')
      || nodeStringField(node, 'file_type')
      || nodeStringField(node, 'kind')
      || nodeStringField(node, 'type')
      || nodeStringField(node, 'group')
      || 'other').toLowerCase();
    let category = 'other';
    if (kind.includes('module') || kind.includes('page')) category = 'module';
    else if (kind.includes('route') || kind.includes('endpoint') || kind.includes('api')) category = 'route';
    else if (kind.includes('component') || kind.includes('ui') || kind.includes('view')) category = 'component';
    else if (kind.includes('service') || kind.includes('provider') || kind.includes('middleware')) category = 'service';
    else if (kind.includes('callflow') || kind.includes('flow') || kind.includes('sequence')) category = 'callflow';

    const id = nodeStringField(node, 'id');
    if (category === 'other') {
      // No note is written for these, so an absent id costs nothing; they are
      // kept only so the graph summary still counts them.
      byType.other.push({ id: id ?? '', entry });
      continue;
    }
    // A note-bearing node without a usable identity has no address a filename or
    // a Related link could be derived from; inventing one (position, counter,
    // label alone) would be authority Nous does not have.
    if (!id) {
      throw new Error(
        'graph.json for project ' + slug
        + ' has a classified node without a stable id; refusing to invent a note identity.',
      );
    }
    if ((identityCounts.get(id) ?? 0) > 1) {
      throw new Error(
        'graph.json for project ' + slug
        + ' reuses one stable node id for several nodes; refusing to write ambiguous notes.',
      );
    }
    byType[category].push({ id, entry });
  }

  // Node properties by identity, so a note body can be rendered at write time
  // from its id alone rather than carried around already rendered.
  const entryById = new Map<string, Record<string, string>>();
  for (const [category, entries] of Object.entries(byType)) {
    if (category === 'other') continue;
    for (const { id, entry } of entries) entryById.set(id, entry);
  }

  // One filename per classified node, derived from identity rather than from
  // arrival order, then a deterministic order so the same graph produces the same
  // index and the same `files` list however the producer ordered its nodes.
  const stems = resolveNoteStems(slug, byType);
  for (const [category, entries] of Object.entries(byType)) {
    if (category === 'other') continue;
    entries.sort((a, b) => {
      const left = stems.get(a.id)?.stem ?? '';
      const right = stems.get(b.id)?.stem ?? '';
      return left < right ? -1 : left > right ? 1 : 0;
    });
  }

  // Singular node category → the plural key `counts` reports. Without this the
  // increment below targets a key that does not exist on `counts`, so every
  // reported count stays 0 no matter how many notes were actually written.
  const COUNT_KEY: Record<string, keyof typeof counts> = {
    module: 'modules',
    route: 'routes',
    component: 'components',
    service: 'services',
    callflow: 'callflows',
  };

  /**
   * The plan carries note identity only — never rendered bytes. Holding every
   * note body in memory would scale the whole notes tree into the heap at once
   * for a large graph; each body is rendered on demand as its file is written,
   * while validation and conflict preflight still complete before any mutation.
   */
  const planned: Array<{ relPath: string; nodeId: string; category: string; stem: string }> = [];

  function renderNote(nodeId: string): string {
      const entry = entryById.get(nodeId) as Record<string, string>;
      const displayLabel = entry.label || entry.id || entry.path || 'unnamed';
      // Every value below is producer-supplied, so every value below is escaped
      // and bounded. Only the `#`/`##` headers here belong to the generator.
      let md = `# ${noteInlineLeading(displayLabel)}\n\n`;
      md += `_generated evidence — not canonical truth_\n\n## Properties\n\n`;
      const properties = Object.entries(entry).slice(0, NOTE_MAX_PROPERTIES);
      for (const [k, v] of properties) {
        md += `- **${noteInlineText(k, 80)}**: ${noteInlineText(v)}\n`;
      }
      if (Object.keys(entry).length > properties.length) {
        md += `- _${Object.keys(entry).length - properties.length} further properties omitted (bounded evidence)_\n`;
      }
      const related = links.filter((l) => {
        const source = noteEndpoint(l.source);
        const target = noteEndpoint(l.target);
        return source === nodeId || target === nodeId;
      });
      const rendered: string[] = [];
      for (const l of related.slice(0, NOTE_MAX_RELATED)) {
        const other = noteEndpoint(l.source) === nodeId ? noteEndpoint(l.target) : noteEndpoint(l.source);
        const relation = noteInlineText(noteRelationLabel(l), VIEW_MAX_KIND_CHARS);
        // The other end must resolve through the same resolver that named its
        // note, or the link would address a file that does not exist. An
        // unclassified or unknown neighbour is reported as plain text instead of
        // a link that looks navigable and is not.
        const otherStem = other ? stems.get(other) : undefined;
        if (otherStem) {
          rendered.push(`- [[${otherStem.category}/${otherStem.stem}|${noteInlineText(other as string)}]] (${relation})`);
        } else if (other) {
          rendered.push(`- ${noteInlineText(other)} (${relation}) — no note (unclassified node)`);
        }
      }
      if (related.length > NOTE_MAX_RELATED) {
        rendered.push(`- _${related.length - NOTE_MAX_RELATED} further relations omitted (bounded evidence)_`);
      }
      if (rendered.length > 0) {
        md += `\n## Related\n\n${rendered.join('\n')}\n`;
      }
      return md;
  }

  function planNodeDir(category: string, entries: GraphifyNoteNode[]): void {
    for (const { id: nodeId } of entries) {
      const resolved = stems.get(nodeId);
      if (!resolved) continue;
      planned.push({ relPath: join(category, `${resolved.stem}.md`), nodeId, category, stem: resolved.stem });
      const countKey = COUNT_KEY[category];
      if (countKey) counts[countKey] += 1;
    }
  }

  let indexMd = `# ${slug} — Graphify Notes\n\n`;
  indexMd += `_generated evidence-tier notes — not canonical truth_\n\n`;
  indexMd += `## Graph Summary\n\n`;
  indexMd += `- **Nodes**: ${nodes.length}\n- **Edges**: ${links.length}\n\n`;

  if (reportStr) {
    // The report is producer output too. It is quoted line by line and bounded,
    // so its own headings cannot merge into the index's structure.
    const excerpt = reportStr
      .split('\n')
      .slice(0, NOTE_MAX_REPORT_LINES)
      .map((line) => `> ${noteInlineText(line, NOTE_MAX_INLINE_CHARS)}`)
      .join('\n')
      .slice(0, NOTE_MAX_REPORT_CHARS);
    indexMd += `## Graph Report\n\n${excerpt}\n\n`;
  }

  // `counts` is keyed in the plural, `byType` in the singular. Indexing one with
  // the other's key yields undefined and throws on iteration, so the pairing is
  // explicit rather than derived from a single list of names.
  const categories: Array<{ heading: string; nodeType: keyof typeof byType }> = [
    { heading: 'Modules', nodeType: 'module' },
    { heading: 'Routes', nodeType: 'route' },
    { heading: 'Components', nodeType: 'component' },
    { heading: 'Services', nodeType: 'service' },
    { heading: 'Callflows', nodeType: 'callflow' },
  ];
  // Notes are rendered before the index so the index can only name notes that
  // were actually planned.
  for (const [category, entries] of Object.entries(byType)) {
    if (category !== 'other') planNodeDir(category, entries);
  }

  for (const { heading, nodeType } of categories) {
    indexMd += `## ${heading}\n\n`;
    for (const { id, entry } of byType[nodeType]) {
      const resolved = stems.get(id);
      if (!resolved) continue;
      const lbl = entry.label || entry.id || 'unknown';
      // Links must address the file writeNodeDir actually creates: the singular
      // node category directory, and the resolver's stem rather than a second,
      // independently sanitized spelling of the label.
      indexMd += `- [[${resolved.category}/${resolved.stem}|${noteInlineText(lbl)}]]\n`;
    }
  }

  // Every planned target, index last.
  const targets = [...planned.map((p) => ({ dir: p.category, name: `${p.stem}.md` })),
    { dir: '', name: 'index.md' }];

  // Preflight: a planned path may be occupied only by a file this generator can
  // prove it wrote.
  //
  // Regeneration is the normal case, so refusing every occupied path would break
  // rebuilds. Ownership is proven in-band from the provenance line this function
  // stamps into every file it writes — never assumed from the path's location.
  // Anything else on a target path is content of unknown provenance: overwriting
  // it destroys it, and the rollback after a later failure would then delete the
  // original outright, so it is refused.
  //
  // The check enumerates real directory entries and compares on the same canonical
  // key the resolver names by. `existsSync` asks about one exact spelling, so on a
  // case-sensitive host it answers "absent" for `APP.md` when the target is
  // `app.md` — and then the write destroys `APP.md` on any case-insensitive host.
  // A differently-spelled owned file is also refused: replacing it would leave a
  // second file the index does not name.
  // Link check first: every component from the project root down to each target.
  // A link anywhere on the path redirects the write, so this precedes ownership.
  noteAssertNotLink(slug, notesDir, 'the notes directory');
  const replaceablePaths = new Set<string>();
  for (const dir of new Set(targets.map((t) => t.dir))) {
    const absDir = dir ? join(notesDir, dir) : notesDir;
    if (dir) noteAssertNotLink(slug, absDir, 'category directory ' + dir);
    for (const target of targets.filter((t) => t.dir === dir)) {
      noteAssertNotLink(slug, join(absDir, target.name), (dir ? dir + '/' : '') + target.name);
    }
    if (!existsSync(absDir)) continue;
    const existing = new Map<string, string>();
    for (const entry of readdirSync(absDir)) existing.set(noteCanonicalKey(entry), entry);
    for (const target of targets.filter((t) => t.dir === dir)) {
      const found = existing.get(noteCanonicalKey(target.name));
      if (found === undefined) continue;
      const foundPath = join(absDir, found);
      if (found === target.name && noteIsGeneratorOwned(foundPath)) {
        replaceablePaths.add(foundPath);
        continue;
      }
      throw new Error(
        'graphify notes for project ' + slug + ' conflict with existing content at '
        + (dir ? dir + '/' : '') + found
        + '; refusing to overwrite files this run cannot prove it generated.',
      );
    }
  }

  // Publication order is the whole point: the index advertises links, so it is
  // written last, once every note it names is already on disk. A failure part way
  // through leaves notes without an index (an incomplete tree an operator can
  // rebuild) rather than an index whose links all dangle.
  //
  // Only paths this call is proven to have created are tracked, so rollback can
  // never reach pre-existing content.
  const createdFiles: string[] = [];
  const createdDirs: string[] = [];
  try {
    for (const dir of ['', ...new Set(planned.map((p) => p.category))]) {
      const absDir = dir ? join(notesDir, dir) : notesDir;
      // Recorded as created only when it genuinely did not exist beforehand; a
      // directory that already held unknown content is never a rollback candidate.
      if (!existsSync(absDir)) {
        mkdirSync(absDir, { recursive: true });
        createdDirs.push(absDir);
      }
    }
    for (const { relPath, nodeId } of planned) {
      const filePath = join(notesDir, relPath);
      // A replaced file existed before this run, so removing it on rollback would
      // destroy a previous generation this run did not create.
      const isNew = !replaceablePaths.has(filePath);
      // Rendered here, one note at a time, so only a single body is ever live.
      writeFile(filePath, renderNote(nodeId), isNew);
      if (isNew) createdFiles.push(filePath);
      files.push(relPath);
    }
    const indexPath = join(notesDir, 'index.md');
    const indexIsNew = !replaceablePaths.has(indexPath);
    writeFile(indexPath, indexMd, indexIsNew);
    if (indexIsNew) createdFiles.push(indexPath);
  } catch (err) {
    // Exact paths this run created, never a directory sweep over unknown content.
    for (const filePath of createdFiles) {
      try { rmSync(filePath, { force: true }); } catch { /* cleanup is best-effort */ }
    }
    // Innermost first, and only while genuinely empty: a directory that picked up
    // content this run did not write is left in place. `rmSync` with
    // `recursive: false` always raises EISDIR on a directory, so removal uses
    // `rmdirSync`, which refuses a non-empty directory by design.
    for (const dir of [...createdDirs].reverse()) {
      try {
        if (existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
      } catch { /* cleanup is best-effort */ }
    }
    throw err;
  }
  files.unshift('index.md');

  return {
    projectSlug: slug,
    notesDir,
    files,
    counts,
  };
}
