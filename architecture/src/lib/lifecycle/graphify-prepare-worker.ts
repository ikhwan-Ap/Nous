/**
 * G2 prepare worker_thread entry. Public Graphify API only:
 *   detect → await extract → buildFromJson(extraction,{root:stagingDir}) → toJson(graph,{},outPath)
 * No child_process / CLI. Loaded as a worker file (tsx-compatible via parent).
 */
import { parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

type Msg =
  | { ok: true; outPath: string }
  | { ok: false; error: string };

async function run(): Promise<Msg> {
  const data = workerData as {
    mode: 'hang' | 'graphify';
    stagingDir: string;
    hermesRoot: string;
    outPath: string;
  };

  if (data.mode === 'hang') {
    // Kept for source compatibility; parent hang mode uses eval worker.
    await new Promise(() => undefined);
    return { ok: false, error: 'unreachable' };
  }

  const pkgJsonPath = join(data.hermesRoot, 'node_modules', '@sentropic', 'graphify', 'package.json');
  if (!existsSync(pkgJsonPath)) return { ok: false, error: 'graphify_package_missing' };
  let version: string;
  try {
    version = String(JSON.parse(readFileSync(pkgJsonPath, 'utf8')).version ?? '');
  } catch {
    return { ok: false, error: 'graphify_package_unreadable' };
  }
  if (version !== '0.15.0') return { ok: false, error: 'graphify_version_mismatch' };

  const entryJs = join(data.hermesRoot, 'node_modules', '@sentropic', 'graphify', 'dist', 'index.js');
  if (!existsSync(entryJs)) return { ok: false, error: 'graphify_entry_missing' };

  const mod = await import(pathToFileURL(entryJs).href);
  const detect = mod.detect as (root: string) => { files: Record<string, string[]> };
  const extract = mod.extract as (paths: string[]) => Promise<unknown>;
  const buildFromJson = mod.buildFromJson as (extraction: unknown, opts: { root: string }) => unknown;
  const toJson = mod.toJson as (graph: unknown, communities: unknown, outPath: string) => boolean;

  if (typeof detect !== 'function' || typeof extract !== 'function'
    || typeof buildFromJson !== 'function' || typeof toJson !== 'function') {
    return { ok: false, error: 'graphify_api_incomplete' };
  }

  const detection = detect(data.stagingDir);
  const paths: string[] = [];
  for (const list of Object.values(detection.files ?? {})) {
    for (const p of list) paths.push(p);
  }
  const extraction = await extract(paths);
  const graph = buildFromJson(extraction, { root: data.stagingDir });
  const written = toJson(graph, {}, data.outPath);
  if (written === false) return { ok: false, error: 'graphify_prepare_tojson_failed' };
  return { ok: true, outPath: data.outPath };
}

run()
  .then((msg) => parentPort?.postMessage(msg))
  .catch(() => parentPort?.postMessage({
    ok: false,
    error: 'graphify_prepare_failed',
  }));

// silence unused createRequire in some loaders
void createRequire;
