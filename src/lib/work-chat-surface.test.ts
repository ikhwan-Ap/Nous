/**
 * Work chat surface contract (product workspace).
 *
 * The approved mockup reshapes the work canvas into a chat-shaped surface:
 * a request line, one semantic activity log that owns the only scroll, tool
 * rows that state what ran and against what, and a composer that floats inset
 * over the log rather than sitting in a footer slab.
 *
 * Two boundaries survive the reshape unchanged:
 *   1. Nothing raw reaches the screen. Prompts, transcripts, stdout/stderr and
 *      source bodies are not rendered — only bounded, projected labels.
 *   2. Nothing implies authority the backend refuses. The composer is disabled
 *      and says so without promising a future unlock, and the removed
 *      screenshot endpoint stays removed.
 *
 * Source-text assertions in the established convention (node:test +
 * readFileSync), because the repo runner has no DOM library.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { describe } from 'node:test';
import { HOST_NOT_CONNECTED, describeComposer } from './work-canvas';

const root = process.cwd();
const readSrc = (...parts: string[]) => readFileSync(join(root, 'src', ...parts), 'utf8');

const workCanvas = () => readSrc('pages', 'WorkPage.tsx');
/**
 * The module that now OWNS the lifecycle read.
 *
 * The work column became shell chrome, so the read moved to one shared hook
 * that the column and this canvas both consume. The rules about that read —
 * project-scoped cache key, bounded limit — did not move: they are asserted
 * against whichever module issues the request, which is this one.
 */
const workRead = () => readSrc('lib', 'use-lifecycle-work.ts');

describe('one semantic activity log owns the canvas scroll', () => {
  test('the log is a labelled live region, not an anonymous div', () => {
    const source = workCanvas();
    assert.match(source, /role="log"/, 'the activity stream is a log landmark');
    assert.match(source, /aria-label="Work activity"/);
    assert.match(source, /aria-live="polite"/, 'appended steps must be announced');
  });

  test('exactly one scroll region exists inside the canvas', () => {
    // RED: a footer slab plus a scrolling list produced two nested scroll
    // owners, so the composer and the log fought over the wheel.
    const scrollers = workCanvas().match(/overflow-y-auto/g) ?? [];
    assert.equal(scrollers.length, 1, `the log is the sole scroll owner, found ${scrollers.length}`);
  });

  test('the canvas itself does not scroll behind the log', () => {
    assert.doesNotMatch(workCanvas(), /className="[^"]*\boverflow-auto\b/,
      'a second scroll container would detach the composer from the log');
  });
});

