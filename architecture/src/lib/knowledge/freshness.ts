/**
 * K3 schema-free freshness computation.
 *
 * Pure and public: it accepts unknown input, opens no database or host resource,
 * and cannot authenticate caller-supplied decisions. Consequently a normative
 * record can never become acceptance-current from a public authority fact. An
 * active required fact is reported as `qualified` / `normative_authority_unverified`
 * until a separately owned trusted decision-store integration exists. This module
 * deliberately exports no mint, token, provenance, or authority shortcut.
 *
 * All freshness remains dependency based: required premise loss stales, a lost
 * corroborating source may qualify only while an active required authority fact
 * remains, live implementation drift is additive and never rewrites normative
 * intent, age is absent from this contract, and unfinished traversal is pending.
 */

import { createHash } from 'node:crypto';
import type { AssertionClass } from './contracts.js';

export const K3_FRESHNESS_CONTRACT_VERSION = 'k3_freshness/v1' as const;

export const USABLE_STATES = [
  'current', 'qualified', 'stale', 'conflict', 'implementation_drift',
  'unavailable', 'superseded', 'revoked', 'review_required', 'reconciliation_pending',
] as const;
export type UsableState = (typeof USABLE_STATES)[number];

export const FACET_STATES = [
  'current', 'qualified', 'drift', 'reconciliation_pending', 'stale',
  'unavailable', 'conflict', 'not_applicable',
] as const;
export type FacetState = (typeof FACET_STATES)[number];

export const DEPENDENCY_ROLES = ['required', 'corroborating'] as const;
export type DependencyRole = (typeof DEPENDENCY_ROLES)[number];

export const SOURCE_OUTCOMES = ['matches', 'changed', 'missing', 'unresolvable', 'pending'] as const;
export type SourceOutcome = (typeof SOURCE_OUTCOMES)[number];

export const AUTHORITY_STATES = ['active', 'superseded', 'revoked', 'conflict', 'missing', 'pending'] as const;
export type AuthorityState = (typeof AUTHORITY_STATES)[number];

export const TERMINOLOGY_OUTCOMES = [
  'canonical', 'renamed_label_only', 'changed', 'ambiguous', 'unresolvable', 'pending',
] as const;
export type TerminologyOutcome = (typeof TERMINOLOGY_OUTCOMES)[number];

export const IMPLEMENTATION_OBSERVATIONS = [
  'aligned', 'contradicts', 'unverified', 'not_applicable', 'pending',
] as const;
export type ImplementationObservation = (typeof IMPLEMENTATION_OBSERVATIONS)[number];

export const K3_ASSERTION_CLASSES = [
  'normative', 'descriptive', 'historical', 'proposed', 'unknown', 'assumption',
] as const;
export type K3AssertionClass = (typeof K3_ASSERTION_CLASSES)[number];

/**
 * Map how a stored assertion was obtained onto what kind of claim it carries.
 * A governing decision makes only an explicit fact normative; it never upgrades
 * inference or unknown material. Consumers that expose this modality must bind
 * it to the same publication tuple that supplied the decision presence.
 */
export function deriveKnowledgeAssertionModality(
  assertionClass: AssertionClass,
  hasGoverningDecision: boolean,
): K3AssertionClass {
  if (assertionClass === 'inference') return 'assumption';
  if (assertionClass === 'unknown') return 'unknown';
  return hasGoverningDecision ? 'normative' : 'descriptive';
}

export const RECORD_LINEAGE_STATES = ['active', 'superseded', 'revoked'] as const;
export type RecordLineageState = (typeof RECORD_LINEAGE_STATES)[number];

export const NEXT_ACTIONS = [
  'none', 'confirm_qualified_scope', 'revalidate_dependencies', 'resolve_conflict',
  'open_drift_reconciliation', 'restore_required_dependency', 'review_supersession',
  'review_revocation', 'schedule_review', 'complete_reconciliation',
] as const;
export type NextAction = (typeof NEXT_ACTIONS)[number];

