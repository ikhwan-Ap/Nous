import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import type { IncomingMessage } from 'node:http';
import { HttpError } from '../errors.js';
import { readJson } from '../json.js';

function request(body: string, contentType?: string): IncomingMessage {
  const stream = Readable.from([Buffer.from(body, 'utf8')]) as unknown as IncomingMessage;
  Object.defineProperty(stream, 'headers', {
    value: {
      'content-length': String(Buffer.byteLength(body)),
      ...(contentType === undefined ? {} : { 'content-type': contentType }),
    },
  });
  return stream;
}

async function assertHttpError(
  operation: Promise<unknown>,
  status: number,
  message: RegExp,
): Promise<void> {
  await assert.rejects(operation, (error: unknown) => {
    assert.ok(error instanceof HttpError);
    assert.equal(error.status, status);
    assert.match(error.message, message);
    return true;
  });
}

test('readJson preserves the bodyless request contract without Content-Type', async () => {
  assert.deepEqual(await readJson(request(''), 1024), {});
});

test('readJson refuses a non-empty body whose Content-Type is absent', async () => {
  await assertHttpError(
    readJson(request('{"ok":true}'), 1024),
    415,
    /expected application\/json/,
  );
});

test('readJson refuses a non-JSON Content-Type', async () => {
  for (const contentType of ['text/plain', 'application/jsonp', 'text/application/json']) {
    await assertHttpError(
      readJson(request('{"ok":true}', contentType), 1024),
      415,
      /expected application\/json/,
    );
  }
});

test('readJson accepts application/json with parameters', async () => {
  assert.deepEqual(
    await readJson(request('{"ok":true}', 'application/json; charset=utf-8'), 1024),
    { ok: true },
  );
});

test('server does not retain a divergent JSON parser', async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const source = readFileSync(join(import.meta.dirname, '..', '..', '..', 'server.ts'), 'utf8');
  assert.doesNotMatch(source, /async function readJson\(/);
  assert.doesNotMatch(source, /contentType\.includes\(['"]application\/json['"]\)/);
});
