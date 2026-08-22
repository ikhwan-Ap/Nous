#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SHA40_HEX_RE = /^[0-9a-fA-F]{40}$/;

export const WAVE_REQUIRED_KEYS = ['checkpointSha', 'knownLaneIds', 'acceptedLanes', 'capsules'];
export const CAPSULE_EXACT_KEYS = [
  'capsuleId',
  'baseSha',
  'goal',
  'laneId',
  'prerequisiteLaneIds',
  'laneStatus',
  'readOnly',
  'claimsAcceptance',
  'ownedPaths',
  'readDependencies',
  'frozenInterfaces',
  'forbiddenPaths',
  'forbiddenOperations',
  'inputs',
  'outputs',
  'dependsOn',
  'integrationOrder',
  'redChecks',
  'greenChecks',
  'integrationChecks',
  'deleteWhenNoCaller'
];

export function extractJsonFromMarkdown(mdContent) {
  if (typeof mdContent !== 'string') {
    throw new Error('Input markdown content must be a string');
  }

  // Look for ```json ... ``` blocks
  const fenceMatches = [...mdContent.matchAll(/```([^\s`]*)[^\S\r\n]*(?:\r?\n)?([\s\S]*?)```/g)];
  let parsedObjects = [];

  for (const match of fenceMatches) {
    const language = match[1].toLowerCase();
    const raw = match[2].trim();
    if (language.startsWith('json') || (language === '' && raw.startsWith('{'))) {
      try {
        const obj = JSON.parse(raw);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          parsedObjects.push(obj);
        }
      } catch (err) {
        throw new Error(`Malformed JSON in fenced block: ${err.message}`);
      }
    }
  }

  if (parsedObjects.length === 1) {
    return parsedObjects[0];
  }

  if (parsedObjects.length > 1) {
    throw new Error('Multiple JSON objects found in markdown; expected exactly one');
  }

  // Fallback: search for top-level balanced { ... }
  const trimmed = mdContent.trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    try {
      const candidate = trimmed.slice(firstBrace, lastBrace + 1);
      const obj = JSON.parse(candidate);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        return obj;
      }
    } catch {
      // not parseable
    }
  }

  throw new Error('No valid wave JSON object found in markdown');
}

function checkNoReplaceWith(val, pathStr = '') {
  if (typeof val === 'string') {
    if (val.includes('replace-with-')) {
      throw new Error(`Unresolved placeholder found at ${pathStr || 'root'}: "${val}"`);
    }
  } else if (Array.isArray(val)) {
    val.forEach((item, idx) => checkNoReplaceWith(item, `${pathStr}[${idx}]`));
  } else if (val && typeof val === 'object') {
    for (const [k, v] of Object.entries(val)) {
      if (k.includes('replace-with-')) {
        throw new Error(`Unresolved placeholder in key at ${pathStr}.${k}`);
      }
      checkNoReplaceWith(v, pathStr ? `${pathStr}.${k}` : k);
    }
  }
}

export function normalizeOwnedPath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') {
    throw new Error(`Invalid owned path: must be a non-empty string, got "${rawPath}"`);
  }

  const trimmed = rawPath.trim();

  // Reject drive-letter (e.g. C:, C:/, C:\), UNC paths (// or \\), bare root (/ or \)
  if (/^[a-zA-Z]:/.test(trimmed)) {
    throw new Error(`Absolute drive letter path forbidden: "${trimmed}"`);
  }
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    throw new Error(`UNC path forbidden: "${trimmed}"`);
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) {
    throw new Error(`Absolute/root path forbidden: "${trimmed}"`);
  }

  // Backslash to slash, collapse repeated separators
  let normalized = trimmed.replace(/\\/g, '/').replace(/\/+/g, '/');

  // Strip one trailing slash if present (unless it was just "/")
  if (normalized.endsWith('/') && normalized.length > 1) {
    normalized = normalized.slice(0, -1);
  }

  if (normalized === '' || normalized === '/') {
    throw new Error(`Empty/root path forbidden: "${trimmed}"`);
  }

  // Split into segments and reject segments that are strictly '.' or '..'
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      throw new Error(`Dot or dot-dot path segments forbidden: "${trimmed}"`);
    }
  }

  return normalized;
}

export function validateCapsuleWave(waveObj) {
  if (!waveObj || typeof waveObj !== 'object' || Array.isArray(waveObj)) {
    throw new Error('Wave must be a JSON object');
  }

  // Check no replace-with-
  checkNoReplaceWith(waveObj);

  // Validate wave required keys
  for (const key of WAVE_REQUIRED_KEYS) {
    if (!(key in waveObj)) {
      throw new Error(`Missing required wave field: "${key}"`);
    }
  }

  const { checkpointSha, knownLaneIds, acceptedLanes, capsules } = waveObj;

  // Checkpoint SHA
  if (typeof checkpointSha !== 'string' || !SHA40_HEX_RE.test(checkpointSha)) {
    throw new Error(`checkpointSha must be a full 40-character hexadecimal SHA, got "${checkpointSha}"`);
  }

  // knownLaneIds
  if (!Array.isArray(knownLaneIds)) {
    throw new Error('knownLaneIds must be an array');
  }
  const knownLanesSet = new Set();
  for (const lane of knownLaneIds) {
    if (typeof lane !== 'string' || lane.trim() === '') {
      throw new Error(`knownLaneIds must contain non-empty strings, got "${lane}"`);
    }
    if (knownLanesSet.has(lane)) {
      throw new Error(`Duplicate entry in knownLaneIds: "${lane}"`);
    }
    knownLanesSet.add(lane);
  }

  // acceptedLanes
  if (!Array.isArray(acceptedLanes)) {
    throw new Error('acceptedLanes must be an array');
  }
  const acceptedLanesMap = new Map();
  for (const acc of acceptedLanes) {
    if (!acc || typeof acc !== 'object' || Array.isArray(acc)) {
      throw new Error('acceptedLanes entries must be objects');
    }
    const { laneId, status, evidence } = acc;
    if (typeof laneId !== 'string' || laneId.trim() === '') {
      throw new Error('acceptedLanes entry missing valid laneId');
    }
    if (!knownLanesSet.has(laneId)) {
      throw new Error(`acceptedLanes entry laneId "${laneId}" not in knownLaneIds`);
    }
    if (acceptedLanesMap.has(laneId)) {
      throw new Error(`Duplicate laneId in acceptedLanes: "${laneId}"`);
    }
    if (status !== 'accepted') {
      throw new Error(`acceptedLanes entry status for "${laneId}" must be "accepted", got "${status}"`);
    }
    if (typeof evidence !== 'string' || evidence.trim() === '') {
      throw new Error(`acceptedLanes entry evidence for "${laneId}" must be a non-empty string`);
    }
    acceptedLanesMap.set(laneId, acc);
  }

  // capsules
  if (!Array.isArray(capsules)) {
    throw new Error('capsules must be an array');
  }

  const capsuleIdSet = new Set();
  const integrationOrders = new Set();
  const capsuleMap = new Map();
  const allNormalizedPaths = []; // { capsuleId, path, folded }

  const exactKeySet = new Set(CAPSULE_EXACT_KEYS);

  for (const cap of capsules) {
    if (!cap || typeof cap !== 'object' || Array.isArray(cap)) {
      throw new Error('Each capsule must be an object');
    }

    // Exact key set
    const capKeys = Object.keys(cap);
    if (capKeys.length !== exactKeySet.size) {
      throw new Error(`Capsule "${cap.capsuleId ?? 'unknown'}" has invalid field count (expected ${exactKeySet.size}, got ${capKeys.length})`);
    }
    for (const k of capKeys) {
      if (!exactKeySet.has(k)) {
        throw new Error(`Unexpected field "${k}" in capsule "${cap.capsuleId ?? 'unknown'}"`);
      }
    }

    const {
      capsuleId,
      baseSha,
      goal,
      laneId,
      prerequisiteLaneIds,
      laneStatus,
      readOnly,
      claimsAcceptance,
      ownedPaths,
      readDependencies,
      frozenInterfaces,
      forbiddenPaths,
      forbiddenOperations,
      inputs,
      outputs,
      dependsOn,
      integrationOrder,
      redChecks,
      greenChecks,
      integrationChecks,
      deleteWhenNoCaller
    } = cap;

    // capsuleId
    if (typeof capsuleId !== 'string' || capsuleId.trim() === '') {
      throw new Error('Capsule must have a non-empty capsuleId');
    }
    if (capsuleIdSet.has(capsuleId)) {
      throw new Error(`Duplicate capsule ID: "${capsuleId}"`);
    }
    capsuleIdSet.add(capsuleId);
    capsuleMap.set(capsuleId, cap);

    // baseSha
    if (typeof baseSha !== 'string' || !SHA40_HEX_RE.test(baseSha)) {
      throw new Error(`Capsule "${capsuleId}" baseSha must be a 40-character hexadecimal SHA, got "${baseSha}"`);
    }
    if (baseSha !== checkpointSha) {
      throw new Error(`Capsule "${capsuleId}" baseSha "${baseSha}" does not match wave checkpointSha "${checkpointSha}"`);
    }

    // goal
    if (typeof goal !== 'string' || goal.trim() === '') {
      throw new Error(`Capsule "${capsuleId}" goal must be a non-empty string`);
    }

    // laneId
    if (typeof laneId !== 'string' || laneId.trim() === '') {
      throw new Error(`Capsule "${capsuleId}" laneId must be a non-empty string`);
    }
    if (!knownLanesSet.has(laneId)) {
      throw new Error(`Capsule "${capsuleId}" laneId "${laneId}" not in knownLaneIds`);
    }

    // prerequisiteLaneIds
    if (!Array.isArray(prerequisiteLaneIds)) {
      throw new Error(`Capsule "${capsuleId}" prerequisiteLaneIds must be an array`);
    }
    const prereqSet = new Set();
    for (const prereq of prerequisiteLaneIds) {
      if (typeof prereq !== 'string' || prereq.trim() === '') {
        throw new Error(`Capsule "${capsuleId}" has non-string/empty prerequisiteLaneId: "${prereq}"`);
      }
      if (!knownLanesSet.has(prereq)) {
        throw new Error(`Capsule "${capsuleId}" prerequisiteLaneId "${prereq}" not in knownLaneIds`);
      }
      if (prereq === laneId) {
        throw new Error(`Capsule "${capsuleId}" cannot list its own laneId "${laneId}" as prerequisite`);
      }
      if (prereqSet.has(prereq)) {
        throw new Error(`Capsule "${capsuleId}" has duplicate prerequisiteLaneId "${prereq}"`);
      }
      prereqSet.add(prereq);
    }

    // laneStatus
    if (laneStatus !== 'executable' && laneStatus !== 'blocked-preparation') {
      throw new Error(`Capsule "${capsuleId}" laneStatus must be "executable" or "blocked-preparation", got "${laneStatus}"`);
    }

    // blocked-preparation invariants
    if (laneStatus === 'blocked-preparation') {
      if (readOnly !== true) {
        throw new Error(`Capsule "${capsuleId}" with laneStatus "blocked-preparation" must have readOnly === true`);
      }
      if (!Array.isArray(ownedPaths) || ownedPaths.length > 0) {
        throw new Error(`Capsule "${capsuleId}" with laneStatus "blocked-preparation" must have empty ownedPaths`);
      }
      if (claimsAcceptance !== false) {
        throw new Error(`Capsule "${capsuleId}" with laneStatus "blocked-preparation" must have claimsAcceptance === false`);
      }
    }

    // claimsAcceptance rule: claimsAcceptance: true only on executable
    if (claimsAcceptance === true && laneStatus !== 'executable') {
      throw new Error(`Capsule "${capsuleId}" cannot claim acceptance when laneStatus is "${laneStatus}"`);
    }

    // boolean fields
    if (typeof readOnly !== 'boolean') {
      throw new Error(`Capsule "${capsuleId}" readOnly must be a boolean`);
    }
    if (typeof claimsAcceptance !== 'boolean') {
      throw new Error(`Capsule "${capsuleId}" claimsAcceptance must be a boolean`);
    }
    if (typeof deleteWhenNoCaller !== 'boolean') {
      throw new Error(`Capsule "${capsuleId}" deleteWhenNoCaller must be a boolean`);
    }

    // executable prerequisite check
    if (laneStatus === 'executable') {
      for (const prereq of prerequisiteLaneIds) {
        const accepted = acceptedLanesMap.get(prereq);
        if (!accepted || accepted.status !== 'accepted' || !accepted.evidence || accepted.evidence.trim() === '') {
          throw new Error(`Capsule "${capsuleId}" is executable but prerequisite lane "${prereq}" is not in acceptedLanes with valid evidence`);
        }
      }
    }

    // integrationOrder
    if (!Number.isInteger(integrationOrder) || integrationOrder <= 0) {
      throw new Error(`Capsule "${capsuleId}" integrationOrder must be a positive integer, got ${integrationOrder}`);
    }
    if (integrationOrders.has(integrationOrder)) {
      throw new Error(`Duplicate integrationOrder ${integrationOrder} in capsule "${capsuleId}"`);
    }
    integrationOrders.add(integrationOrder);

    // Array fields validation
    const arrayFields = [
      ['ownedPaths', ownedPaths],
      ['readDependencies', readDependencies],
      ['frozenInterfaces', frozenInterfaces],
      ['forbiddenPaths', forbiddenPaths],
      ['forbiddenOperations', forbiddenOperations],
      ['inputs', inputs],
      ['outputs', outputs],
      ['dependsOn', dependsOn],
      ['redChecks', redChecks],
      ['greenChecks', greenChecks],
      ['integrationChecks', integrationChecks]
    ];
    for (const [fieldName, arrVal] of arrayFields) {
      if (!Array.isArray(arrVal)) {
        throw new Error(`Capsule "${capsuleId}" field "${fieldName}" must be an array`);
      }
    }

    // Normalize and check ownedPaths
    for (const p of ownedPaths) {
      const norm = normalizeOwnedPath(p);
      const folded = norm.toLowerCase();
      allNormalizedPaths.push({ capsuleId, original: p, norm, folded });
    }
  }

  // Cross-capsule owned-path overlap check
  // Overlap is prefix containment on the case-folded result: a === b || a.startsWith(b + '/') || b.startsWith(a + '/')
  for (let i = 0; i < allNormalizedPaths.length; i++) {
    for (let j = i + 1; j < allNormalizedPaths.length; j++) {
      const p1 = allNormalizedPaths[i];
      const p2 = allNormalizedPaths[j];
      const a = p1.folded;
      const b = p2.folded;
      const overlaps = a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
      if (overlaps) {
        throw new Error(`Owned path collision/overlap between capsule "${p1.capsuleId}" ("${p1.original}") and capsule "${p2.capsuleId}" ("${p2.original}")`);
      }
    }
  }

  // Cross-capsule dependency existence check
  for (const [capId, cap] of capsuleMap.entries()) {
    for (const depId of cap.dependsOn) {
      const depCap = capsuleMap.get(depId);
      if (!depCap) {
        throw new Error(`Capsule "${capId}" depends on non-existent capsule "${depId}"`);
      }
    }
  }

  // Cycle check using DFS (run after dependency existence is known but before integrationOrder checks)
  const visited = new Set();
  const recursionStack = new Set();

  function detectCycle(currentId, path = []) {
    visited.add(currentId);
    recursionStack.add(currentId);
    path.push(currentId);

    const currentCap = capsuleMap.get(currentId);
    if (currentCap && currentCap.dependsOn) {
      for (const neighbor of currentCap.dependsOn) {
        if (!visited.has(neighbor)) {
          detectCycle(neighbor, [...path]);
        } else if (recursionStack.has(neighbor)) {
          throw new Error(`Dependency cycle detected: ${path.join(' -> ')} -> ${neighbor}`);
        }
      }
    }

    recursionStack.delete(currentId);
  }

  for (const capId of capsuleMap.keys()) {
    if (!visited.has(capId)) {
      detectCycle(capId);
    }
  }

  // Integration order check
  for (const [capId, cap] of capsuleMap.entries()) {
    for (const depId of cap.dependsOn) {
      const depCap = capsuleMap.get(depId);
      if (depCap.integrationOrder >= cap.integrationOrder) {
        throw new Error(`Capsule "${capId}" (order ${cap.integrationOrder}) depends on "${depId}" which does not have a strictly lower integrationOrder (order ${depCap.integrationOrder})`);
      }
    }
  }

  return true;
}

export function runSelfTest() {
  const validSha = '0123456789abcdef0123456789abcdef01234567';

  function createValidWave() {
    return {
      checkpointSha: validSha,
      knownLaneIds: ['G2', 'F1', 'E1'],
      acceptedLanes: [
        {
          laneId: 'G2',
          status: 'accepted',
          evidence: 'task #305 independent review, Spec PASS / Quality APPROVED'
        }
      ],
      capsules: [
        {
          capsuleId: 'capsule-1',
          baseSha: validSha,
          goal: 'Implement validator',
          laneId: 'F1',
          prerequisiteLaneIds: ['G2'],
          laneStatus: 'executable',
          readOnly: false,
          claimsAcceptance: true,
          ownedPaths: ['architecture/src/lib/context/x.ts'],
          readDependencies: [],
          frozenInterfaces: [],
          forbiddenPaths: [],
          forbiddenOperations: [],
          inputs: [],
          outputs: [],
          dependsOn: [],
          integrationOrder: 1,
          redChecks: [],
          greenChecks: [],
          integrationChecks: [],
          deleteWhenNoCaller: true
        }
      ]
    };
  }

  function assertRejects(fn, desc) {
    let threw = false;
    try {
      fn();
    } catch {
      threw = true;
    }
    if (!threw) {
      throw new Error(`Self-test failed: expected rejection for "${desc}"`);
    }
  }

  function assertPasses(fn, desc) {
    try {
      fn();
    } catch (err) {
      throw new Error(`Self-test failed: expected pass for "${desc}", got error: ${err.message}`);
    }
  }

  // 1. Valid wave with x.ts fixture passes
  assertPasses(() => {
    validateCapsuleWave(createValidWave());
  }, 'valid wave with x.ts fixture');

  // 2. Empty capsules wave passes
  assertPasses(() => {
    const wave = createValidWave();
    wave.capsules = [];
    validateCapsuleWave(wave);
  }, 'valid wave with empty capsules');

  // 3. Nested paths rejection (architecture/src/lib vs architecture/src/lib/context/x.ts)
  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules.push({
      ...wave.capsules[0],
      capsuleId: 'capsule-2',
      integrationOrder: 2,
      ownedPaths: ['architecture/src/lib']
    });
    validateCapsuleWave(wave);
  }, 'nested paths: architecture/src/lib vs architecture/src/lib/context/x.ts');

  // 4. Trailing-slash form collision (architecture/src/lib/ vs architecture/src/lib)
  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules = [
      {
        ...wave.capsules[0],
        capsuleId: 'c1',
        integrationOrder: 1,
        ownedPaths: ['architecture/src/lib/']
      },
      {
        ...wave.capsules[0],
        capsuleId: 'c2',
        integrationOrder: 2,
        ownedPaths: ['architecture/src/lib']
      }
    ];
    validateCapsuleWave(wave);
  }, 'trailing-slash form collision');

  assertPasses(() => {
    const wave = createValidWave();
    wave.capsules = [
      {
        ...wave.capsules[0],
        capsuleId: 'c1',
        integrationOrder: 1,
        ownedPaths: ['architecture/src/lib/a']
      },
      {
        ...wave.capsules[0],
        capsuleId: 'c2',
        integrationOrder: 2,
        ownedPaths: ['architecture/src/lib/b']
      }
    ];
    validateCapsuleWave(wave);
  }, 'distinct trailing-slash-free paths pass');

  // 5. Backslash form collision (architecture\\src\\lib vs architecture/src/lib)
  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules = [
      {
        ...wave.capsules[0],
        capsuleId: 'c1',
        integrationOrder: 1,
        ownedPaths: ['architecture\\src\\lib']
      },
      {
        ...wave.capsules[0],
        capsuleId: 'c2',
        integrationOrder: 2,
        ownedPaths: ['architecture/src/lib']
      }
    ];
    validateCapsuleWave(wave);
  }, 'backslash form collision');

  // 6. Case-only collision (Architecture/Src/Lib vs architecture/src/lib)
  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules = [
      {
        ...wave.capsules[0],
        capsuleId: 'c1',
        integrationOrder: 1,
        ownedPaths: ['Architecture/Src/Lib']
      },
      {
        ...wave.capsules[0],
        capsuleId: 'c2',
        integrationOrder: 2,
        ownedPaths: ['architecture/src/lib']
      }
    ];
    validateCapsuleWave(wave);
  }, 'case-only collision');

  // 7. Mid-path segment equal to .. (architecture/src/../lib)
  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules[0].ownedPaths = ['architecture/src/../lib'];
    validateCapsuleWave(wave);
  }, 'mid-path segment equal to ..');

  // 8. Abbreviated SHA rejection
  assertRejects(() => {
    const wave = createValidWave();
    wave.checkpointSha = '0123456789abcdef';
    validateCapsuleWave(wave);
  }, 'abbreviated SHA in checkpointSha');

  assertPasses(() => {
    const wave = createValidWave();
    wave.checkpointSha = validSha;
    validateCapsuleWave(wave);
  }, 'full 40-character hexadecimal SHA in checkpointSha passes');

  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules[0].baseSha = '0123456789abcdef';
    validateCapsuleWave(wave);
  }, 'abbreviated SHA in baseSha');

  assertPasses(() => {
    const wave = createValidWave();
    wave.capsules[0].baseSha = validSha;
    validateCapsuleWave(wave);
  }, 'full 40-character hexadecimal SHA in baseSha passes');

  // 9. Base SHA mismatch between capsule and wave checkpointSha
  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules[0].baseSha = 'abcdef0123456789abcdef0123456789abcdef01';
    validateCapsuleWave(wave);
  }, 'baseSha mismatch with checkpointSha');

  // 10. Executable capsule whose prerequisiteLaneIds are missing from acceptedLanes
  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules[0].prerequisiteLaneIds = ['E1'];
    validateCapsuleWave(wave);
  }, 'prerequisiteLaneIds missing from acceptedLanes');

  // 11. Self-dependent laneId
  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules[0].prerequisiteLaneIds = [wave.capsules[0].laneId];
    validateCapsuleWave(wave);
  }, 'self-dependent laneId');

  assertPasses(() => {
    const wave = createValidWave();
    wave.capsules[0].prerequisiteLaneIds = ['G2'];
    validateCapsuleWave(wave);
  }, 'distinct prerequisite laneId passes');

  // 12. Unknown laneId
  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules[0].laneId = 'UNKNOWN_LANE';
    validateCapsuleWave(wave);
  }, 'unknown laneId');

  // 13. Duplicate laneId in knownLaneIds
  assertRejects(() => {
    const wave = createValidWave();
    wave.knownLaneIds = ['G2', 'G2'];
    validateCapsuleWave(wave);
  }, 'duplicate laneId in knownLaneIds');

  assertPasses(() => {
    const wave = createValidWave();
    wave.knownLaneIds = ['G2', 'F1', 'E1'];
    validateCapsuleWave(wave);
  }, 'unique knownLaneIds pass');

  // 14. acceptedLanes[].laneId not in knownLaneIds
  assertRejects(() => {
    const wave = createValidWave();
    wave.acceptedLanes.push({
      laneId: 'Z9',
      status: 'accepted',
      evidence: 'some evidence'
    });
    validateCapsuleWave(wave);
  }, 'acceptedLanes[].laneId not in knownLaneIds');

  // 15. Two-node dependency cycle
  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules = [
      {
        ...wave.capsules[0],
        capsuleId: 'c1',
        integrationOrder: 1,
        ownedPaths: ['src/a.ts'],
        dependsOn: ['c2']
      },
      {
        ...wave.capsules[0],
        capsuleId: 'c2',
        integrationOrder: 2,
        ownedPaths: ['src/b.ts'],
        dependsOn: ['c1']
      }
    ];
    validateCapsuleWave(wave);
  }, 'two-node dependency cycle');

  assertPasses(() => {
    const wave = createValidWave();
    wave.capsules = [
      {
        ...wave.capsules[0],
        capsuleId: 'c1',
        integrationOrder: 1,
        ownedPaths: ['src/a.ts'],
        dependsOn: []
      },
      {
        ...wave.capsules[0],
        capsuleId: 'c2',
        integrationOrder: 2,
        ownedPaths: ['src/b.ts'],
        dependsOn: ['c1']
      }
    ];
    validateCapsuleWave(wave);
  }, 'acyclic dependencies pass');

  // 16. Dependency ordered at or above its dependent
  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules = [
      {
        ...wave.capsules[0],
        capsuleId: 'c1',
        integrationOrder: 2,
        ownedPaths: ['src/a.ts'],
        dependsOn: []
      },
      {
        ...wave.capsules[0],
        capsuleId: 'c2',
        integrationOrder: 1,
        ownedPaths: ['src/b.ts'],
        dependsOn: ['c1']
      }
    ];
    validateCapsuleWave(wave);
  }, 'dependency ordered at or above dependent');

  // 17. Additional focused rejection fixtures
  // Duplicate capsuleId
  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules.push({
      ...wave.capsules[0],
      integrationOrder: 2,
      ownedPaths: ['architecture/src/lib/context/y.ts']
    });
    validateCapsuleWave(wave);
  }, 'duplicate capsuleId');

  // Duplicate integrationOrder
  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules.push({
      ...wave.capsules[0],
      capsuleId: 'capsule-2',
      integrationOrder: 1,
      ownedPaths: ['architecture/src/lib/context/y.ts']
    });
    validateCapsuleWave(wave);
  }, 'duplicate integrationOrder');

  // Unresolved dependsOn
  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules[0].dependsOn = ['non-existent-capsule'];
    validateCapsuleWave(wave);
  }, 'unresolved dependsOn');

  // Invalid accepted status
  assertRejects(() => {
    const wave = createValidWave();
    wave.acceptedLanes[0].status = 'rejected';
    validateCapsuleWave(wave);
  }, 'invalid accepted status');

  // Empty accepted evidence
  assertRejects(() => {
    const wave = createValidWave();
    wave.acceptedLanes[0].evidence = '   ';
    validateCapsuleWave(wave);
  }, 'empty accepted evidence');

  // Duplicate accepted laneId
  assertRejects(() => {
    const wave = createValidWave();
    wave.acceptedLanes.push({ ...wave.acceptedLanes[0] });
    validateCapsuleWave(wave);
  }, 'duplicate accepted laneId');

  // Duplicate prerequisiteLaneIds
  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules[0].prerequisiteLaneIds = ['G2', 'G2'];
    validateCapsuleWave(wave);
  }, 'duplicate prerequisiteLaneIds');

  // Missing capsule field
  assertRejects(() => {
    const wave = createValidWave();
    delete wave.capsules[0].goal;
    validateCapsuleWave(wave);
  }, 'missing capsule field');

  // 18. Markdown extraction tests
  assertPasses(() => {
    const md = `
# Wave Manifest
Here is the wave definition:
\`\`\`json
${JSON.stringify(createValidWave(), null, 2)}
\`\`\`
`;
    const extracted = extractJsonFromMarkdown(md);
    validateCapsuleWave(extracted);
  }, 'extractJsonFromMarkdown with code fence');

  // Reproduce malformed authoritative fence plus a second valid object
  assertRejects(() => {
    const md = `
\`\`\`json
{ malformed: json
\`\`\`
\`\`\`json
${JSON.stringify(createValidWave(), null, 2)}
\`\`\`
`;
    extractJsonFromMarkdown(md);
  }, 'malformed authoritative fence followed by valid fence throws error');

  assertRejects(() => {
    const md = `
\`\`\`jsonc
// authoritative
${JSON.stringify(createValidWave(), null, 2)}
\`\`\`
\`\`\`json
${JSON.stringify(createValidWave(), null, 2)}
\`\`\`
`;
    extractJsonFromMarkdown(md);
  }, 'non-JSON authoritative fence followed by valid fence throws error');

  // 18. Forbidden path tests (absolute, drive letter, dot segment, empty)
  assertRejects(() => normalizeOwnedPath('/abs/path'), 'absolute path');
  assertRejects(() => normalizeOwnedPath('C:/win/path'), 'drive letter path');
  assertRejects(() => normalizeOwnedPath('\\\\server\\share'), 'UNC path');
  assertRejects(() => normalizeOwnedPath('a/./b'), 'dot segment');
  assertRejects(() => normalizeOwnedPath(''), 'empty path');

  // 19. Blocked preparation invariants
  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules[0].laneStatus = 'blocked-preparation';
    wave.capsules[0].readOnly = false;
    validateCapsuleWave(wave);
  }, 'blocked-preparation with readOnly false');

  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules[0].laneStatus = 'blocked-preparation';
    wave.capsules[0].readOnly = true;
    wave.capsules[0].claimsAcceptance = true;
    wave.capsules[0].ownedPaths = [];
    validateCapsuleWave(wave);
  }, 'blocked-preparation claiming acceptance');

  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules[0].laneStatus = 'blocked-preparation';
    wave.capsules[0].readOnly = true;
    wave.capsules[0].claimsAcceptance = false;
    wave.capsules[0].ownedPaths = ['some/path.ts'];
    validateCapsuleWave(wave);
  }, 'blocked-preparation with non-empty ownedPaths');

  // 20. Replace-with placeholder rejection
  assertRejects(() => {
    const wave = createValidWave();
    wave.checkpointSha = 'replace-with-full-40-char-checkpoint-sha';
    validateCapsuleWave(wave);
  }, 'replace-with- in checkpointSha');

  // 21. Capsule extra keys rejection
  assertRejects(() => {
    const wave = createValidWave();
    wave.capsules[0].extraField = 123;
    validateCapsuleWave(wave);
  }, 'capsule with unrequested extra field');

  console.log('All capsule wave validator self-tests passed.');
}

function printUsage() {
  console.log(`Usage:
  node scripts/validate-capsule-wave.mjs <path-to-wave.md>
  node scripts/validate-capsule-wave.mjs --self-test
`);
}

// CLI execution
// ponytail: single CLI runner handling --self-test and wave file validation; upgrade path: export CLI class if programmatic runner is required.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
    printUsage();
    process.exit(args.length === 0 ? 1 : 0);
  }

  if (args.includes('--self-test')) {
    try {
      runSelfTest();
      process.exit(0);
    } catch (err) {
      console.error(`Validation Error: ${err.message}`);
      process.exit(1);
    }
  }

  const filePath = args[0];
  try {
    const resolvedPath = resolve(filePath);
    const content = readFileSync(resolvedPath, 'utf8');
    const waveObj = extractJsonFromMarkdown(content);
    validateCapsuleWave(waveObj);
    console.log(`Wave validation passed: ${resolvedPath}`);
    process.exit(0);
  } catch (err) {
    console.error(`Validation Error: ${err.message}`);
    process.exit(1);
  }
}