export const K3_REFUSAL_REASONS = [
  'input_invalid', 'contract_version_unsupported', 'duplicate_dependency', 'bounds_exceeded',
] as const;
export type K3RefusalReason = (typeof K3_REFUSAL_REASONS)[number];

export type SourceDependencyFact = {
  dependencyId: string;
  role: DependencyRole;
  outcome: SourceOutcome;
  anchorDigest: string;
};

/**
 * An observed authority state, not a proof of authority. Public callers may send
 * it for freshness display, but it cannot ratify normative intent or acceptance.
 */
export type GoverningAuthorityFact = {
  decisionId: string;
  decisionVersion: number;
  role: DependencyRole;
  state: AuthorityState;
};

export type TerminologyFact = { conceptId: string; outcome: TerminologyOutcome };
export type ImplementationFact = { observation: ImplementationObservation; evidenceId: string | null };

export type K3FreshnessInput = {
  contractVersion: typeof K3_FRESHNESS_CONTRACT_VERSION;
  projectId: string;
  recordId: string;
  recordVersion: number;
  assertionClass: K3AssertionClass;
  lineageState: RecordLineageState;
  reviewDue: boolean;
  sourceDependencies: SourceDependencyFact[];
  governingAuthorities: GoverningAuthorityFact[];
  terminology: TerminologyFact[];
  implementation: ImplementationFact;
};

export type Facet = { state: FacetState; reason: string };
export type ImplementationFacet = Facet & { observed: ImplementationObservation };
export type KnowledgeFreshnessFacets = {
  source: Facet;
  authority: Facet;
  implementation: ImplementationFacet;
  terminology: Facet;
};
export type KnowledgeFreshnessProjection = {
  contractVersion: typeof K3_FRESHNESS_CONTRACT_VERSION;
  projectId: string;
  recordId: string;
  recordVersion: number;
  assertionClass: K3AssertionClass;
  lineageState: RecordLineageState;
  facets: KnowledgeFreshnessFacets;
  usableState: UsableState;
  dependencyDigest: string;
  blocksAcceptance: boolean;
  nextAction: NextAction;
};
export type K3FreshnessResult =
  | { ok: true; contractVersion: typeof K3_FRESHNESS_CONTRACT_VERSION; projection: KnowledgeFreshnessProjection }
  | { ok: false; contractVersion: typeof K3_FRESHNESS_CONTRACT_VERSION; reason: K3RefusalReason; projection: null };

const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const MAX_SOURCES = 64;
const MAX_AUTHORITIES = 16;
const MAX_TERMINOLOGY = 32;

const INPUT_KEYS = new Set([
  'contractVersion', 'projectId', 'recordId', 'recordVersion', 'assertionClass', 'lineageState',
  'reviewDue', 'sourceDependencies', 'governingAuthorities', 'terminology', 'implementation',
]);
const SOURCE_KEYS = new Set(['dependencyId', 'role', 'outcome', 'anchorDigest']);
const AUTHORITY_KEYS = new Set(['decisionId', 'decisionVersion', 'role', 'state']);
const TERMINOLOGY_KEYS = new Set(['conceptId', 'outcome']);
const IMPLEMENTATION_KEYS = new Set(['observation', 'evidenceId']);

const SEVERITY: Record<FacetState, number> = {
  current: 0, not_applicable: 0, qualified: 2, drift: 3,
  reconciliation_pending: 4, stale: 5, unavailable: 6, conflict: 7,
};
const STATE_AT: Record<number, UsableState> = {
  0: 'current', 1: 'review_required', 2: 'qualified', 3: 'implementation_drift',
  4: 'reconciliation_pending', 5: 'stale', 6: 'unavailable', 7: 'conflict',
};

/**
 * Severity of a USABLE STATE, exported so a consumer combining this projection
 * with another verdict ranks them by the SAME ladder rather than copying it.
 *
 * `superseded` and `revoked` sit above every degraded state: a retired record is
 * not merely unhealthy, it is no longer the answer and no later fact restores
 * it. That mirrors how `computeKnowledgeFreshness` already lets lineage outrank
 * every facet.
 */
