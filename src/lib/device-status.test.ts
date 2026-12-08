import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDeviceStatusAnswerer,
  CURSOR_POSITION_REPLY,
  MAX_PENDING_ESCAPE_BYTES,
  MAX_REPLIES_PER_CHUNK,
} from './device-status';

const ESC = '';

test('the opening cursor-position query is answered', () => {
  // The measured ConPTY behaviour: the CLI emits ESC[6n and then writes
  // nothing at all — not even its banner — until something answers.
  const answerer = createDeviceStatusAnswerer();
  assert.deepEqual(answerer.consume(`${ESC}[6n`), [CURSOR_POSITION_REPLY]);
});

test('ordinary output produces no reply', () => {
  const answerer = createDeviceStatusAnswerer();
  assert.deepEqual(answerer.consume('hello world\n'), []);
  assert.deepEqual(answerer.consume('$ npm test'), []);
});

test('a query split across chunk boundaries is still answered', () => {
  // The PTY reader splits on byte counts, not on escape sequences. A query
  // straddling two frames is the normal case, not a corner case.
  const answerer = createDeviceStatusAnswerer();
  assert.deepEqual(answerer.consume(`banner${ESC}[`), []);
  assert.deepEqual(answerer.consume('6n'), [CURSOR_POSITION_REPLY]);
});

test('a query split one byte at a time is still answered exactly once', () => {
  const answerer = createDeviceStatusAnswerer();
  const replies: string[] = [];
  for (const char of `${ESC}[6n`) replies.push(...answerer.consume(char));
  assert.deepEqual(replies, [CURSOR_POSITION_REPLY]);
});

test('a query embedded in ordinary text is answered and leaves nothing pending', () => {
  const answerer = createDeviceStatusAnswerer();
  assert.deepEqual(answerer.consume(`before${ESC}[6nafter`), [CURSOR_POSITION_REPLY]);
  assert.equal(answerer.pendingBytes(), 0, 'a completed query leaves nothing pending');
});

test('a genuine prefix is retained, and only a genuine prefix', () => {
  // The exact carry state, not merely "at most the cap". This is what makes
  // the split-chunk case work, so it is asserted directly.
  const answerer = createDeviceStatusAnswerer();
  answerer.consume(`${ESC}[6`);
  assert.equal(answerer.pendingBytes(), 3, 'a completable prefix is held');

  const other = createDeviceStatusAnswerer();
  other.consume(`${ESC}[1`);
  assert.equal(other.pendingBytes(), 0, 'a dead prefix is abandoned at once');
});

test('a retained prefix that is then invalidated produces no reply', () => {
  const answerer = createDeviceStatusAnswerer();
  answerer.consume(`${ESC}[6`);
  assert.deepEqual(answerer.consume('m'), [], 'ESC[6m is not a cursor query');
  assert.equal(answerer.pendingBytes(), 0);
});

test('a query adjacent to the CSI sequences a real CLI emits is answered', () => {
  // What ConPTY actually delivers: hide-cursor, clear, then the query.
  const answerer = createDeviceStatusAnswerer();
  assert.deepEqual(
    answerer.consume(`${ESC}[?25l${ESC}[2J${ESC}[6n`),
    [CURSOR_POSITION_REPLY],
  );
});

test('a chunk split in the middle of a second query answers both', () => {
  const answerer = createDeviceStatusAnswerer();
  assert.deepEqual(answerer.consume(`${ESC}[6n${ESC}[`), [CURSOR_POSITION_REPLY]);
  assert.deepEqual(answerer.consume('6n'), [CURSOR_POSITION_REPLY]);
});

test('a later query is still answered after a large ordinary chunk', () => {
  // A CLI re-queries on resize, long after startup.
  const answerer = createDeviceStatusAnswerer();
  answerer.consume(`${ESC}[6n`);
  answerer.consume('output '.repeat(5000));
  assert.deepEqual(answerer.consume(`${ESC}[6n`), [CURSOR_POSITION_REPLY]);
});

test('an earlier dead prefix does not shadow a later live one', () => {
  // Why the carry takes the LAST escape: the earlier one cannot complete once
  // another escape follows it.
  const answerer = createDeviceStatusAnswerer();
  answerer.consume(`${ESC}[6${ESC}[`);
  assert.deepEqual(answerer.consume('6n'), [CURSOR_POSITION_REPLY]);
});

test('a flood of queries is answered a bounded number of times', () => {
  // Output is not trusted input. Each reply becomes a write into the CLI's
  // stdin, so a log full of query bytes must not become unbounded writes.
  const answerer = createDeviceStatusAnswerer();
  const replies = answerer.consume(`${ESC}[6n`.repeat(50_000));
  assert.equal(replies.length, MAX_REPLIES_PER_CHUNK);
  assert.equal(answerer.pendingBytes(), 0, 'the scan still ends past the last query');
});

test('repeated queries are each answered', () => {
  const answerer = createDeviceStatusAnswerer();
  assert.deepEqual(
    answerer.consume(`${ESC}[6n${ESC}[6n`),
    [CURSOR_POSITION_REPLY, CURSOR_POSITION_REPLY],
  );
});

test('sequences that merely resemble the query are not answered', () => {
  // Exactness matters: answering a sequence the CLI did not ask about writes
  // unsolicited bytes into its stdin, which is input the user never typed.
  const answerer = createDeviceStatusAnswerer();
  for (const near of [`${ESC}[16n`, `${ESC}[?6n`, `${ESC}[6m`, `${ESC}[5n`, `${ESC}6n`, '[6n']) {
    assert.deepEqual(answerer.consume(near), [], `${JSON.stringify(near)} is not a cursor query`);
  }
});

test('a lone escape cannot make the carry buffer grow without bound', () => {
  // A CLI that emits ESC and then megabytes of text must not be able to make
  // the renderer retain all of it waiting for a terminator that never comes.
  const answerer = createDeviceStatusAnswerer();
  answerer.consume(ESC + 'x'.repeat(MAX_PENDING_ESCAPE_BYTES * 4));
  assert.ok(
    answerer.pendingBytes() <= MAX_PENDING_ESCAPE_BYTES,
    `pending grew to ${answerer.pendingBytes()}`,
  );
});

test('an abandoned partial query does not poison the next real one', () => {
  // After the buffer gives up on junk, a genuine query must still be seen.
  const answerer = createDeviceStatusAnswerer();
  answerer.consume(ESC + 'x'.repeat(MAX_PENDING_ESCAPE_BYTES * 2));
  assert.deepEqual(answerer.consume(`${ESC}[6n`), [CURSOR_POSITION_REPLY]);
});

test('the reply is a fixed answer, not a cursor model', () => {
  // The host does not track a cursor and this module does not pretend to.
  // The reply exists to unblock the handshake, nothing more.
  assert.equal(CURSOR_POSITION_REPLY, `${ESC}[1;1R`);
});
