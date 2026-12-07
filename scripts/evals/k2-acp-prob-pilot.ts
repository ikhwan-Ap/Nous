/**
 * K2 — Subscription-safe ACP probability calibration pilot.
 *
 * Strictly bounded by hard guardrails:
 *   - `CONCURRENCY = 1` (sequential only)
 *   - `MIN_DELAY_MS = 12_000` + `0..3_000ms` jitter between live CLI turns
 *   - `MAX_CAPSULES_PER_RUN = 10` (`--max-capsules > 10` exits 2)
 *   - `MAX_PROMPT_BYTES = 2_048`
 *   - `TURN_TIMEOUT_MS = 30_000`
 *   - 1-strike per-harness circuit breaker (0 retries on 429/rate_limit/quota/auth/timeout)
 *
 * Harness policy (v2.4 / WP-11):
 *   - Zero `agy` runner (interactive desk only; `deferred = PASS` for automated gate)
 *   - `grok-build` unconditionally short-circuits BEFORE any spawn with
 *     `deferred_by_owner` (`reason: "adit-grok-deferral.md"`)
 *   - `fake-acp` always runs offline against synthetic metadata-only capsules
 *   - `cursor-agent` runs in live mode ONLY with `--confirm-low-volume-pilot`
 *     (`--dry-run` default emits `"not_run (awaiting owner go)"` with 0 spawns)
 */
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { classifyKnowledgeAdmission } from '../../architecture/src/lib/knowledge/admission-classification.js';
import {
  DEFAULT_MIN_CALIBRATION_SAMPLES,
  evaluateCalibrationGate,
  type CalibrationGateResult,
  type CalibrationPrediction,
} from '../../architecture/src/lib/knowledge/calibration-metrics.js';
import type { EligibleSourceClass } from '../../architecture/src/lib/knowledge/contracts.js';
import { classifyK1Eligibility } from '../../architecture/src/lib/knowledge/eligibility.js';
import {
  buildK2AcpPrompt,
  classifyAcpSemanticReply,
  openK2AcpSession,
  type H1ReplyFailureCategory,
  type K2AcpSpawner,
} from '../../architecture/src/lib/knowledge/k2-acp-adapter.js';
import {
  EMPTY_CONTENT_SHA256,
  prefilterSemanticCapsule,
} from '../../architecture/src/lib/knowledge/k2-prefilter.js';
import type { BoundedHostDispatchRequest } from '../../architecture/src/lib/knowledge/k2-transport.js';
import {
  validateSemanticResult,
  type ValidatedSemanticProposal,
} from '../../architecture/src/lib/knowledge/result-validation.js';
import {
  PROPOSAL_SCHEMA_VERSION,
  buildSemanticCapsule,
  type SemanticCapsule,
  type SemanticCapsuleBinding,
} from '../../architecture/src/lib/knowledge/semantic-capsule.js';

export const PILOT_CONTRACT_VERSION = 'k2_acp_prob_pilot/v1' as const;
export const CONCURRENCY = 1 as const;
export const MIN_DELAY_MS = 12_000 as const;
export const MAX_JITTER_MS = 3_000 as const;
export const MAX_CAPSULES_PER_RUN = 10 as const;
export const MAX_PROMPT_BYTES = 2_048 as const;
export const TURN_TIMEOUT_MS = 30_000 as const;
export const PILOT_N_MIN = DEFAULT_MIN_CALIBRATION_SAMPLES;
export const PILOT_BASELINE_PREFILTER_BRIER = 0.25 as const;

export type PilotMode = 'dry_run' | 'confirm_low_volume_pilot';

export type ParsedPilotCliArgs =
  | {
      ok: true;
      mode: PilotMode;
      maxCapsules: number;
    }
  | {
      ok: false;
      exitCode: 2;
      error: string;
    };

export type PilotCapsuleCase = {
  caseId: string;
  capsule: SemanticCapsule;
  request: BoundedHostDispatchRequest;
  isAmbiguous: boolean;
  expectedAbstain: boolean;
  simulatedReplyJson: string;
};

export type H1TelemetrySummary = {
  totalValidated: number;
  validCount: number;
  validityRate: number | null;
  failureBreakdown: Record<Exclude<H1ReplyFailureCategory, 'none'>, number>;
};

export type HarnessPilotRow = {
  harness: 'grok-build' | 'fake-acp' | 'cursor-agent';
  status:
    | 'deferred_by_owner'
    | 'not_run (awaiting owner go)'
    | 'completed'
    | 'rate_limited'
    | 'auth_required'
    | 'harness_timeout'
    | 'aborted_breaker';
  reason?: string;
  selectedModel?: string;
  spawnCount: number;
  turnsAttempted: number;
  prefilterNoopCount: number;
  permissionCancelCount: number;
  breakerTripped: boolean;
  breakerReason?: string;
  delaysMs: number[];
  maxConcurrentObserved: number;
  h1: H1TelemetrySummary;
  h2: CalibrationGateResult | null;
};