export const USABLE_STATE_SEVERITY: Record<UsableState, number> = {
  current: 0,
  review_required: 1,
  qualified: 2,
  implementation_drift: 3,
  reconciliation_pending: 4,
  stale: 5,
  unavailable: 6,
  conflict: 7,
  superseded: 8,
  revoked: 9,
};
const NEXT_ACTION: Record<UsableState, NextAction> = {
  current: 'none', qualified: 'confirm_qualified_scope', stale: 'revalidate_dependencies',
  conflict: 'resolve_conflict', implementation_drift: 'open_drift_reconciliation',
  unavailable: 'restore_required_dependency', superseded: 'review_supersession',
  revoked: 'review_revocation', review_required: 'schedule_review',
  reconciliation_pending: 'complete_reconciliation',
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value: Record<string, unknown>, keys: ReadonlySet<string>): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.size && actual.every((key) => keys.has(key));
}

function id(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}
function version(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}
function member<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

/**
 * Detach an exact, plain object through own *data* descriptors only. Accessors
 * are refused rather than invoked: nested input cannot change after validation.
 */
function ownData(value: unknown, keys: ReadonlySet<string>): Record<string, unknown> | null {
  if (!isPlainRecord(value) || !hasExactKeys(value, keys)) return null;
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || descriptor.get || descriptor.set || !Object.hasOwn(descriptor, 'value')) return null;
    out[key] = descriptor.value;
  }
  return out;
}

/**
 * Strict list admission: only a direct Array, no subclass and no own iterator.
 * Its length is read once, bounded before any indexed copy, and elements are then
 * copied through indexing (never caller iteration) into a detached snapshot.
 */
function snapshotList<T>(
  value: unknown,
  maximum: number,
  snapshot: (item: unknown) => T | null,
): { ok: true; value: T[] } | { ok: false; reason: 'input_invalid' | 'bounds_exceeded' } {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    return { ok: false, reason: 'input_invalid' };
  }
  if (Object.prototype.hasOwnProperty.call(value, Symbol.iterator)) {
    return { ok: false, reason: 'input_invalid' };
  }
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
  if (!lengthDescriptor || lengthDescriptor.get || lengthDescriptor.set) {
    return { ok: false, reason: 'input_invalid' };
  }
  const length = value.length; // exactly one length read, before copying elements
  if (!Number.isSafeInteger(length) || length < 0) return { ok: false, reason: 'input_invalid' };
  if (length > maximum) return { ok: false, reason: 'bounds_exceeded' };
  const output: T[] = new Array(length);
  for (let index = 0; index < length; index += 1) {
    if (!Object.hasOwn(value, index)) return { ok: false, reason: 'input_invalid' };
    const item = snapshot(value[index]);
    if (!item) return { ok: false, reason: 'input_invalid' };
    output[index] = item;
  }
  return { ok: true, value: output };
}

function snapshotSource(value: unknown): SourceDependencyFact | null {
  const raw = ownData(value, SOURCE_KEYS);
  if (!raw || !id(raw.dependencyId) || !member(DEPENDENCY_ROLES, raw.role)
    || !member(SOURCE_OUTCOMES, raw.outcome) || typeof raw.anchorDigest !== 'string' || !DIGEST_RE.test(raw.anchorDigest)) return null;
  return { dependencyId: raw.dependencyId, role: raw.role, outcome: raw.outcome, anchorDigest: raw.anchorDigest };
}
function snapshotAuthority(value: unknown): GoverningAuthorityFact | null {
  const raw = ownData(value, AUTHORITY_KEYS);
  if (!raw || !id(raw.decisionId) || !version(raw.decisionVersion)
    || !member(DEPENDENCY_ROLES, raw.role) || !member(AUTHORITY_STATES, raw.state)) return null;
  return { decisionId: raw.decisionId, decisionVersion: raw.decisionVersion, role: raw.role, state: raw.state };
}
function snapshotTerminology(value: unknown): TerminologyFact | null {
  const raw = ownData(value, TERMINOLOGY_KEYS);
  if (!raw || !id(raw.conceptId) || !member(TERMINOLOGY_OUTCOMES, raw.outcome)) return null;
  return { conceptId: raw.conceptId, outcome: raw.outcome };
}
function snapshotImplementation(value: unknown): ImplementationFact | null {
  const raw = ownData(value, IMPLEMENTATION_KEYS);
  if (!raw || !member(IMPLEMENTATION_OBSERVATIONS, raw.observation)
    || !(raw.evidenceId === null || id(raw.evidenceId))) return null;
  return { observation: raw.observation, evidenceId: raw.evidenceId };
}

