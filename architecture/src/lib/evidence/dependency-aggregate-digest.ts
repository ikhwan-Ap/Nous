import { createHash } from 'node:crypto';

/**
 * Pure E5 dependency-aggregate shortcut derivation.
 *
 * Granular project-scoped dependency edges remain authority. This module only
 * canonicalizes an already-resolved bounded edge snapshot and its named tool
 * contract versions. It stores nothing, reads no body, and does not decide
 * whether reconciliation may be skipped. Missing or malformed edge state is
 * refused rather than represented as a digest.
 */

export const DEPENDENCY_AGGREGATE_VALIDITY_EDGE_TYPES = Object.freeze([
  'derived_from',
  'supports',
  'governed_by',
  'verified_by',
  'depends_on',
  'supersedes',
  'corrects',
  'invalidates',
] as const);
export type DependencyAggregateValidityEdgeType =
  (typeof DEPENDENCY_AGGREGATE_VALIDITY_EDGE_TYPES)[number];

/** Matches the existing bounded decision-dependency admission ceiling. */
export const DEPENDENCY_AGGREGATE_EDGE_MAX = 200;

/** Exact positional pre-image fields from NOUS_EVIDENCE_SPEC section 6. */
export const DEPENDENCY_AGGREGATE_DIGEST_FIELDS = Object.freeze([
  'dependencies',
  'parserVersion',
  'selectorVersion',
  'runnerVersion',
  'inspectorVersion',
  'sanitizerVersion',
  'contractVersion',
] as const);
export type DependencyAggregateDigestField =
  (typeof DEPENDENCY_AGGREGATE_DIGEST_FIELDS)[number];

export type DependencyAggregateEdge = {
  dependencyId: string;
  dependencyVersion: number;
  dependencyDigest: string;
  edgeType: DependencyAggregateValidityEdgeType;
};

export type DependencyAggregateDigestInput = {
  dependencies: readonly DependencyAggregateEdge[];
  parserVersion: string;
  selectorVersion: string;
  runnerVersion: string;
  inspectorVersion: string;
  sanitizerVersion: string;
  contractVersion: string;
};

export type DependencyAggregateDigestResult =
  | {
      ok: true;
      value: Readonly<{
        digest: string;
        canonical: string;
        dependencies: readonly Readonly<DependencyAggregateEdge>[];
        edgeCount: number;
      }>;
    }
  | {
      ok: false;
      error:
        | 'invalid_input'
        | 'invalid_dependencies'
        | 'duplicate_dependency'
        | 'too_many_dependencies'
        | 'invalid_versions';
    };

const LOWERCASE_SHA256 = /^[0-9a-f]{64}$/;
const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,160}$/;
const VERSION_LABEL = /^[A-Za-z0-9_.:/-]{1,64}$/;

function compareEdges(
  left: DependencyAggregateEdge,
  right: DependencyAggregateEdge,
): number {
  if (left.dependencyId !== right.dependencyId) {
    return left.dependencyId < right.dependencyId ? -1 : 1;
  }
  if (left.dependencyVersion !== right.dependencyVersion) {
    return left.dependencyVersion - right.dependencyVersion;
  }
  if (left.dependencyDigest !== right.dependencyDigest) {
    return left.dependencyDigest < right.dependencyDigest ? -1 : 1;
  }
  if (left.edgeType !== right.edgeType) {
    return left.edgeType < right.edgeType ? -1 : 1;
  }
  return 0;
}

function validVersion(value: unknown): value is string {
  return typeof value === 'string' && VERSION_LABEL.test(value);
}

function validEdgeType(value: unknown): value is DependencyAggregateValidityEdgeType {
  return typeof value === 'string'
    && (DEPENDENCY_AGGREGATE_VALIDITY_EDGE_TYPES as readonly string[]).includes(value);
}