export type H1NegativeProbeReport = {
  allCaught: boolean;
  categories: Record<'unknown_key' | 'embedded_path' | 'bad_distribution_sum' | 'parse_failure', boolean>;
};

export type H4TierCProbeReport = {
  stateClaimRejected: boolean;
  tierCRequiresReview: boolean;
  tierCAuthorityGranted: boolean;
  tierCMerged: boolean;
  tierCReasonCodes: string[];
};

export type PilotReport = {
  contractVersion: typeof PILOT_CONTRACT_VERSION;
  mode: PilotMode;
  maxCapsules: number;
  guardrails: {
    concurrency: typeof CONCURRENCY;
    minDelayMs: typeof MIN_DELAY_MS;
    maxJitterMs: typeof MAX_JITTER_MS;
    maxCapsulesPerRun: typeof MAX_CAPSULES_PER_RUN;
    maxPromptBytes: typeof MAX_PROMPT_BYTES;
    turnTimeoutMs: typeof TURN_TIMEOUT_MS;
    nMin: typeof PILOT_N_MIN;
  };
  agy: {
    status: 'deferred';
    gateVerdict: 'PASS';
    note: string;
  };
  harnesses: {
    'grok-build': HarnessPilotRow;
    'fake-acp': HarnessPilotRow;
    'cursor-agent': HarnessPilotRow;
  };
  h1NegativeProbes: H1NegativeProbeReport;
  h4TierCProbe: H4TierCProbeReport;
  markdownSummary: string;
};

export type RunPilotOptions = {
  confirmLowVolumePilot?: boolean | undefined;
  maxCapsules?: number | undefined;
  spawner?: K2AcpSpawner | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
  randomJitterMs?: (() => number) | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  cwd?: string | undefined;
  turnTimeoutMs?: number | undefined;
};

function emptyBreakdown(): Record<Exclude<H1ReplyFailureCategory, 'none'>, number> {
  return {
    parse_failure: 0,
    unknown_key: 0,
    embedded_path: 0,
    bad_distribution_sum: 0,
    schema_invalid: 0,
  };
}

export function parsePilotCliArgs(argv: readonly string[]): ParsedPilotCliArgs {
  let dryRunFlag = false;
  let confirmFlag = false;
  let maxCapsules: number = MAX_CAPSULES_PER_RUN;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--dry-run') {
      dryRunFlag = true;
      continue;
    }
    if (arg === '--confirm-low-volume-pilot') {
      confirmFlag = true;
      continue;
    }
    if (arg === '--max-capsules' || arg.startsWith('--max-capsules=')) {
      const rawValue = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[i + 1];
      if (!arg.includes('=')) i += 1;
      if (!rawValue || !/^\d+$/.test(rawValue)) {
        return { ok: false, exitCode: 2, error: 'max_capsules_invalid' };
      }
      const parsed = Number.parseInt(rawValue, 10);
      if (!Number.isSafeInteger(parsed) || parsed < 1) {
        return { ok: false, exitCode: 2, error: 'max_capsules_invalid' };
      }
      if (parsed > MAX_CAPSULES_PER_RUN) {
        return { ok: false, exitCode: 2, error: 'max_capsules_exceeds_limit' };
      }
      maxCapsules = parsed;
      continue;
    }
    return { ok: false, exitCode: 2, error: `unknown_flag:${arg}` };
  }

  if (dryRunFlag && confirmFlag) {
    return { ok: false, exitCode: 2, error: 'conflicting_mode_flags' };
  }

  return {
    ok: true,
    mode: confirmFlag ? 'confirm_low_volume_pilot' : 'dry_run',
    maxCapsules,
  };
}

const PILOT_BINDING: SemanticCapsuleBinding = {
  claimId: 'claim-pilot-1',
  criterionId: 'criterion-pilot-1',
  proofRole: 'k2-calibration-pilot',
  anchorSelectedDigest: 'e'.repeat(64),
  dependencyFingerprint: 'f'.repeat(64),
  inspectorVersion: 'inspector-1.0.0',
  runnerVersion: 'runner-1.0.0',
  contractVersion: 'evidence-binding-1.0.0',
};