function duplicate(values: readonly string[]): boolean { return new Set(values).size !== values.length; }
function ordered<T>(values: readonly T[], key: (value: T) => string): T[] {
  return [...values].sort((a, b) => (key(a) < key(b) ? -1 : 1));
}
function worst(states: readonly FacetState[]): FacetState {
  let selected: FacetState = 'current';
  for (const state of states) if (SEVERITY[state] > SEVERITY[selected]) selected = state;
  return selected;
}

function sourceFacet(dependencies: readonly SourceDependencyFact[], activeRequiredAuthority: boolean): Facet {
  if (dependencies.length === 0) return { state: 'not_applicable', reason: 'no_source_dependency' };
  const states: FacetState[] = [];
  const reasons = new Map<FacetState, string>();
  const note = (state: FacetState, reason: string): void => { states.push(state); if (!reasons.has(state)) reasons.set(state, reason); };
  for (const item of ordered(dependencies, (value) => value.dependencyId)) {
    if (item.outcome === 'matches') continue;
    if (item.outcome === 'pending') { note('reconciliation_pending', 'source_traversal_pending'); continue; }
    if (item.role === 'required') {
      if (item.outcome === 'unresolvable') note('unavailable', 'required_source_unresolvable');
      else if (item.outcome === 'changed') note('stale', 'required_source_changed');
      else note('stale', 'required_source_missing');
    } else if (activeRequiredAuthority) note('qualified', 'corroborating_source_lost_authority_sufficient');
    else note('stale', 'corroborating_source_lost_no_authority');
  }
  if (states.length === 0) return { state: 'current', reason: 'all_sources_match' };
  const state = worst(states);
  return { state, reason: reasons.get(state) ?? 'source_dependency_degraded' };
}

function authorityFacet(authorities: readonly GoverningAuthorityFact[], assertionClass: K3AssertionClass): Facet {
  if (authorities.length === 0) {
    return assertionClass === 'normative'
      ? { state: 'unavailable', reason: 'normative_authority_absent' }
      : { state: 'not_applicable', reason: 'authority_not_applicable' };
  }
  const states: FacetState[] = [];
  const reasons = new Map<FacetState, string>();
  const note = (state: FacetState, reason: string): void => { states.push(state); if (!reasons.has(state)) reasons.set(state, reason); };
  for (const item of ordered(authorities, (value) => value.decisionId)) {
    if (item.state === 'active') continue;
    if (item.state === 'conflict') { note('conflict', 'governing_authority_conflict'); continue; }
    if (item.state === 'pending') { note('reconciliation_pending', 'authority_traversal_pending'); continue; }
    if (item.role === 'required') {
      if (item.state === 'superseded') note('stale', 'required_authority_superseded');
      else if (item.state === 'revoked') note('stale', 'required_authority_revoked');
      else note('stale', 'required_authority_missing');
    } else note('qualified', 'corroborating_authority_lost');
  }
  if (assertionClass === 'normative' && !authorities.some((item) => item.role === 'required')) {
    note('unavailable', 'normative_authority_absent');
  }
  // Public authority input cannot ratify normative intent. Preserve a worse real
  // state above; otherwise disclose that the active required fact is unverified.
  if (assertionClass === 'normative' && authorities.some((item) => item.role === 'required' && item.state === 'active')) {
    note('qualified', 'normative_authority_unverified');
  }
  if (states.length === 0) return { state: 'current', reason: 'governing_authority_active' };
  const state = worst(states);
  return { state, reason: reasons.get(state) ?? 'authority_degraded' };
}

