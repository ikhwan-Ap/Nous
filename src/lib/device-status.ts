/**
 * Answers terminal device-status queries in the renderer.
 *
 * # Why this exists
 *
 * Measured on Windows/ConPTY: the CLI opens by emitting a cursor-position
 * query (`ESC [ 6 n`) and then writes *nothing* — not even its banner — until
 * the terminal answers. An unanswered query leaves a permanently blank pane
 * that is indistinguishable from a hung launch, which is the worst failure
 * mode available here: the user sees nothing and cannot tell why.
 *
 * The contract (NOUS_TAURI_HOST_ADAPTER_V1.md, "Renderer obligation: terminal
 * queries") assigns answering to the renderer, not the host. The host
 * deliberately does not parse escape sequences, so it could not answer without
 * becoming a terminal emulator — and a host that interpreted terminal bytes
 * would be one step from letting terminal text drive lifecycle state.
 *
 * # What this is not
 *
 * This is not a terminal emulator and does not model a cursor. It recognises
 * one exact query and returns one fixed reply, which is enough to unblock the
 * handshake. Recognition is exact on purpose: replying to a sequence the CLI
 * did not ask about would write unsolicited bytes into its stdin — input the
 * user never typed.
 */

/** The one query this answers: Device Status Report, cursor position. */
const CURSOR_POSITION_QUERY = '[6n';

/**
 * The fixed reply: row 1, column 1.
 *
 * A real terminal reports where its cursor actually is. This pane does not
 * track one, so `1;1` — top-left, where a fresh pane starts — is the least
 * invented answer available.
 *
 * KNOWN CONSEQUENCE, not yet resolved: CPR is also used to *measure* a
 * terminal. A CLI can write `ESC[999C` (move far right), then query, and read
 * the reported column back as the terminal width. A constant `1;1` answers
 * "one column wide", which can drive such a CLI into pathological wrapping.
 * That is a different failure from the blank pane this module prevents, and a
 * lesser one, but it is real. Resolving it needs the pane's actual column
 * count, which means answering from a live layout rather than a constant —
 * deliberately out of scope while nothing writes these replies at all. If
 * garbled wrapping shows up once the writer seam exists, suspect this first.
 */
export const CURSOR_POSITION_REPLY = '[1;1R';

/**
 * Cap on replies produced from a single chunk.
 *
 * The queries answered here become writes into the CLI's stdin. Output is not
 * trusted input: a CLI that prints a log full of `ESC[6n` (or is fed one)
 * would otherwise turn one chunk into unbounded unsolicited writes. A genuine
 * handshake needs one reply; a burst past this cap is not a handshake.
 */
export const MAX_REPLIES_PER_CHUNK = 8;

/**
 * Cap on bytes held while waiting for an escape sequence to complete.
 *
 * A query can straddle chunk boundaries, so a partial tail must be retained.
 * But a CLI that emits a lone ESC and then megabytes of ordinary text must not
 * be able to make the renderer retain all of it waiting for a terminator that
 * never arrives. Well past the longest sequence recognised here, small enough
 * that abandoning the buffer costs nothing.
 */
export const MAX_PENDING_ESCAPE_BYTES = 64;

export interface DeviceStatusAnswerer {
  /**
   * Feed one chunk of terminal output. Returns the replies to write back, in
   * order — usually empty. Pure: this never writes anything itself.
   */
  consume(text: string): string[];
  /** Bytes currently held waiting for a sequence to complete. For tests. */
  pendingBytes(): number;
}

/**
 * Whether `tail` could still become a recognised query if more bytes arrive.
 *
 * Only a genuine prefix qualifies. `ESC[1` is a prefix of nothing this
 * recognises (the query is `ESC[6n`), so it is abandoned immediately rather
 * than held until the cap.
 */
function couldCompleteQuery(tail: string): boolean {
  return tail.length < CURSOR_POSITION_QUERY.length
    && CURSOR_POSITION_QUERY.startsWith(tail);
}

export function createDeviceStatusAnswerer(): DeviceStatusAnswerer {
  // Bytes from a previous chunk that may be the start of a query. The PTY
  // reader splits on byte counts, not on escape sequences, so a query
  // straddling two frames is the normal case rather than a corner case.
  let pending = '';

  return {
    consume(text: string): string[] {
      const replies: string[] = [];
      let buffer = pending + text;
      pending = '';

      // Scan by index rather than re-slicing: repeatedly slicing a large chunk
      // is quadratic, and output is attacker-shaped — a megabyte of queries
      // arrives as one string.
      let from = 0;
      for (;;) {
        const at = buffer.indexOf(CURSOR_POSITION_QUERY, from);
        if (at === -1) break;
        from = at + CURSOR_POSITION_QUERY.length;
        // Past the cap the scan continues, so `from` still lands past the last
        // query and the carry tail stays correct. It just stops answering.
        if (replies.length < MAX_REPLIES_PER_CHUNK) replies.push(CURSOR_POSITION_REPLY);
      }
      buffer = buffer.slice(from);

      // Retain only a tail that could still become a query, taken from the
      // unconsumed remainder. Anything else is ordinary output and is dropped:
      // this module answers queries, it does not carry display text, which the
      // reducer already retains.
      //
      // The LAST escape is the right one to keep. An earlier escape could only
      // still matter if every byte after it were part of a prefix — but a
      // later escape is itself such a byte, and the query contains no escape
      // after its first, so any earlier prefix is already dead. An earlier one
      // that genuinely completed was consumed by the loop above.
      const lastEscape = buffer.lastIndexOf('');
      if (lastEscape !== -1) {
        const tail = buffer.slice(lastEscape);
        if (couldCompleteQuery(tail) && tail.length <= MAX_PENDING_ESCAPE_BYTES) {
          pending = tail;
        }
      }
      return replies;
    },
    pendingBytes: () => pending.length,
  };
}