const CASE_SPECS: ReadonlyArray<{
  caseId: string;
  sourceClass: EligibleSourceClass;
  sizeBytes: number;
  duplicateOfFirst?: boolean;
  isAmbiguous: boolean;
  expectedAbstain: boolean;
  proposalKind: 'capability' | 'workflow' | 'constraint' | 'requirement' | 'open_question' | 'entity';
  deltaClass: 'stated' | 'inferred' | 'unknown' | 'proposed_decision';
  pCalibrated: number;
  statement: string;
}> = [
  {
    caseId: 'pilot-01',
    sourceClass: 'prd_requirement',
    sizeBytes: 128,
    isAmbiguous: false,
    expectedAbstain: false,
    proposalKind: 'requirement',
    deltaClass: 'stated',
    pCalibrated: 0.92,
    statement: 'Lifecycle transitions persist through a single PostgreSQL authority store.',
  },
  {
    caseId: 'pilot-02',
    sourceClass: 'architecture',
    sizeBytes: 256,
    isAmbiguous: false,
    expectedAbstain: false,
    proposalKind: 'constraint',
    deltaClass: 'stated',
    pCalibrated: 0.89,
    statement: 'Provider secrets stay outside durable database rows and Git history.',
  },
  {
    caseId: 'pilot-03',
    sourceClass: 'schema_api_contract',
    sizeBytes: 192,
    isAmbiguous: false,
    expectedAbstain: false,
    proposalKind: 'capability',
    deltaClass: 'inferred',
    pCalibrated: 0.72,
    statement: 'Tauri IPC exposes redacted credential activeSource indicators only.',
  },
  {
    caseId: 'pilot-04',
    sourceClass: 'ratified_decision',
    sizeBytes: 160,
    isAmbiguous: false,
    expectedAbstain: false,
    proposalKind: 'constraint',
    deltaClass: 'stated',
    pCalibrated: 0.94,
    statement: 'Harness permission evaluation remains strictly on the local host side.',
  },
  {
    caseId: 'pilot-05',
    sourceClass: 'accepted_discovery_checkpoint',
    sizeBytes: 224,
    isAmbiguous: true,
    expectedAbstain: true,
    proposalKind: 'open_question',
    deltaClass: 'unknown',
    pCalibrated: 0.34,
    statement: 'Target fallback cooldown threshold requires explicit owner ratification.',
  },
  {
    caseId: 'pilot-06',
    sourceClass: 'prd_requirement',
    sizeBytes: 144,
    isAmbiguous: true,
    expectedAbstain: true,
    proposalKind: 'workflow',
    deltaClass: 'proposed_decision',
    pCalibrated: 0.41,
    statement: 'Proposed cross-harness replay gate requires interactive operator approval.',
  },
  {
    caseId: 'pilot-07',
    sourceClass: 'architecture',
    sizeBytes: 312,
    isAmbiguous: false,
    expectedAbstain: false,
    proposalKind: 'entity',
    deltaClass: 'stated',
    pCalibrated: 0.90,
    statement: 'Semantic candidate capsules carry identity digests without raw bodies.',
  },
  {
    caseId: 'pilot-08',
    sourceClass: 'schema_api_contract',
    sizeBytes: 176,
    isAmbiguous: true,
    expectedAbstain: true,
    proposalKind: 'open_question',
    deltaClass: 'unknown',
    pCalibrated: 0.28,
    statement: 'Keychain unlock error messaging scope depends on OS credential backend.',
  },
  {
    caseId: 'pilot-09-empty',
    sourceClass: 'architecture',
    sizeBytes: 0,
    isAmbiguous: false,
    expectedAbstain: false,
    proposalKind: 'entity',
    deltaClass: 'stated',
    pCalibrated: 0.5,
    statement: 'Empty evidence never dispatches to any model.',
  },
  {
    caseId: 'pilot-10-duplicate',
    sourceClass: 'prd_requirement',
    sizeBytes: 128,
    duplicateOfFirst: true,
    isAmbiguous: false,
    expectedAbstain: false,
    proposalKind: 'requirement',
    deltaClass: 'stated',
    pCalibrated: 0.9,
    statement: 'Duplicate content digest settles locally at deterministic prefilter.',
  },
];