function terminologyFacet(terms: readonly TerminologyFact[]): Facet {
  if (terms.length === 0) return { state: 'not_applicable', reason: 'no_terminology_dependency' };
  const states: FacetState[] = [];
  const reasons = new Map<FacetState, string>();
  const note = (state: FacetState, reason: string): void => { states.push(state); if (!reasons.has(state)) reasons.set(state, reason); };
  for (const item of ordered(terms, (value) => value.conceptId)) {
    if (item.outcome === 'canonical' || item.outcome === 'renamed_label_only') continue;
    if (item.outcome === 'ambiguous') note('conflict', 'concept_alias_ambiguous');
    else if (item.outcome === 'changed') note('stale', 'concept_meaning_changed');
    else if (item.outcome === 'unresolvable') note('unavailable', 'concept_unresolvable');
    else note('reconciliation_pending', 'terminology_traversal_pending');
  }
  if (states.length === 0) return { state: 'current', reason: 'concepts_canonical' };
  const state = worst(states);
  return { state, reason: reasons.get(state) ?? 'terminology_degraded' };
}

function implementationFacet(fact: ImplementationFact, assertionClass: K3AssertionClass): ImplementationFacet {
  const observed = fact.observation;
  if (observed === 'aligned') return { state: 'current', reason: 'implementation_aligned', observed };
  if (observed === 'not_applicable') return { state: 'not_applicable', reason: 'implementation_not_applicable', observed };
  if (observed === 'pending') return { state: 'reconciliation_pending', reason: 'implementation_traversal_pending', observed };
  if (observed === 'unverified') return { state: 'qualified', reason: 'implementation_unverified', observed };
  if (assertionClass === 'normative') return { state: 'drift', reason: 'implementation_contradicts_normative_intent', observed };
  if (assertionClass === 'descriptive') return { state: 'stale', reason: 'implementation_contradicts_descriptive_claim', observed };
  if (assertionClass === 'historical') return { state: 'not_applicable', reason: 'implementation_irrelevant_to_historical_record', observed };
  return { state: 'qualified', reason: 'implementation_contradicts_unratified_assertion', observed };
}

function digest(input: K3FreshnessInput): string {
  const part = (value: string): string => `${value.length}:${value}`;
  const pieces = [part(K3_FRESHNESS_CONTRACT_VERSION), part(input.projectId), part(input.recordId), part(String(input.recordVersion)), part(input.assertionClass), part(input.lineageState), part(input.reviewDue ? 'review_due' : 'review_not_due')];
  const sources = ordered(input.sourceDependencies, (item) => item.dependencyId);
  pieces.push(part(String(sources.length)));
  for (const item of sources) pieces.push(part(item.dependencyId), part(item.role), part(item.outcome), part(item.anchorDigest));
  const authorities = ordered(input.governingAuthorities, (item) => item.decisionId);
  pieces.push(part(String(authorities.length)));
  for (const item of authorities) pieces.push(part(item.decisionId), part(String(item.decisionVersion)), part(item.role), part(item.state));
  const terms = ordered(input.terminology, (item) => item.conceptId);
  pieces.push(part(String(terms.length)));
  for (const item of terms) pieces.push(part(item.conceptId), part(item.outcome));
  pieces.push(part(input.implementation.observation), part(input.implementation.evidenceId ?? ''));
  return createHash('sha256').update(pieces.join('|'), 'utf8').digest('hex');
}