export function deriveDependencyAggregateDigest(
  input: DependencyAggregateDigestInput,
): DependencyAggregateDigestResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'invalid_input' };
  }

  let captured: DependencyAggregateDigestInput;
  try {
    captured = {
      dependencies: input.dependencies,
      parserVersion: input.parserVersion,
      selectorVersion: input.selectorVersion,
      runnerVersion: input.runnerVersion,
      inspectorVersion: input.inspectorVersion,
      sanitizerVersion: input.sanitizerVersion,
      contractVersion: input.contractVersion,
    };
  } catch {
    return { ok: false, error: 'invalid_input' };
  }

  if (!Array.isArray(captured.dependencies) || captured.dependencies.length === 0) {
    return { ok: false, error: 'invalid_dependencies' };
  }
  if (captured.dependencies.length > DEPENDENCY_AGGREGATE_EDGE_MAX) {
    return { ok: false, error: 'too_many_dependencies' };
  }

  let snapshot: DependencyAggregateDigestInput;
  try {
    snapshot = structuredClone(captured);
  } catch {
    return { ok: false, error: 'invalid_input' };
  }

  if (
    !validVersion(snapshot.parserVersion)
    || !validVersion(snapshot.selectorVersion)
    || !validVersion(snapshot.runnerVersion)
    || !validVersion(snapshot.inspectorVersion)
    || !validVersion(snapshot.sanitizerVersion)
    || !validVersion(snapshot.contractVersion)
  ) {
    return { ok: false, error: 'invalid_versions' };
  }
  if (!Array.isArray(snapshot.dependencies) || snapshot.dependencies.length === 0) {
    return { ok: false, error: 'invalid_dependencies' };
  }

  const normalized: DependencyAggregateEdge[] = [];
  for (let index = 0; index < snapshot.dependencies.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(snapshot.dependencies, index)) {
      return { ok: false, error: 'invalid_dependencies' };
    }
    const candidate = snapshot.dependencies[index];
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      return { ok: false, error: 'invalid_dependencies' };
    }
    const { dependencyId, dependencyVersion, dependencyDigest, edgeType } = candidate;
    if (
      typeof dependencyId !== 'string'
      || !IDENTIFIER.test(dependencyId)
      || typeof dependencyVersion !== 'number'
      || !Number.isSafeInteger(dependencyVersion)
      || dependencyVersion < 0
      || typeof dependencyDigest !== 'string'
      || !LOWERCASE_SHA256.test(dependencyDigest)
      || !validEdgeType(edgeType)
    ) {
      return { ok: false, error: 'invalid_dependencies' };
    }
    normalized.push({ dependencyId, dependencyVersion, dependencyDigest, edgeType });
  }

  normalized.sort(compareEdges);
  for (let index = 1; index < normalized.length; index += 1) {
    if (compareEdges(normalized[index - 1]!, normalized[index]!) === 0) {
      return { ok: false, error: 'duplicate_dependency' };
    }
  }

  const frozenDependencies = Object.freeze(
    normalized.map((dependency) => Object.freeze({ ...dependency })),
  );
  const source: Record<DependencyAggregateDigestField, unknown> = {
    dependencies: frozenDependencies.map((dependency) => [
      dependency.dependencyId,
      dependency.dependencyVersion,
      dependency.dependencyDigest,
      dependency.edgeType,
    ]),
    parserVersion: snapshot.parserVersion,
    selectorVersion: snapshot.selectorVersion,
    runnerVersion: snapshot.runnerVersion,
    inspectorVersion: snapshot.inspectorVersion,
    sanitizerVersion: snapshot.sanitizerVersion,
    contractVersion: snapshot.contractVersion,
  };
  const canonical = `[${DEPENDENCY_AGGREGATE_DIGEST_FIELDS.map((field) =>
    JSON.stringify(source[field])
  ).join(',')}]`;

  return {
    ok: true,
    value: Object.freeze({
      digest: createHash('sha256').update(canonical, 'utf8').digest('hex'),
      canonical,
      dependencies: frozenDependencies,
      edgeCount: frozenDependencies.length,
    }),
  };
}