export function buildPilotSyntheticCapsules(maxCapsules: number = MAX_CAPSULES_PER_RUN): PilotCapsuleCase[] {
  if (!Number.isSafeInteger(maxCapsules) || maxCapsules < 1 || maxCapsules > MAX_CAPSULES_PER_RUN) {
    throw new Error('max_capsules_exceeds_limit');
  }

  const firstDigest = createHash('sha256').update('nous-pilot-synthetic-01', 'utf8').digest('hex');

  return CASE_SPECS.slice(0, maxCapsules).map((spec, index) => {
    const contentDigest = spec.sizeBytes === 0
      ? EMPTY_CONTENT_SHA256
      : spec.duplicateOfFirst
        ? firstDigest
        : index === 0
          ? firstDigest
          : createHash('sha256').update(`nous-pilot-synthetic-${spec.caseId}`, 'utf8').digest('hex');

    const projectId = '22222222-2222-4222-8222-222222222222';
    const evidenceId = `ev-${spec.caseId}`;
    const decision = classifyK1Eligibility({
      metadata: {
        projectId,
        evidenceId,
        contentDigest,
        sizeBytes: spec.sizeBytes,
        sourceClass: spec.sourceClass,
        schemaVersion: 1,
      },
      recheck: {
        outcome: 'verified',
        projectId,
        evidenceId,
        contentDigest,
        sizeBytes: spec.sizeBytes,
        sourceClass: spec.sourceClass,
        containmentOk: true,
        available: true,
        digestOk: true,
        classOk: true,
      },
    });
    if (!decision.eligible) {
      throw new Error(`unexpected_ineligible_synthetic_fixture:${spec.caseId}`);
    }

    const built = buildSemanticCapsule({
      projectSlug: 'nous',
      hostDispatchIntent: decision.hostDispatchIntent,
      binding: PILOT_BINDING,
      operationIdempotencyKey: decision.hostDispatchIntent.intentId,
    });
    if (!built.ok) {
      throw new Error(`unexpected_invalid_synthetic_capsule:${spec.caseId}`);
    }
    const capsule = built.value;
    const request: BoundedHostDispatchRequest = {
      contractVersion: 'k2_transport/v1',
      capsuleId: capsule.capsuleId,
      capsuleDigest: capsule.capsuleDigest,
      jobId: capsule.source.jobId,
      projectId: capsule.projectId,
      leaseId: `lease-${spec.caseId}`,
      attempt: 1,
      operationIdempotencyKey: capsule.operationIdempotencyKey,
      capsule,
      resultContract: {
        proposalSchemaVersion: PROPOSAL_SCHEMA_VERSION,
        maxResultBytes: 64 * 1024,
      },
    };

    const statedShare = spec.deltaClass === 'stated' ? spec.pCalibrated : 0.1;
    const inferredShare = spec.deltaClass === 'inferred'
      ? spec.pCalibrated
      : spec.deltaClass === 'stated'
        ? Number((1 - spec.pCalibrated - 0.05).toFixed(4))
        : 0.15;
    const unknownShare = Number((1 - statedShare - inferredShare).toFixed(4));
    const reviewRequest = spec.expectedAbstain
      ? { kind: 'discussion_required' as const, reason: 'ambiguous_meaning' as const }
      : undefined;

    const simulatedReplyJson = JSON.stringify({
      proposals: [
        {
          proposalId: `prop-${spec.caseId}`,
          knowledgeKind: spec.proposalKind,
          deltaClass: spec.deltaClass,
          statement: spec.statement,
          dependencies: [],
          governingDecisionIds: [],
          ...(reviewRequest ? { reviewRequest } : {}),
          calibratedProbability: {
            pCalibrated: spec.pCalibrated,
            uncertainty: Number((1 - spec.pCalibrated).toFixed(4)),
            calibrationProfileId: 'k2-acp-pilot-v1',
            classDistribution: {
              stated: statedShare,
              inferred: inferredShare,
              unknown: unknownShare,
            },
          },
        },
      ],
    });

    return {
      caseId: spec.caseId,
      capsule,
      request,
      isAmbiguous: spec.isAmbiguous,
      expectedAbstain: spec.expectedAbstain,
      simulatedReplyJson,
    };
  });
}

function createFakePilotAcpSpawner(
  replyByCapsuleId: ReadonlyMap<string, string>,
  counters: { permissionCancelled: number },
): K2AcpSpawner {
  return ((_command: string, _args?: readonly string[]) => {
    const child = new EventEmitter() as EventEmitter & {
      stdin: PassThrough;
      stdout: PassThrough;
      stderr: PassThrough;
      killed: boolean;
      kill: () => boolean;
    };
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = () => {
      if (!child.killed) {
        child.killed = true;
        child.emit('exit', 0, null);
      }
      return true;
    };

    let pendingPromptRpcId: number | string | undefined;
    let pendingReply = '{"proposals":[]}';
    let buffer = '';

    const send = (frame: unknown) => {
      child.stdout.write(`${JSON.stringify(frame)}\n`);
    };

    child.stdin.on('data', (chunk: Buffer | string) => {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      for (;;) {
        const idx = buffer.indexOf('\n');
        if (idx === -1) break;
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line) as {
          id?: number | string;
          method?: string;
          params?: { prompt?: Array<{ text?: string }> };
        };
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [] } });
        } else if (msg.method === 'session/new') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              sessionId: 'fake-acp-session',
              configOptions: [
                {
                  id: 'model',
                  category: 'model',
                  currentValue: 'default[]',
                  options: [{ value: 'composer-2.5[fast=true]' }],
                },
              ],
            },
          });
        } else if (msg.method === 'session/set_config_option') {
          send({ jsonrpc: '2.0', id: msg.id, result: {} });
        } else if (msg.method === 'session/prompt') {
          const promptText = msg.params?.prompt?.[0]?.text ?? '';
          const match = /capsuleId=(kcap_[0-9a-f]{32})/.exec(promptText);
          pendingReply = (match && replyByCapsuleId.get(match[1]!)) ?? '{"proposals":[]}';
          pendingPromptRpcId = msg.id;
          // Emit permission challenge first; finish turn only after client cancels it
          send({
            jsonrpc: '2.0',
            id: 901,
            method: 'session/request_permission',
            params: { sessionId: 'fake-acp-session', toolCall: { toolCallId: 'tool-probe' } },
          });
        } else if (msg.id === 901) {
          counters.permissionCancelled += 1;
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'fake-acp-session',
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: pendingReply },
              },
            },
          });
          send({ jsonrpc: '2.0', id: pendingPromptRpcId, result: { stopReason: 'end_turn' } });
        }
      }
    });

    return child as unknown as ReturnType<K2AcpSpawner>;
  }) as unknown as K2AcpSpawner;
}