function refuse(reason: K3RefusalReason): K3FreshnessResult {
  return { ok: false, contractVersion: K3_FRESHNESS_CONTRACT_VERSION, reason, projection: null };
}

export function computeKnowledgeFreshness(input: unknown): K3FreshnessResult {
  if (!isPlainRecord(input) || !hasExactKeys(input, INPUT_KEYS)) return refuse('input_invalid');

  // Read top-level values exactly once. Everything below uses only these locals
  // and detached nested snapshots, never the caller object again.
  const contractVersion = input.contractVersion;
  const projectId = input.projectId;
  const recordId = input.recordId;
  const recordVersion = input.recordVersion;
  const assertionClass = input.assertionClass;
  const lineageState = input.lineageState;
  const reviewDue = input.reviewDue;
  const sourceRaw = input.sourceDependencies;
  const authorityRaw = input.governingAuthorities;
  const terminologyRaw = input.terminology;
  const implementationRaw = input.implementation;

  if (contractVersion !== K3_FRESHNESS_CONTRACT_VERSION) return refuse('contract_version_unsupported');
  if (!id(projectId) || !id(recordId) || !version(recordVersion) || !member(K3_ASSERTION_CLASSES, assertionClass)
    || !member(RECORD_LINEAGE_STATES, lineageState) || typeof reviewDue !== 'boolean') return refuse('input_invalid');

  const sources = snapshotList(sourceRaw, MAX_SOURCES, snapshotSource);
  if (!sources.ok) return refuse(sources.reason);
  const authorities = snapshotList(authorityRaw, MAX_AUTHORITIES, snapshotAuthority);
  if (!authorities.ok) return refuse(authorities.reason);
  const terminology = snapshotList(terminologyRaw, MAX_TERMINOLOGY, snapshotTerminology);
  if (!terminology.ok) return refuse(terminology.reason);
  const implementation = snapshotImplementation(implementationRaw);
  if (!implementation) return refuse('input_invalid');

  if (duplicate(sources.value.map((item) => item.dependencyId))
    || duplicate(authorities.value.map((item) => item.decisionId))
    || duplicate(terminology.value.map((item) => item.conceptId))) return refuse('duplicate_dependency');

  const validated: K3FreshnessInput = {
    contractVersion: K3_FRESHNESS_CONTRACT_VERSION, projectId, recordId, recordVersion,
    assertionClass, lineageState, reviewDue, sourceDependencies: sources.value,
    governingAuthorities: authorities.value, terminology: terminology.value, implementation,
  };

  const activeRequiredAuthority = validated.governingAuthorities.some((item) => item.role === 'required' && item.state === 'active');
  const facets: KnowledgeFreshnessFacets = {
    source: sourceFacet(validated.sourceDependencies, activeRequiredAuthority),
    authority: authorityFacet(validated.governingAuthorities, validated.assertionClass),
    implementation: implementationFacet(validated.implementation, validated.assertionClass),
    terminology: terminologyFacet(validated.terminology),
  };

  let severity = Math.max(SEVERITY[facets.source.state], SEVERITY[facets.authority.state], SEVERITY[facets.implementation.state], SEVERITY[facets.terminology.state]);
  if (validated.reviewDue || ['proposed', 'unknown', 'assumption'].includes(validated.assertionClass)) severity = Math.max(severity, 1);
  const usableState: UsableState = validated.lineageState === 'superseded' ? 'superseded'
    : validated.lineageState === 'revoked' ? 'revoked' : STATE_AT[severity];

  return {
    ok: true,
    contractVersion: K3_FRESHNESS_CONTRACT_VERSION,
    projection: {
      contractVersion: K3_FRESHNESS_CONTRACT_VERSION, projectId: validated.projectId, recordId: validated.recordId,
      recordVersion: validated.recordVersion, assertionClass: validated.assertionClass, lineageState: validated.lineageState,
      facets, usableState, dependencyDigest: digest(validated), blocksAcceptance: usableState !== 'current', nextAction: NEXT_ACTION[usableState],
    },
  };
}