describe('the composer is pinned inset, not a footer slab', () => {
  test('it floats over the log rather than consuming layout height', () => {
    // RED: `mt-auto` in flow pushed the log up and produced a grey slab that
    // the design review rejected.
    const source = workCanvas();
    assert.match(source, /absolute[^"]*bottom-/, 'the composer is positioned over the log');
    assert.doesNotMatch(source, /mt-auto[^"]*pb-8/, 'the footer slab is gone');
  });

  test('the log reserves room so the last step is never hidden under it', () => {
    assert.match(workCanvas(), /pb-\[(?:9|1\d)\d(?:px)?\]|pb-2[4-9]|pb-3\d/,
      'the scroll padding must clear the floating composer');
  });

  test('the composer never captures pointer events outside its own control', () => {
    const source = workCanvas();
    assert.match(source, /pointer-events-none/, 'the overlay lane must not eat clicks on the log');
    assert.match(source, /pointer-events-auto/, 'the control itself stays interactive');
  });
});

describe('a log line states what happened, from carried fields only', () => {
  test('the surface renders the projected step fields', () => {
    const source = workCanvas();
    assert.match(source, /step\.line/, 'the canvas draws the projected sentence');
    assert.match(source, /step\.detail/, 'the machine detail sits beside it');
  });

  test('the line comes from the tested projection, not from raw payload text', () => {
    assert.match(workCanvas(), /describeLifecycleWorkStep/,
      'the sentence comes from the bounded projection');
  });

  test('no duration or state is invented beyond what the projection measured', () => {
    // The recent-work DTO carries a duration only when the service measured
    // one, and describeWorkDuration already refuses anything unmeasured. The
    // canvas must not compute its own timing on top of that.
    const source = workCanvas();
    for (const invented of ['durationMs', 'elapsedMs', 'Date.now() -', 'performance.now']) {
      assert.equal(source.includes(invented), false, `${invented} would invent timing the DTO never carried`);
    }
  });
});

describe('the log belongs to one selection and does not re-announce another’s history', () => {
  test('the log remounts per selection instead of swapping content in place', () => {
    // RED: switching work replaced every child of a live region that persisted
    // across the change, so a screen reader announced the whole replaced
    // history as if it had just happened.
    const source = workCanvas();
    assert.match(source, /<Timeline[^>]*\bkey=\{[^}]*\}/s,
      'the timeline must be keyed so React remounts it');
    assert.match(source, /key=\{selected\.id\}/,
      'the key must be the selected work identity');
  });

  test('the lifecycle read stays scoped to the project it renders', () => {
    assert.match(workRead(), /queryKey:\s*\[['"]lifecycle-work['"],\s*activeProject\]/,
      'a remount must not widen the cache key across projects');
    // And the canvas must not have kept a second read of its own: two readers
    // means two parse results and a column that can disagree with the canvas
    // standing beside it.
    // Matched on the REQUEST, not on prose: the canvas header still names the
    // contract it renders, and documenting a route is not issuing it.
    assert.doesNotMatch(workCanvas(), /queryKey:\s*\[['"]lifecycle-work['"]/,
      'the canvas consumes the shared read; it must not issue its own');
  });
});

describe('remote text wraps instead of widening the canvas', () => {
  test('the activity sentence breaks an unbroken remote string', () => {
    // RED: a bounded-but-unbroken 200-char message (a URL, a digest, a minified
    // line) overflowed the log by ~370px at both supported widths, because a
    // character bound is not a layout bound.
    const source = workCanvas();
    // The element that renders the sentence, whatever order its classes are in.
    const line = source.match(/className="[^"]*"(?=[^<]*\{step\.line\})/)?.[0] ?? '';
    assert.match(line, /break-words|break-all|overflow-wrap/,
      'the sentence must wrap mid-token when the remote text has no spaces');
  });

  test('the timeline row cannot be widened by its content', () => {
    // The growing column is a flex child: without an explicit min-width it
    // refuses to shrink below its content and pushes the canvas sideways.
    // Bind the assertion to the element that actually WRAPS the step body —
    // its direct parent — rather than to whichever `min-w-0` happens to sit
    // nearest in the source, which would also match decorative siblings.
    const source = workCanvas();
    const stepBody = source.match(
      /<span className="([^"]*)">\s*(?:\{\/\*[\s\S]*?\*\/\}\s*)?<span className="[^"]*"[^>]*>\{step\.line\}/,
    )?.[1] ?? '';
    assert.match(stepBody, /\bmin-w-0\b/, 'the column holding the step must be allowed to shrink');
    assert.match(stepBody, /\bflex-1\b/, 'it is the growing column');
  });

  test('an evidence pointer truncates rather than wrapping to many lines', () => {
    // Bind to the element that renders the uri itself. A file-wide search for
    // "truncate" would pass on an unrelated element.
    const source = workCanvas();
    const uri = source.match(/className="([^"]*)"(?=[^<]*\{pointer\.uri\})/)?.[1] ?? '';
    assert.match(uri, /\btruncate\b/, 'a pointer is one line, elided');
    assert.match(uri, /\bmin-w-0\b/, 'a truncating flex child needs a min-width of zero to elide');
  });
});

describe('the surface renders the ordered window, not the raw payload', () => {
  test('the canvas orders through the projection rather than slicing itself', () => {
    // RED: the canvas sliced a DESC payload itself, which both rendered
    // newest-first and made the bound the canvas's business.
    const source = workCanvas();
    assert.match(source, /orderLifecycleWorkForLog/, 'ordering and bounding belong to the projection');
    assert.doesNotMatch(source, /\.slice\(0,\s*LIFECYCLE_WORK_MAX_ENTRIES\)/,
      'the canvas must not re-implement the bound');
  });

  test('the request still asks for no more than the rendered bound', () => {
    assert.match(workRead(), /limit=\$\{LIFECYCLE_WORK_MAX_ENTRIES\}/);
  });
});

describe('the log shows the latest activity without yanking the reader', () => {
  test('the canvas anchors through the projection, not ad-hoc scroll math', () => {
    // RED: the log rendered oldest → newest with no scroll management at all,
    // so it opened on ancient history and never revealed appended activity.
    const source = workCanvas();
    assert.match(source, /describeLogAnchor/, 'the decision belongs to the tested projection');
    assert.match(source, /isNearBottom/, 'pinning is measured, not assumed');
  });

  test('it scrolls by assigning scrollTop rather than hijacking focus', () => {
    // scrollIntoView moves focus context and can scroll ancestor panes; the
    // log must move only its own viewport.
    const source = workCanvas();
    assert.match(source, /scrollTop\s*=/, 'the log sets its own scroll offset');
    assert.doesNotMatch(source, /scrollIntoView/, 'never scroll the shell to reach a log row');
  });

  test('the pin is remeasured on scroll so reading upward unpins', () => {
    assert.match(workCanvas(), /onScroll=\{/, 'the log tracks the operator’s position');
  });

  test('the effect reacts to appended activity and selection identity', () => {
    // Both inputs must be in the dependency list or the anchor decision is
    // made from stale values.
    const source = workCanvas();
    const deps = source.match(/\}, \[[^\]]*\]\);/g)?.join('\n') ?? '';
    assert.match(deps, /anchorKey/, 'a selection change must re-anchor');
    assert.match(deps, /ordered\.length|latestId/, 'an append must be observed');
  });

  test('the ref is attached to the scrolling log element itself', () => {
    const source = workCanvas();
    const logTag = source.match(/<ol[\s\S]*?>/)?.[0] ?? '';
    assert.match(logTag, /ref=\{/, 'the anchor needs the element that actually scrolls');
    assert.match(logTag, /role="log"/, 'and that element is the log');
  });
});

describe('safety claims in comments match what the contract guarantees', () => {
  test('no comment claims the tool target is intrinsically a path', () => {
    // toolInputSummary is a producer-supplied summary string, bounded and
    // redacted by whoever emitted it. It is not structurally a file path, and
    // claiming so would overstate what the frontend can rely on.
    const source = workCanvas() + readSrc('lib', 'work-canvas.ts');
    const comments = source.match(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g)?.join('\n') ?? '';
    for (const overclaim of [
      /target is (?:always |necessarily )?a (?:file )?path/i,
      /guaranteed to be a path/i,
      /safe because it is a path/i,
    ]) {
      assert.doesNotMatch(comments, overclaim, 'do not claim path semantics the DTO does not promise');
    }
  });
});

describe('nothing raw reaches the screen', () => {
  test('no prompt, transcript, stdout, stderr or source body is rendered', () => {
    const source = workCanvas();
    for (const raw of [
      'toolOutputSummary',
      'outerHtml',
      'textContent',
      'stdout',
      'stderr',
      'transcript',
      'prompt',
      'dangerouslySetInnerHTML',
    ]) {
      assert.equal(source.includes(raw), false, `${raw} must never be projected onto the canvas`);
    }
  });

  test('the removed screenshot and evidence-file endpoints stay removed', () => {
    const source = workCanvas();
    for (const gone of ['/api/browser/screenshot', '/api/browser/evidence']) {
      assert.equal(source.includes(gone), false, `${gone} returns 410; the canvas must not call it`);
    }
  });

  test('the chat surface stays read-only while Browser owns one bounded digest read', () => {
    const source = workCanvas();
    const verbs = source.match(/method:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/gi) ?? [];
    assert.ok(verbs.length <= 1, 'at most one mutation-shaped request belongs to this canvas');
    assert.equal(verbs.every((verb) => /post/i.test(verb)), true,
      'only Browser text capture may use a mutation-shaped method');
    // Bind the route only when a mutation exists. Unconditionally demanding
    // /api/browser/read would make a safety test insist the capture return if
    // Browser were ever removed — the forbidden routes below stay absolute.
    if (verbs.length === 1) {
      assert.match(source, /\/api\/browser\/read/);
    }
    for (const forbidden of ['/api/browser/screenshot', '/api/browser/evidence', '/api/host-control']) {
      assert.equal(source.includes(forbidden), false, `${forbidden} must not be called from this surface`);
    }
  });
});

describe('disabled copy is truthful and promises nothing', () => {
  test('the composer states the boundary without pledging an unlock', () => {
    const source = workCanvas();
    assert.match(source, /composer\.hint/, 'the copy comes from the model, not a literal');
    for (const promise of [
      'will unlock',
      'unlocks',
      'once connected',
      'coming soon',
      'not yet available',
      'for now',
    ]) {
      assert.equal(source.toLowerCase().includes(promise), false,
        `"${promise}" promises a future the contract does not guarantee`);
    }
  });

  test('the model hint itself makes no forward-looking promise', () => {
    assert.doesNotMatch(HOST_NOT_CONNECTED, /will|soon|yet|once/i);
    // The draft is always writable; what is refused is delivery, and that
    // refusal is the single sentence above.
    assert.equal(describeComposer().canSend, false);
    assert.equal(describeComposer({ draft: 'x' }).refusal, HOST_NOT_CONNECTED);
  });

  test('the disabled control is announced, not merely greyed', () => {
    const source = workCanvas();
    assert.match(source, /disabled/);
    assert.match(source, /aria-describedby="work-composer-hint"/,
      'the reason must be reachable by a screen reader');
  });
});

describe('the header mode slot is consumed, not redesigned', () => {
  test('the canvas takes shell state through the existing outlet props', () => {
    const source = workCanvas();
    assert.match(source, /useOutletContext/, 'shell state arrives through the existing seam');
    // Details and Focus are shell state the canvas both shows and changes.
    assert.match(source, /details/, 'the Details control reads shell state');
    assert.match(source, /onToggleFocus/, 'the Focus control changes shell state');
    assert.doesNotMatch(source, /from '@\/components\/layout\/(?:Header|Sidebar)'/,
      'the canvas must not import or redesign shell chrome');
    // The work column is chrome now, so the canvas must not render a second
    // one. One marker on screen is what keeps the parity suite's width
    // measurement unambiguous.
    assert.doesNotMatch(source, /data-shell-work|<SessionPanel/,
      'the work column belongs to the shell; the canvas must not draw its own');
  });

  test('the canvas measures no viewport of its own', () => {
    // The bare word `resize` also matched the composer's `resize-none` class,
    // which is a CSS property, not a measurement. Matching the listener name
    // as a quoted string keeps the real rule and drops the false positive.
    assert.doesNotMatch(workCanvas(), /window\.(?:innerWidth|matchMedia)|['"]resize['"]/,
      'the shell owns width; a second measurement would disagree');
  });
});