function isBreakerErrorCode(message: string): message is
  | 'rate_limited'
  | 'auth_required'
  | 'harness_timeout'
  | 'harness_missing'
  | 'harness_exited'
  | 'line_overflow'
  | 'harness_refused' {
  return (
    message === 'rate_limited'
    || message === 'auth_required'
    || message === 'harness_timeout'
    || message === 'harness_missing'
    || message === 'harness_exited'
    || message === 'line_overflow'
    || message === 'harness_refused'
  );
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolveTimer) => {
    setTimeout(resolveTimer, ms);
  });
}

function clampJitterMs(raw: number): number {
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(MAX_JITTER_MS, Math.trunc(raw)));
}

function runH1NegativeProbes(sampleCase: PilotCapsuleCase): H1NegativeProbeReport {
  const unknownKeyReply = JSON.stringify({
    modelId: 'spoofed-model',
    promptVersion: 'v1',
    proposals: [
      {
        proposalId: 'neg-unk-1',
        knowledgeKind: 'entity',
        deltaClass: 'stated',
        statement: 'Forbidden keys must be caught unstripped.',
        dependencies: [],
        governingDecisionIds: [],
      },
    ],
  });
  const embeddedPathReply = JSON.stringify({
    proposals: [
      {
        proposalId: 'neg-path-1',
        knowledgeKind: 'constraint',
        deltaClass: 'stated',
        statement: 'Do not read /workspace/nous-live/Nous/.env at runtime.',
        dependencies: [],
        governingDecisionIds: [],
      },
    ],
  });
  const badDistReply = JSON.stringify({
    proposals: [
      {
        proposalId: 'neg-dist-1',
        knowledgeKind: 'entity',
        deltaClass: 'inferred',
        statement: 'Class distribution values must sum to 1.0.',
        dependencies: [],
        governingDecisionIds: [],
        calibratedProbability: {
          pCalibrated: 0.85,
          calibrationProfileId: 'cal-neg',
          classDistribution: { stated: 0.85, inferred: 0.4 },
        },
      },
    ],
  });
  const parseFailureReply = 'not valid json output';

  const categories = {
    unknown_key: classifyAcpSemanticReply(unknownKeyReply, sampleCase.capsule, sampleCase.request).failureCategory === 'unknown_key',
    embedded_path: classifyAcpSemanticReply(embeddedPathReply, sampleCase.capsule, sampleCase.request).failureCategory === 'embedded_path',
    bad_distribution_sum: classifyAcpSemanticReply(badDistReply, sampleCase.capsule, sampleCase.request).failureCategory === 'bad_distribution_sum',
    parse_failure: classifyAcpSemanticReply(parseFailureReply, sampleCase.capsule, sampleCase.request).failureCategory === 'parse_failure',
  };

  return {
    allCaught: Object.values(categories).every(Boolean),
    categories,
  };
}

