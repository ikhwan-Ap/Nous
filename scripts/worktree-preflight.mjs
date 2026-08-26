#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  extractJsonFromMarkdown,
  normalizeOwnedPath,
  validateCapsuleWave,
} from './validate-capsule-wave.mjs';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const GATE_NAME_RE = /^[a-z0-9][a-z0-9._:-]*$/i;
const GATE_STATUSES = new Set(['pass', 'fail', 'skipped']);
const MODES = new Set(['pre-edit', 'handoff']);

function runGit(cwd, args, { nul = false } = {}) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: nul ? 'buffer' : 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const detail = Buffer.isBuffer(error.stderr)
      ? error.stderr.toString('utf8').trim()
      : String(error.stderr ?? '').trim();
    throw new Error(`git ${args.join(' ')} failed${detail ? `: ${detail}` : ''}`);
  }
}

function gitText(cwd, ...args) {
  return runGit(cwd, args).trim();
}

function resolveCommonDirectory(repo) {
  const common = gitText(
    repo,
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  );
  return realpathSync(common);
}

function sortPaths(paths) {
  return [...paths].sort((left, right) => Buffer.from(left).compare(Buffer.from(right)));
}

function parseDirtyPaths(worktree) {
  const output = runGit(
    worktree,
    ['status', '--porcelain=v1', '-z', '--untracked-files=all'],
    { nul: true },
  ).toString('utf8');
  const entries = output.split('\0');
  const paths = new Set();

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!entry) continue;
    if (entry.length < 4 || entry[2] !== ' ') {
      throw new Error('unexpected git status record');
    }

    const status = entry.slice(0, 2);
    paths.add(normalizeOwnedPath(entry.slice(3)));
    if (status.includes('R') || status.includes('C')) {
      const previousPath = entries[index + 1];
      if (!previousPath) {
        throw new Error('incomplete git rename/copy status record');
      }
      paths.add(normalizeOwnedPath(previousPath));
      index += 1;
    }
  }

  return sortPaths(paths);
}

function parseCommittedPaths(worktree, checkpointSha, headSha) {
  if (headSha === checkpointSha) return [];
  const output = runGit(
    worktree,
    [
      'diff',
      '--name-only',
      '-z',
      '--no-renames',
      checkpointSha,
      headSha,
      '--',
    ],
    { nul: true },
  ).toString('utf8');
  return sortPaths(
    new Set(
      output
        .split('\0')
        .filter(Boolean)
        .map(normalizeOwnedPath),
    ),
  );
}

function ownsPath(ownedPaths, changedPath) {
  const candidate = changedPath.toLowerCase();
  return ownedPaths.some((ownedPath) => {
    const owner = ownedPath.toLowerCase();
    return candidate === owner || candidate.startsWith(`${owner}/`);
  });
}

function parseGates(rawGates) {
  const names = new Set();
  return rawGates.map((rawGate) => {
    if (typeof rawGate !== 'string') {
      throw new Error('gate evidence must use name=status strings');
    }
    const separator = rawGate.indexOf('=');
    if (separator <= 0 || separator !== rawGate.lastIndexOf('=')) {
      throw new Error(`gate evidence must use name=status: "${rawGate}"`);
    }
    const name = rawGate.slice(0, separator).trim();
    const status = rawGate.slice(separator + 1).trim();
    if (!GATE_NAME_RE.test(name)) {
      throw new Error(`invalid gate name: "${name}"`);
    }
    if (!GATE_STATUSES.has(status)) {
      throw new Error(`gate status must be pass, fail, or skipped: "${status}"`);
    }
    const foldedName = name.toLowerCase();
    if (names.has(foldedName)) {
      throw new Error(`duplicate gate name: "${name}"`);
    }
    names.add(foldedName);
    return { name, status };
  });
}

export function loadCapsuleContract({ wavePath, capsuleId }) {
  const content = readFileSync(resolve(wavePath), 'utf8');
  const wave = extractJsonFromMarkdown(content);
  validateCapsuleWave(wave);
  const capsule = wave.capsules.find((candidate) => candidate.capsuleId === capsuleId);
  if (!capsule) {
    throw new Error(`capsule not found in wave: "${capsuleId}"`);
  }
  return {
    checkpointSha: wave.checkpointSha,
    capsuleId: capsule.capsuleId,
    baseSha: capsule.baseSha,
    ownedPaths: capsule.ownedPaths.map(normalizeOwnedPath),
  };
}

