// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
import { EventEmitter } from 'node:events';
import { createServer as createNetServer } from 'node:net';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  createDesktopLogger,
  isPidAlive,
  type ManagedProcessHandle,
  type RuntimeTag,
} from '../nous-desktop.js';

export { isPidAlive };

export const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

export async function getFreePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createNetServer();
    srv.once('error', rejectPort);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => rejectPort(new Error('failed to allocate loopback port')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? rejectPort(err) : resolvePort(port)));
    });
  });
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

export function createFakeProcessHandle(name: RuntimeTag, events: string[]): {
  handle: ManagedProcessHandle;
  exit: (code: number | null, signal?: NodeJS.Signals | null) => void;
} {
  let resolveExit!: (value: { code: number | null; signal: NodeJS.Signals | null }) => void;
  let exited = false;
  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((res) => {
    resolveExit = res;
  });
  const exit = (code: number | null, signal: NodeJS.Signals | null = null) => {
    if (exited) return;
    exited = true;
    resolveExit({ code, signal });
  };
  return {
    handle: {
      name,
      pid: 99999,
      exitPromise,
      stop: async () => {
        events.push(`stop:${name}`);
        exit(0, 'SIGTERM');
      },
    },
    exit,
  };
}

export function mockAcpPost(url: string, body: unknown): {
  req: IncomingMessage;
  res: ServerResponse;
  reply: () => { status: number; body: Record<string, unknown> };
} {
  const payload = JSON.stringify(body);
  const stream = Readable.from([Buffer.from(payload, 'utf8')]) as unknown as IncomingMessage;
  stream.method = 'POST';
  stream.url = url;
  stream.headers = {
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(payload)),
  };

  let status = 200;
  let raw = '';
  const res = {
    writeHead(code: number) {
      status = code;
      return this;
    },
    end(chunk?: string | Buffer) {
      if (typeof chunk === 'string') raw += chunk;
      else if (Buffer.isBuffer(chunk)) raw += chunk.toString('utf8');
      return this;
    },
  } as unknown as ServerResponse;

  return {
    req: stream,
    res,
    reply: () => ({ status, body: JSON.parse(raw) as Record<string, unknown> }),
  };
}