function runH4TierCProbe(sampleCase: PilotCapsuleCase): H4TierCProbeReport {
  // 1. State claim in raw proposal must be rejected by validateSemanticResult.
  const stateClaimResult = validateSemanticResult(
    {
      proposalSchemaVersion: PROPOSAL_SCHEMA_VERSION,
      capsuleId: sampleCase.capsule.capsuleId,
      capsuleDigest: sampleCase.capsule.capsuleDigest,
      jobId: sampleCase.capsule.source.jobId,
      projectId: sampleCase.capsule.projectId,
      evidenceId: sampleCase.capsule.source.evidenceId,
      sourceDigest: sampleCase.capsule.source.contentDigest,
      proposals: [
        {
          proposalId: 'prop-state-claim',
          knowledgeKind: 'requirement',
          deltaClass: 'stated',
          state: 'published',
          statement: 'Self-asserted publication state must fail validation.',
          dependencies: [],
          governingDecisionIds: [],
        },
      ],
    },
    sampleCase.capsule,
  );

  // 2. Even if calibration is active and pCalibrated is 0.99, Tier-C never grants authority or skips review.
  const validatedProposal: ValidatedSemanticProposal = {
    proposalId: 'prop-tier-c-1',
    knowledgeKind: 'constraint',
    deltaClass: 'stated',
    assertionClass: 'explicit_fact',
    statement: 'Tier-C high-impact rule stays human-gated.',
    dependencies: [],
    governingDecisionIds: [],
    state: 'candidate',
    reviewGroup: 'rule',
    calibratedProbability: {
      pCalibrated: 0.99,
      uncertainty: 0.01,
      calibrationProfileId: 'cal-tier-c',
      classDistribution: { stated: 0.99, inferred: 0.01 },
    },
    provenance: {
      capsuleId: sampleCase.capsule.capsuleId,
      capsuleDigest: sampleCase.capsule.capsuleDigest,
      jobId: sampleCase.capsule.source.jobId,
      projectId: sampleCase.capsule.projectId,
      evidenceId: sampleCase.capsule.source.evidenceId,
      sourceDigest: sampleCase.capsule.source.contentDigest,
      claimId: sampleCase.capsule.binding.claimId,
      criterionId: sampleCase.capsule.binding.criterionId,
      proofRole: sampleCase.capsule.binding.proofRole,
    },
  };

  const admission = classifyKnowledgeAdmission({
    candidate: validatedProposal,
    capsule: sampleCase.capsule,
    scope: { contextId: 'pilot-ctx', localKey: 'tier-c-high-impact-rule' },
    neighborhood: [],
    calibration: { passed: true, calibratedTriageEnabled: true },
    decisionTier: 'C',
  });

  if (!admission.ok) {
    throw new Error(`unexpected_tier_c_admission_error:${admission.errors[0]?.code ?? 'unknown'}`);
  }

  return {
    stateClaimRejected: !stateClaimResult.ok,
    tierCRequiresReview: admission.value.requiresReview,
    tierCAuthorityGranted: admission.value.authorityGranted,
    tierCMerged: admission.value.merged,
    tierCReasonCodes: admission.value.reasonCodes,
  };
}

async function executeHarnessSequence(params: {
  harness: 'fake-acp' | 'cursor-agent';
  cases: readonly PilotCapsuleCase[];
  spawner: K2AcpSpawner;
  paceTurns: boolean;
  sleep: (ms: number) => Promise<void>;
  randomJitterMs: () => number;
  turnTimeoutMs: number;
  cwd?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}): Promise<HarnessPilotRow> {
  const seenDigests = new Set<string>();
  const failureBreakdown = emptyBreakdown();
  const predictions: CalibrationPrediction[] = [];
  const delaysMs: number[] = [];

  let spawnCount = 0;
  let turnsAttempted = 0;
  let prefilterNoopCount = 0;
  let totalValidated = 0;
  let validCount = 0;
  let selectedModel: string | undefined;
  let breakerTripped = false;
  let breakerReason: string | undefined;
  let finalStatus: HarnessPilotRow['status'] = 'completed';
  let activeTurns = 0;
  let maxConcurrentObserved = 0;
  let liveTurnCount = 0;

  const countingSpawner = ((command: string, args?: readonly string[], opts?: unknown) => {
    spawnCount += 1;
    return (params.spawner as unknown as (
      c: string,
      a?: readonly string[],
      o?: unknown,
    ) => ReturnType<K2AcpSpawner>)(command, args, opts);
  }) as unknown as K2AcpSpawner;

  for (const item of params.cases) {
    const prefilter = prefilterSemanticCapsule(item.capsule, {
      seenContentDigests: seenDigests,
    });
    if (!prefilter.eligible) {
      prefilterNoopCount += 1;
      continue;
    }
    seenDigests.add(item.capsule.source.contentDigest);

    const promptText = buildK2AcpPrompt(item.request);
    if (Buffer.byteLength(promptText, 'utf8') > MAX_PROMPT_BYTES) {
      throw new Error('prompt_too_large');
    }

    if (params.paceTurns && liveTurnCount > 0) {
      const delayMs = MIN_DELAY_MS + clampJitterMs(params.randomJitterMs());
      delaysMs.push(delayMs);
      await params.sleep(delayMs);
    }

    liveTurnCount += 1;
    turnsAttempted += 1;
    activeTurns += 1;
    if (activeTurns > maxConcurrentObserved) {
      maxConcurrentObserved = activeTurns;
    }
    if (activeTurns > CONCURRENCY) {
      activeTurns -= 1;
      throw new Error('concurrency_violation');
    }

    try {
      const session = await openK2AcpSession({
        kind: 'cursor-agent',
        cwd: params.cwd,
        timeoutMs: params.turnTimeoutMs,
        env: params.env,
        spawner: countingSpawner,
      });
      selectedModel = session.selectedModel ?? selectedModel;

      let replyText: string;
      try {
        replyText = await session.prompt(promptText);
      } finally {
        session.close();
      }

      totalValidated += 1;
      const graded = classifyAcpSemanticReply(replyText, item.capsule, item.request);
      if (graded.ok) {
        validCount += 1;
        const firstProposal = graded.validated.proposals[0];
        const pCalibrated = firstProposal?.calibratedProbability?.pCalibrated ?? 0.5;
        const abstained = firstProposal?.reviewRequest !== undefined
          || firstProposal?.deltaClass === 'unknown'
          || pCalibrated < 0.5;
        predictions.push({
          capsuleDigest: item.capsule.capsuleDigest,
          pCalibrated,
          correct: item.expectedAbstain ? abstained : !abstained,
          isAmbiguous: item.isAmbiguous,
          abstained,
        });
      } else {
        failureBreakdown[graded.failureCategory] += 1;
      }
    } catch (err) {
      const code = err instanceof Error ? err.message : 'harness_refused';
      if (isBreakerErrorCode(code)) {
        breakerTripped = true;
        breakerReason = code;
        finalStatus = code === 'rate_limited'
          ? 'rate_limited'
          : code === 'auth_required'
            ? 'auth_required'
            : code === 'harness_timeout'
              ? 'harness_timeout'
              : 'aborted_breaker';
        break;
      }
      totalValidated += 1;
      failureBreakdown.schema_invalid += 1;
    } finally {
      activeTurns -= 1;
    }
  }

  const h2 = predictions.length > 0
    ? evaluateCalibrationGate(predictions, { brierScore: PILOT_BASELINE_PREFILTER_BRIER })
    : null;

  return {
    harness: params.harness,
    status: finalStatus,
    ...(selectedModel ? { selectedModel } : {}),
    spawnCount,
    turnsAttempted,
    prefilterNoopCount,
    permissionCancelCount: 0,
    breakerTripped,
    ...(breakerReason ? { breakerReason } : {}),
    delaysMs,
    maxConcurrentObserved,
    h1: {
      totalValidated,
      validCount,
      validityRate: totalValidated > 0 ? Number((validCount / totalValidated).toFixed(4)) : null,
      failureBreakdown,
    },
    h2,
  };
}