export function inspectCapsuleWorktree({
  contract,
  authorityRepo,
  authorityRef,
  worktree,
  mode,
  gates,
}) {
  if (!MODES.has(mode)) {
    throw new Error(`mode must be pre-edit or handoff: "${mode}"`);
  }
  if (contract.baseSha !== contract.checkpointSha) {
    throw new Error('capsule base does not equal wave checkpoint');
  }

  const authorityRoot = realpathSync(resolve(authorityRepo));
  const candidateRoot = realpathSync(resolve(worktree));
  const authorityCommon = resolveCommonDirectory(authorityRoot);
  const candidateCommon = resolveCommonDirectory(candidateRoot);
  if (authorityCommon.toLowerCase() !== candidateCommon.toLowerCase()) {
    throw new Error('authority repository and candidate worktree do not share Git authority');
  }

  const authoritySha = gitText(authorityRoot, 'rev-parse', '--verify', `${authorityRef}^{commit}`);
  if (authoritySha !== contract.checkpointSha) {
    throw new Error(
      `authority ref ${authorityRef} at ${authoritySha} does not equal checkpoint ${contract.checkpointSha}`,
    );
  }

  gitText(authorityRoot, 'cat-file', '-e', `${contract.checkpointSha}^{commit}`);
  const headSha = gitText(candidateRoot, 'rev-parse', '--verify', 'HEAD');
  if (mode === 'pre-edit' && headSha !== contract.checkpointSha) {
    throw new Error(
      `worktree HEAD ${headSha} does not equal checkpoint ${contract.checkpointSha}; do not move a pinned worktree`,
    );
  }
  if (mode === 'handoff') {
    try {
      gitText(candidateRoot, 'merge-base', '--is-ancestor', contract.checkpointSha, headSha);
    } catch {
      throw new Error(`handoff HEAD ${headSha} does not descend from checkpoint ${contract.checkpointSha}`);
    }
  }

  const dirtyPaths = parseDirtyPaths(candidateRoot);
  const committedPaths = mode === 'handoff'
    ? parseCommittedPaths(candidateRoot, contract.checkpointSha, headSha)
    : [];
  const changedPaths = sortPaths(new Set([...committedPaths, ...dirtyPaths]));
  if (mode === 'pre-edit' && dirtyPaths.length > 0) {
    throw new Error(`pre-edit worktree must be clean; changed paths: ${dirtyPaths.join(', ')}`);
  }

  const outsideOwnedPaths = changedPaths.filter(
    (changedPath) => !ownsPath(contract.ownedPaths, changedPath),
  );
  if (mode === 'handoff' && outsideOwnedPaths.length > 0) {
    throw new Error(`changes outside capsule owned paths: ${outsideOwnedPaths.join(', ')}`);
  }

  return {
    contractVersion: 'capsule-worktree-preflight/v1',
    capsuleId: contract.capsuleId,
    mode,
    checkpointSha: contract.checkpointSha,
    baseSha: contract.baseSha,
    authorityRef,
    authoritySha,
    headSha,
    clean: changedPaths.length === 0,
    changedPaths,
    ownedPaths: [...contract.ownedPaths],
    gates: parseGates(gates),
  };
}

function parseCliArgs(argv) {
  const values = new Map();
  const gates = [];
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith('--') || value === undefined) {
      throw new Error('every CLI option requires a value');
    }
    if (key === '--gate') {
      gates.push(value);
      continue;
    }
    if (values.has(key)) {
      throw new Error(`duplicate CLI option: ${key}`);
    }
    values.set(key, value);
  }

  const required = [
    '--wave',
    '--capsule',
    '--authority-repo',
    '--authority-ref',
    '--worktree',
    '--mode',
  ];
  for (const key of required) {
    if (!values.has(key)) {
      throw new Error(`missing required CLI option: ${key}`);
    }
  }
  for (const key of values.keys()) {
    if (!required.includes(key)) {
      throw new Error(`unknown CLI option: ${key}`);
    }
  }

  return {
    wavePath: values.get('--wave'),
    capsuleId: values.get('--capsule'),
    authorityRepo: values.get('--authority-repo'),
    authorityRef: values.get('--authority-ref'),
    worktree: values.get('--worktree'),
    mode: values.get('--mode'),
    gates,
  };
}

function printUsage() {
  console.log(`Usage:
  node scripts/worktree-preflight.mjs \\
    --wave <wave.md> --capsule <capsule-id> \\
    --authority-repo <path> --authority-ref <ref> \\
    --worktree <path> --mode <pre-edit|handoff> \\
    [--gate <name=pass|fail|skipped>]...

The command is read-only. A failed pre-edit check must be resolved by creating a
fresh worktree at the recorded authority checkpoint, or by using a clean
coordinator-owned workspace already at that checkpoint. Never checkout, merge,
reset, rebase, or switch a pinned agent worktree to make this check pass.`);
}

if (pathToFileURL(process.argv[1] ?? '').href === import.meta.url) {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    printUsage();
    process.exit(0);
  }
  try {
    const args = parseCliArgs(process.argv.slice(2));
    const contract = loadCapsuleContract(args);
    const report = inspectCapsuleWorktree({ ...args, contract });
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(`Preflight Error: ${error.message}`);
    process.exit(1);
  }
}
