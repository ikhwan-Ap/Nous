/**
 * Display-only removal of terminal control sequences.
 *
 * The pane renders plain text, never an interpreted terminal: it does not
 * honour colours, cursor movement, or screen clears. But the CLI emits those
 * sequences regardless, and rendering them verbatim put literal `[?1004h` and
 * box-drawing rules in front of the user. Measured live from the packaged
 * desktop, so this is a correction, not a precaution.
 *
 * This never touches stored session state — it is applied at the render
 * boundary only, so what the host sent remains exactly what the store holds.
 */

// CSI: ESC [ , parameter/intermediate bytes, one final byte. Covers colour,
// cursor motion, erase, and the `?`-prefixed private modes.
const CSI = /\[[0-?]*[ -/]*[@-~]/g;
// OSC: ESC ] … terminated by BEL or by ST (ESC \). Window titles arrive here.
const OSC = /\][^]*(?:|\\)/g;
// Any remaining single-character escape (ESC ( B, ESC =, ESC >, …).
const LONE_ESC = /[@-Z\\-_]?/g;

/**
 * The same private-mode toggle, but arriving with the ESC byte already
 * stripped upstream — which is how `[?1004h` reached the pane.
 *
 * Deliberately narrow: `?` followed by digits (optionally `;`-separated) and
 * one of the mode-setting finals. It must not generalise to "bracketed text",
 * or it would eat `[INFO]`, `[1/4]`, and `[?]` — exactly the output a user
 * needs to read.
 */
const BARE_PRIVATE_MODE = /\[\?\d+(?:;\d+)*[hlsr]/g;

export function stripTerminalControls(text: string): string {
  return text
    .replace(OSC, '')
    .replace(CSI, '')
    .replace(BARE_PRIVATE_MODE, '')
    .replace(LONE_ESC, '');
}

/**
 * Lines the CLI writes about ITSELF, which are not the user's output.
 *
 * The splash block, the "Try ..." suggestion, the rules it draws around its
 * input, and its shortcut footer are the host getting itself running. Showing
 * them put a terminal in front of someone who asked for an answer. This is a
 * display filter over whole lines only: it drops chrome, never a fragment of a
 * real reply.
 */
const CHROME_LINE = [
  /[▐▛▜▝▘█▄▀]/, // the block-drawing splash
  /^[\s─━═_]+$/, // a horizontal rule and nothing else
  // The suggestion prompt, which the CLI writes glued to the end of the rule it
  // draws above its input, so it is not anchored to the start of the line.
  /❯\s*Try\s+"/,
  /\bfor shortcuts\b/, // the shortcut footer
  /\binstall gh for PR status\b/,
  /^⏸/, // mode banner
  /Transcript saving is off/,
];

/**
 * Prepares one output chunk for display: control sequences removed, the CLI's
 * own chrome dropped, real text untouched.
 *
 * Display-only. Nothing here changes what the store holds or what the host
 * sent, so the record of the session stays complete even though the surface
 * stays quiet.
 */
export function displayableOutput(text: string): string {
  return stripTerminalControls(text)
    .split('\n')
    .filter((line) => {
      // A rule glued to the front of real text is handled by the rule regex
      // only when the line is nothing but a rule; otherwise the text wins.
      const bare = line.replace(/[\s─━═]+/g, '');
      if (!bare) return false;
      return !CHROME_LINE.some((pattern) => pattern.test(line));
    })
    .join('\n');
}