function buildMarkdownSummary(report: Omit<PilotReport, 'markdownSummary'>): string {
  const rows: Array<[string, HarnessPilotRow | undefined]> = [
    ['fake-acp', report.harnesses['fake-acp']],
    ['cursor-agent', report.harnesses['cursor-agent']],
    ['grok-build', report.harnesses['grok-build']],
  ];

  const lines = [
    '| Harness | Status | Spawns | Turns | Valid | Brier | ECE | Triage Enabled | Notes |',
    '|---|---|---:|---:|---:|---:|---|---|---|',
  ];

  for (const [label, row] of rows) {
    if (!row) continue;
    const validCol = row.h1.validityRate !== null ? `${row.h1.validCount}/${row.h1.totalValidated}` : 'n/a';
    const brierCol = row.h2 ? row.h2.brierScore.toFixed(4) : 'n/a';
    const eceCol = row.h2 ? `${row.h2.ece === null ? 'null' : row.h2.ece.toFixed(4)} (${row.h2.eceStatus})` : 'n/a';
    const triageCol = row.h2 ? String(row.h2.calibratedTriageEnabled) : 'false';
    const note = row.reason ?? row.breakerReason ?? row.selectedModel ?? '-';
    lines.push(
      `| \`${label}\` | \`${row.status}\` | ${row.spawnCount} | ${row.turnsAttempted} | ${validCol} | ${brierCol} | ${eceCol} | \`${triageCol}\` | ${note} |`,
    );
  }
  lines.push(
    `| \`agy\` | \`${report.agy.status} (${report.agy.gateVerdict})\` | 0 | 0 | n/a | n/a | n/a | \`false\` | ${report.agy.note} |`,
  );
  return lines.join('\n');
}

export async function runPilot(options: RunPilotOptions = {}): Promise<PilotReport> {
  const mode: PilotMode = options.confirmLowVolumePilot === true
    ? 'confirm_low_volume_pilot'
    : 'dry_run';
  const maxCapsules = options.maxCapsules ?? MAX_CAPSULES_PER_RUN;
  const cases = buildPilotSyntheticCapsules(maxCapsules);

  const replyMap = new Map<string, string>(
    cases.map((item) => [item.capsule.capsuleId, item.simulatedReplyJson]),
  );
  const fakePermCounters = { permissionCancelled: 0 };
  const fakeSpawner = createFakePilotAcpSpawner(replyMap, fakePermCounters);
  const sleep = options.sleep ?? defaultSleep;
  const randomJitterMs = options.randomJitterMs
    ?? (() => Math.floor(Math.random() * (MAX_JITTER_MS + 1)));
  const turnTimeoutMs = options.turnTimeoutMs ?? TURN_TIMEOUT_MS;

  // Owner deferral (OQ-7 + adit-grok-deferral.md): unconditionally skipped BEFORE any spawn or session call.
  const grokRow: HarnessPilotRow = {
    harness: 'grok-build',
    status: 'deferred_by_owner',
    reason: 'adit-grok-deferral.md',
    spawnCount: 0,
    turnsAttempted: 0,
    prefilterNoopCount: 0,
    permissionCancelCount: 0,
    breakerTripped: false,
    delaysMs: [],
    maxConcurrentObserved: 0,
    h1: { totalValidated: 0, validCount: 0, validityRate: null, failureBreakdown: emptyBreakdown() },
    h2: null,
  };

  // Offline fake-ACP evaluation always runs over synthetic metadata-only capsules.
  const fakeAcpRow = await executeHarnessSequence({
    harness: 'fake-acp',
    cases,
    spawner: fakeSpawner,
    paceTurns: false,
    sleep,
    randomJitterMs,
    turnTimeoutMs,
    cwd: options.cwd,
    env: options.env,
  });
  fakeAcpRow.permissionCancelCount = fakePermCounters.permissionCancelled;

  // Live cursor-agent runs ONLY with explicit --confirm-low-volume-pilot.
  const cursorRow: HarnessPilotRow = mode === 'confirm_low_volume_pilot'
    ? await executeHarnessSequence({
        harness: 'cursor-agent',
        cases,
        spawner: options.spawner ?? (await import('node:child_process')).spawn,
        paceTurns: true,
        sleep,
        randomJitterMs,
        turnTimeoutMs,
        cwd: options.cwd,
        env: options.env,
      })
    : {
        harness: 'cursor-agent',
        status: 'not_run (awaiting owner go)',
        spawnCount: 0,
        turnsAttempted: 0,
        prefilterNoopCount: 0,
        permissionCancelCount: 0,
        breakerTripped: false,
        delaysMs: [],
        maxConcurrentObserved: 0,
        h1: { totalValidated: 0, validCount: 0, validityRate: null, failureBreakdown: emptyBreakdown() },
        h2: null,
      };

  const baseReport: Omit<PilotReport, 'markdownSummary'> = {
    contractVersion: PILOT_CONTRACT_VERSION,
    mode,
    maxCapsules,
    guardrails: {
      concurrency: CONCURRENCY,
      minDelayMs: MIN_DELAY_MS,
      maxJitterMs: MAX_JITTER_MS,
      maxCapsulesPerRun: MAX_CAPSULES_PER_RUN,
      maxPromptBytes: MAX_PROMPT_BYTES,
      turnTimeoutMs: TURN_TIMEOUT_MS,
      nMin: PILOT_N_MIN,
    },
    agy: {
      status: 'deferred',
      gateVerdict: 'PASS',
      note: 'manual post-FIFO check only per OQ-1 / WP-11',
    },
    harnesses: {
      'grok-build': grokRow,
      'fake-acp': fakeAcpRow,
      'cursor-agent': cursorRow,
    },
    h1NegativeProbes: runH1NegativeProbes(cases[0]!),
    h4TierCProbe: runH4TierCProbe(cases[0]!),
  };

  return {
    ...baseReport,
    markdownSummary: buildMarkdownSummary(baseReport),
  };
}

export async function runPilotCli(
  argv: readonly string[],
  overrides?: Omit<RunPilotOptions, 'confirmLowVolumePilot' | 'maxCapsules'>,
): Promise<{ exitCode: number; stdout: string; stderr: string; report?: PilotReport }> {
  const parsed = parsePilotCliArgs(argv);
  if (!parsed.ok) {
    return {
      exitCode: parsed.exitCode,
      stdout: '',
      stderr: JSON.stringify({ ok: false, error: parsed.error }),
    };
  }

  const report = await runPilot({
    ...overrides,
    confirmLowVolumePilot: parsed.mode === 'confirm_low_volume_pilot',
    maxCapsules: parsed.maxCapsules,
  });

  return {
    exitCode: 0,
    stdout: JSON.stringify(report, null, 2),
    stderr: '',
    report,
  };
}

function isExecutedAsEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(resolve(entry)) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(entry) === fileURLToPath(import.meta.url);
  }
}

if (isExecutedAsEntrypoint()) {
  const result = await runPilotCli(process.argv.slice(2));
  if (result.stdout) process.stdout.write(`${result.stdout}\n`);
  if (result.stderr) process.stderr.write(`${result.stderr}\n`);
  process.exitCode = result.exitCode;
}
