import {
  ANTI_HALU_CORE_TOOLS,
  SOFT_DEPRECATED_TOOLS,
  TOOLS,
} from '../../mcp/tool-schemas.js';
import { containsBareSecret } from '../security/redaction.js';

export const LIFECYCLE_CONTRACT_VERSION = '1' as const;
export const OMNI_EXPERIMENT_CONTRACT_VERSION = '2' as const;

export type ContractError = { code: string; field?: string; message: string };
export type ContractResult = { ok: true } | { ok: false; errors: ContractError[] };

const ok = (): ContractResult => ({ ok: true });
const fail = (errors: ContractError[]): ContractResult => ({ ok: false, errors });
export const ID_RE = /^[A-Za-z0-9_.:-]{1,160}$/;
const DIGEST_RE = /^[0-9a-f]{32,128}$/i;
// Normalized (lowercase, separators stripped) so snake_case/camelCase host adapter spellings collapse.
const RAW_KEY_PREFIXES = [
  'transcript',
  'tooloutput',
  'stdout',
  'stderr',
  'rawoutput',
  'prompttext',
  'toolresponse',
  'toolresult',
  'lastassistantmessage',
  'sourcecode',
  'filecontent',
  'assistantmessage',
  'prompt',
  'diff',
  'log',
] as const;
const RAW_KEY_EXACT = new Set([
  'transcripts',
  'tooloutputs',
  'toolresponses',
  'toolresults',
  'rawoutputs',
  'sourcecode',
  'sourcecodes',
  'filecontent',
  'filecontents',
  'assistantmessage',
  'assistantmessages',
  'lastassistantmessages',
  'prompt',
  'prompts',
  'logs',
  'diff',
  'diffs',
]);
const RAW_KEY_BODY_SUFFIXES = [
  'body',
  'content',
  'excerpt',
  'output',
  'raw',
  'tail',
  'text',
] as const;
const normalizeKey = (key: string): string => key.toLowerCase().replace(/[^a-z0-9]/g, '');
const PAYLOAD_MAX_BYTES = 10 * 1024;
const PAYLOAD_MAX_DEPTH = 100;
const POINTER_URI_MAX_CHARS = 2048;
const ORCHESTRATION_PROMPT_MAX_BYTES = 32 * 1024;
const ORCHESTRATION_TASK_MAX_COUNT = 100;
export const PAYLOAD_CYCLE = Symbol('lifecycle-contract-cycle');
export const PAYLOAD_TOO_DEEP = Symbol('lifecycle-contract-depth');

export const PLAN_STATES = ['proposed', 'approved', 'active', 'blocked', 'verified', 'achieved', 'stale', 'superseded'] as const;
export type PlanState = (typeof PLAN_STATES)[number];

export const ACCEPTANCE_CLOSURE_CLASSES = ['deterministic', 'pm_review', 'security_review', 'legal_review'] as const;
export type AcceptanceClosureClass = (typeof ACCEPTANCE_CLOSURE_CLASSES)[number];

export const EVENT_SOURCES = ['claude-code-hook', 'nous-worker', 'nous-mcp', 'pm-controller'] as const;
export const EVENT_CLASSES = ['RAW_EVENT', 'INSIGHT_EVENT', 'DECISION_EVENT', 'ACTION_EVENT', 'FEEDBACK_EVENT', 'POLICY_PROPOSAL_EVENT', 'CALIBRATION_EVENT'] as const;
export const TRUST_LEVELS = ['low', 'medium', 'high', 'canonical'] as const;

export const FINGERPRINT_KINDS = ['plan_version', 'decision_authority', 'git_head', 'worktree', 'files', 'evidence', 'graphify', 'capsule_digest'] as const;
export const POINTER_SCHEMES = ['nous', 'case', 'artifact', 'git', 'omni-rewind'] as const;
export const POINTER_TRUST = ['artifact', 'evidence', 'continuity', 'structure', 'ephemeral'] as const;
export const POINTER_FRESHNESS = ['current', 'stale_risk', 'stale', 'missing'] as const;

export const DISPOSITIONS = ['PUBLIC_CONTROL', 'POWER_USER', 'CORE_INTERNAL', 'HOST_NATIVE', 'HOOK_EVENT', 'WORKER_JOB', 'MODE_MERGED', 'OPTIONAL_ADAPTER', 'REMOVED'] as const;
export type Disposition = (typeof DISPOSITIONS)[number];

export const FACADE_NAMES = ['route_request', 'authorize_action', 'workspace', 'authority', 'answer_guard', 'repo', 'graph', 'evidence', 'memory', 'orchestrate', 'submit_result', 'job_status'] as const;
export type FacadeName = (typeof FACADE_NAMES)[number];

/** Single source of truth: validator and published orchestrate schema. */
export const ISOLATION_MODES = ['none', 'worktree'] as const;
export type IsolationMode = (typeof ISOLATION_MODES)[number];

function pushId(errors: ContractError[], field: string, value: unknown, required = true): void {
  if (value === null || value === undefined || value === '') {
    if (required) errors.push({ code: 'LCE_ID_EMPTY', field, message: `${field} is required` });
    return;
  }
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    errors.push({ code: 'LCE_ID_FORMAT', field, message: `${field} has an invalid format` });
  }
}

function validTime(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));
}

function rawKey(key: string): boolean {
  const normalized = normalizeKey(key);
  if (RAW_KEY_EXACT.has(normalized)) return true;
  return RAW_KEY_PREFIXES.some((prefix) => {
    if (!normalized.startsWith(prefix)) return false;
    const suffix = normalized.slice(prefix.length);
    return suffix === '' || RAW_KEY_BODY_SUFFIXES.some((body) => suffix.startsWith(body));
  });
}

// Bounded, cycle-safe traversal: untrusted host payloads may be circular and must fail closed, never throw/hang.
export function findForbiddenPayloadKey(value: unknown):
  | string
  | typeof PAYLOAD_CYCLE
  | typeof PAYLOAD_TOO_DEEP
  | null {
  if (!value || typeof value !== 'object') return null;
  const active = new WeakSet<object>();
  const done = new WeakSet<object>();
  const stack: Array<{ value: object; depth: number; exit: boolean }> = [
    { value: value as object, depth: 0, exit: false },
  ];

  while (stack.length) {
    const current = stack.pop()!;
    if (current.exit) {
      active.delete(current.value);
      done.add(current.value);
      continue;
    }
    if (current.depth > PAYLOAD_MAX_DEPTH) return PAYLOAD_TOO_DEEP;
    if (active.has(current.value)) return PAYLOAD_CYCLE;
    if (done.has(current.value)) continue;
    active.add(current.value);
    stack.push({ ...current, exit: true });

    const entries: Array<[string | null, unknown]> = Array.isArray(current.value)
      ? current.value.map((item) => [null, item])
      : Object.entries(current.value as Record<string, unknown>);
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const [key, nested] = entries[index];
      if (key && rawKey(key)) return key;
      if (nested && typeof nested === 'object') {
        stack.push({ value: nested as object, depth: current.depth + 1, exit: false });
      }
    }
  }
  return null;
}

// JSON.stringify throws on circular structures; measure size defensively instead of assuming a plain tree.
function payloadByteSize(payload: unknown): number | null {
  try {
    return Buffer.byteLength(JSON.stringify(payload) ?? '', 'utf8');
  } catch {
    return null;
  }
}

export type EvidencePointer = {
  uri: string;
  trust: (typeof POINTER_TRUST)[number];
  freshness: (typeof POINTER_FRESHNESS)[number];
  durable: boolean;
  maySupportCurrentState: boolean;
};

export function validatePointer(pointer: EvidencePointer): ContractResult {
  const errors: ContractError[] = [];
  const uri = typeof pointer?.uri === 'string' ? pointer.uri : '';
  const match = /^([a-z-]+):\/\/(.+)$/.exec(uri);
  if (!match || !(POINTER_SCHEMES as readonly string[]).includes(match[1])) {
    errors.push({ code: 'LCE_POINTER_SCHEME_UNKNOWN', field: 'uri', message: 'unknown or empty pointer URI' });
  }
  if (uri.length > POINTER_URI_MAX_CHARS) {
    errors.push({ code: 'LCE_POINTER_URI_TOO_LONG', field: 'uri', message: 'pointer URI exceeds 2048 characters' });
  }
  if (uri && containsBareSecret(uri)) {
    errors.push({ code: 'LCE_POINTER_SECRET_FORBIDDEN', field: 'uri', message: 'pointer URI cannot contain secret material' });
  }
  if (!(POINTER_TRUST as readonly string[]).includes(pointer.trust)) {
    errors.push({ code: 'LCE_POINTER_TRUST_UNKNOWN', field: 'trust', message: 'unknown pointer trust class' });
  }
  if (!(POINTER_FRESHNESS as readonly string[]).includes(pointer.freshness)) {
    errors.push({ code: 'LCE_POINTER_FRESHNESS_UNKNOWN', field: 'freshness', message: 'unknown pointer freshness' });
  }
  if (match?.[1] === 'omni-rewind' && pointer.durable) {
    errors.push({ code: 'LCE_POINTER_EPHEMERAL_DURABLE', field: 'durable', message: 'Omni rewind pointers are not durable evidence' });
  }
  if ((pointer.trust === 'continuity' || pointer.trust === 'structure' || pointer.trust === 'ephemeral') && pointer.maySupportCurrentState) {
    errors.push({ code: 'LCE_POINTER_CURRENT_STATE_FORBIDDEN', field: 'maySupportCurrentState', message: 'this trust class cannot prove current state' });
  }
  return errors.length ? fail(errors) : ok();
}

export type Requirement = { requirementId: string; title: string };
export type AcceptanceCriterion = {
  acceptanceId: string;
  requirementId: string;
  required: boolean;
  closureClass: AcceptanceClosureClass;
  status: 'open' | 'verified' | 'rejected' | 'stale';
  approvalStatus: 'not_required' | 'pending' | 'approved' | 'rejected';
  blockers: string[];
  evidence: EvidencePointer[];
};
export type LifecyclePlan = {
  schemaVersion: string;
  planId: string;
  planVersion: string;
  state: PlanState;
  requirements: Requirement[];
  acceptanceCriteria: AcceptanceCriterion[];
};

export function validateLifecyclePlan(plan: LifecyclePlan): ContractResult {
  const errors: ContractError[] = [];
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    return fail([{ code: 'LCE_PLAN_INVALID', message: 'plan must be an object' }]);
  }
  if (plan.schemaVersion !== LIFECYCLE_CONTRACT_VERSION) errors.push({ code: 'LCE_SCHEMA_VERSION_UNKNOWN', field: 'schemaVersion', message: 'unsupported lifecycle schema version' });
  pushId(errors, 'planId', plan.planId);
  pushId(errors, 'planVersion', plan.planVersion);
  if (!(PLAN_STATES as readonly string[]).includes(plan.state)) errors.push({ code: 'LCE_PLAN_STATE_UNKNOWN', field: 'state', message: 'unknown plan state' });

  const requirements = Array.isArray(plan.requirements) ? plan.requirements : [];
  if (!Array.isArray(plan.requirements)) errors.push({ code: 'LCE_REQUIREMENTS_INVALID', field: 'requirements', message: 'requirements must be an array' });
  const requirementIds = new Set<string>();
  for (const requirement of requirements) {
    if (!requirement || typeof requirement !== 'object' || Array.isArray(requirement)) {
      errors.push({ code: 'LCE_REQUIREMENT_INVALID', field: 'requirements', message: 'requirement must be an object' });
      continue;
    }
    pushId(errors, 'requirementId', requirement.requirementId);
    if (requirementIds.has(requirement.requirementId)) errors.push({ code: 'LCE_REQUIREMENT_DUPLICATE', field: 'requirementId', message: `duplicate requirement ${requirement.requirementId}` });
    requirementIds.add(requirement.requirementId);
  }

  const criteria = Array.isArray(plan.acceptanceCriteria) ? plan.acceptanceCriteria : [];
  if (!Array.isArray(plan.acceptanceCriteria)) errors.push({ code: 'LCE_ACCEPTANCE_INVALID', field: 'acceptanceCriteria', message: 'acceptance criteria must be an array' });
  const acceptanceIds = new Set<string>();
  const closing = plan.state === 'verified' || plan.state === 'achieved';
  for (const criterion of criteria) {
    if (!criterion || typeof criterion !== 'object' || Array.isArray(criterion)) {
      errors.push({ code: 'LCE_ACCEPTANCE_INVALID', field: 'acceptanceCriteria', message: 'acceptance criterion must be an object' });
      continue;
    }
    pushId(errors, 'acceptanceId', criterion.acceptanceId);
    if (acceptanceIds.has(criterion.acceptanceId)) errors.push({ code: 'LCE_ACCEPTANCE_DUPLICATE', field: 'acceptanceId', message: `duplicate acceptance ${criterion.acceptanceId}` });
    acceptanceIds.add(criterion.acceptanceId);
    if (!requirementIds.has(criterion.requirementId)) errors.push({ code: 'LCE_ACCEPTANCE_REQUIREMENT_UNKNOWN', field: 'requirementId', message: `unknown requirement ${criterion.requirementId}` });
    if (!(ACCEPTANCE_CLOSURE_CLASSES as readonly string[]).includes(criterion.closureClass)) errors.push({ code: 'LCE_ACCEPTANCE_CLASS_UNKNOWN', field: 'closureClass', message: 'unknown acceptance closure class' });
    if (!Array.isArray(criterion.evidence)) {
      errors.push({ code: 'LCE_ACCEPTANCE_EVIDENCE_INVALID', field: criterion.acceptanceId, message: 'acceptance evidence must be an array' });
    } else {
      for (const pointer of criterion.evidence) {
        if (!pointer || typeof pointer !== 'object' || Array.isArray(pointer)) {
          errors.push({ code: 'LCE_POINTER_INVALID', field: criterion.acceptanceId, message: 'evidence pointer must be an object' });
          continue;
        }
        const result = validatePointer(pointer);
        if (!result.ok) errors.push(...result.errors);
      }
    }
    if (!Array.isArray(criterion.blockers)) errors.push({ code: 'LCE_ACCEPTANCE_BLOCKERS_INVALID', field: criterion.acceptanceId, message: 'acceptance blockers must be an array' });
    if (closing && criterion.required) {
      if (criterion.status !== 'verified') errors.push({ code: 'LCE_ACCEPTANCE_NOT_VERIFIED', field: criterion.acceptanceId, message: 'required acceptance is not verified' });
      if (!Array.isArray(criterion.evidence) || criterion.evidence.length === 0 || criterion.evidence.some((pointer) => !pointer?.durable || pointer.freshness !== 'current')) {
        errors.push({ code: 'LCE_ACCEPTANCE_EVIDENCE_REQUIRED', field: criterion.acceptanceId, message: 'current durable evidence is required' });
      }
      if (!Array.isArray(criterion.blockers) || criterion.blockers.length) errors.push({ code: 'LCE_ACCEPTANCE_BLOCKED', field: criterion.acceptanceId, message: 'acceptance has open blockers' });
      if (criterion.closureClass !== 'deterministic' && criterion.approvalStatus !== 'approved') {
        errors.push({ code: 'LCE_ACCEPTANCE_APPROVAL_OPEN', field: criterion.acceptanceId, message: 'explicit approval is required' });
      }
    }
  }
  return errors.length ? fail(errors) : ok();
}

export type EventSubject = { type: string; id: string };
export type LifecycleEventEnvelope = {
  schemaVersion: string;
  idempotencyKey: string;
  projectId: string;
  sessionId: string;
  taskId?: string | null;
  runId?: string | null;
  hostEventId: string;
  eventClass: (typeof EVENT_CLASSES)[number];
  source: (typeof EVENT_SOURCES)[number];
  type: string;
  subject: EventSubject;
  generation: number;
  trustLevel: (typeof TRUST_LEVELS)[number];
  causationId?: string | null;
  correlationId: string;
  occurredAt: string;
  receivedAt: string;
  payload: Record<string, unknown>;
};

export function validateEventEnvelope(envelope: LifecycleEventEnvelope): ContractResult {
  const errors: ContractError[] = [];
  if (envelope.schemaVersion !== LIFECYCLE_CONTRACT_VERSION) errors.push({ code: 'LCE_SCHEMA_VERSION_UNKNOWN', field: 'schemaVersion', message: 'unsupported event schema version' });
  for (const [field, value, required] of [
    ['projectId', envelope.projectId, true],
    ['sessionId', envelope.sessionId, true],
    ['taskId', envelope.taskId, false],
    ['runId', envelope.runId, false],
    ['hostEventId', envelope.hostEventId, true],
    ['correlationId', envelope.correlationId, true],
    ['causationId', envelope.causationId, false],
    ['subject.id', envelope.subject?.id, true],
  ] as const) pushId(errors, field, value, required);
  if (typeof envelope.idempotencyKey !== 'string' || !ID_RE.test(envelope.idempotencyKey)) errors.push({ code: 'LCE_EVENT_IDEMPOTENCY_INVALID', field: 'idempotencyKey', message: 'invalid idempotency key' });
  if (typeof envelope.type !== 'string' || envelope.type.length < 1 || envelope.type.length > 80) errors.push({ code: 'LCE_EVENT_TYPE_INVALID', field: 'type', message: 'event type must be 1-80 characters' });
  if (typeof envelope.subject?.type !== 'string' || envelope.subject.type.length < 1 || envelope.subject.type.length > 40) errors.push({ code: 'LCE_SUBJECT_TYPE_INVALID', field: 'subject.type', message: 'subject type must be 1-40 characters' });
  if (!(EVENT_CLASSES as readonly string[]).includes(envelope.eventClass)) errors.push({ code: 'LCE_EVENT_CLASS_UNKNOWN', field: 'eventClass', message: 'unknown event class' });
  if (!(EVENT_SOURCES as readonly string[]).includes(envelope.source)) errors.push({ code: 'LCE_SOURCE_UNKNOWN', field: 'source', message: 'unknown event source' });
  if (!(TRUST_LEVELS as readonly string[]).includes(envelope.trustLevel)) errors.push({ code: 'LCE_TRUST_UNKNOWN', field: 'trustLevel', message: 'unknown trust level' });
  if (!Number.isInteger(envelope.generation) || envelope.generation < 0) errors.push({ code: 'LCE_EVENT_GENERATION_INVALID', field: 'generation', message: 'generation must be a non-negative integer' });
  if (!validTime(envelope.occurredAt) || !validTime(envelope.receivedAt)) errors.push({ code: 'LCE_TIME_INVALID', message: 'event timestamps must be valid' });

  // Defensive: untrusted host payload may be undefined/non-object/circular. Fail closed with contract error, never throw.
  if (!envelope.payload || typeof envelope.payload !== 'object' || Array.isArray(envelope.payload)) {
    errors.push({ code: 'LCE_PAYLOAD_INVALID', field: 'payload', message: 'event payload must be a non-null object' });
  } else {
    const rawKey = findForbiddenPayloadKey(envelope.payload);
    if (rawKey === PAYLOAD_CYCLE) {
      errors.push({ code: 'LCE_PAYLOAD_CIRCULAR', field: 'payload', message: 'event payload contains circular references' });
    } else if (rawKey === PAYLOAD_TOO_DEEP) {
      errors.push({ code: 'LCE_PAYLOAD_TOO_DEEP', field: 'payload', message: 'event payload exceeds maximum nesting depth' });
    } else if (rawKey) {
      errors.push({ code: 'LCE_PAYLOAD_RAW_FORBIDDEN', field: rawKey, message: 'raw prompt/transcript/output content is forbidden in lifecycle events' });
    }
    const size = payloadByteSize(envelope.payload);
    if (size === null) {
      errors.push({ code: 'LCE_PAYLOAD_UNSERIALIZABLE', field: 'payload', message: 'event payload cannot be serialized' });
    } else if (size > PAYLOAD_MAX_BYTES) {
      errors.push({ code: 'LCE_PAYLOAD_TOO_LARGE', field: 'payload', message: 'event payload exceeds 10 KiB' });
    }
  }
  return errors.length ? fail(errors) : ok();
}

export type DependencyFingerprint = { kind: string; ref: string; digest: string; observedAt: string };
export function validateDependencyFingerprint(fingerprint: DependencyFingerprint): ContractResult {
  const errors: ContractError[] = [];
  if (!(FINGERPRINT_KINDS as readonly string[]).includes(fingerprint.kind)) errors.push({ code: 'LCE_FINGERPRINT_KIND_UNKNOWN', field: 'kind', message: 'unknown fingerprint kind' });
  if (!fingerprint.ref) errors.push({ code: 'LCE_FINGERPRINT_REF_EMPTY', field: 'ref', message: 'fingerprint ref is required' });
  if (!DIGEST_RE.test(fingerprint.digest)) errors.push({ code: 'LCE_FINGERPRINT_DIGEST_INVALID', field: 'digest', message: 'fingerprint digest must be hexadecimal' });
  if (!validTime(fingerprint.observedAt)) errors.push({ code: 'LCE_TIME_INVALID', field: 'observedAt', message: 'invalid fingerprint timestamp' });
  return errors.length ? fail(errors) : ok();
}

export type OrchestrationTask = {
  taskId: string;
  role: string;
  prompt: string;
  dependsOn: string[];
  capabilityRequirements: string[];
  outputSchemaVersion: string;
};
export type OrchestrationPlan = {
  schemaVersion: string;
  planId: string;
  planVersion: string;
  capabilityRequirements: string[];
  tasks: OrchestrationTask[];
  isolation: { owner: 'host' | 'orchestrator'; mode: IsolationMode };
  reviewPolicy: { requireReview: boolean; judgeMode: 'heuristic' | 'llm' | 'hybrid' };
  stopConditions: string[];
};

function hasCycle(tasks: OrchestrationTask[]): boolean {
  const graph = new Map(tasks.map((task) => [task.taskId, task.dependsOn]));
  const active = new Set<string>();
  const done = new Set<string>();
  const visit = (id: string): boolean => {
    if (active.has(id)) return true;
    if (done.has(id)) return false;
    active.add(id);
    for (const dependency of graph.get(id) ?? []) if (visit(dependency)) return true;
    active.delete(id);
    done.add(id);
    return false;
  };
  return [...graph.keys()].some(visit);
}

export function validateOrchestrationPlan(plan: OrchestrationPlan): ContractResult {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    return fail([{ code: 'LCE_PLAN_INVALID', message: 'orchestration plan must be an object' }]);
  }
  const errors: ContractError[] = [];
  if (plan.schemaVersion !== LIFECYCLE_CONTRACT_VERSION) errors.push({ code: 'LCE_SCHEMA_VERSION_UNKNOWN', field: 'schemaVersion', message: 'unsupported orchestration schema version' });
  pushId(errors, 'planId', plan.planId);
  pushId(errors, 'planVersion', plan.planVersion);
  if (!plan.isolation || typeof plan.isolation !== 'object' || plan.isolation.owner !== 'host') {
    errors.push({ code: 'LCE_ISOLATION_OWNER_INVALID', field: 'isolation.owner', message: 'the host must own worktree isolation' });
  }
  if (!(ISOLATION_MODES as readonly string[]).includes(plan.isolation?.mode)) {
    errors.push({ code: 'LCE_ISOLATION_MODE_INVALID', field: 'isolation.mode', message: 'unknown isolation mode' });
  }
  if (
    !plan.reviewPolicy
    || typeof plan.reviewPolicy !== 'object'
    || typeof plan.reviewPolicy.requireReview !== 'boolean'
    || !['heuristic', 'llm', 'hybrid'].includes(plan.reviewPolicy.judgeMode)
  ) {
    errors.push({ code: 'LCE_REVIEW_POLICY_INVALID', field: 'reviewPolicy', message: 'invalid orchestration review policy' });
  }
  if (!Array.isArray(plan.capabilityRequirements) || plan.capabilityRequirements.some((capability) => typeof capability !== 'string' || !capability.trim())) {
    errors.push({ code: 'LCE_CAPABILITY_INVALID', field: 'capabilityRequirements', message: 'capability requirements must be non-empty strings' });
  }
  if (!Array.isArray(plan.stopConditions) || !plan.stopConditions.length) {
    errors.push({ code: 'LCE_STOP_CONDITIONS_REQUIRED', field: 'stopConditions', message: 'at least one stop condition is required' });
  } else if (plan.stopConditions.some((condition) => typeof condition !== 'string' || !condition.trim())) {
    errors.push({ code: 'LCE_STOP_CONDITIONS_INVALID', field: 'stopConditions', message: 'stop conditions must be non-empty strings' });
  }
  const tasks = Array.isArray(plan.tasks) ? plan.tasks : [];
  if (!Array.isArray(plan.tasks)) {
    errors.push({ code: 'LCE_PLAN_TASKS_INVALID', field: 'tasks', message: 'plan tasks must be an array' });
  } else if (tasks.length === 0) {
    errors.push({ code: 'LCE_PLAN_TASKS_EMPTY', field: 'tasks', message: 'at least one orchestration task is required' });
  } else if (tasks.length > ORCHESTRATION_TASK_MAX_COUNT) {
    errors.push({ code: 'LCE_PLAN_TASKS_TOO_MANY', field: 'tasks', message: 'orchestration task DAG exceeds 100 tasks' });
    return fail(errors);
  }
  const ids = new Set<string>();
  const validTasks: OrchestrationTask[] = [];
  for (const task of tasks) {
    if (!task || typeof task !== 'object' || Array.isArray(task)) {
      errors.push({ code: 'LCE_PLAN_TASK_INVALID', field: 'tasks', message: 'plan task must be an object' });
      continue;
    }
    validTasks.push(task);
    pushId(errors, 'taskId', task.taskId);
    if (ids.has(task.taskId)) errors.push({ code: 'LCE_PLAN_DUPLICATE_TASK', field: 'taskId', message: `duplicate task ${task.taskId}` });
    ids.add(task.taskId);
    if (typeof task.role !== 'string' || !task.role.trim()) errors.push({ code: 'LCE_TASK_ROLE_INVALID', field: task.taskId, message: 'task role is required' });
    if (typeof task.prompt !== 'string' || !task.prompt.trim()) errors.push({ code: 'LCE_TASK_PROMPT_EMPTY', field: task.taskId, message: 'task prompt is required' });
    else if (Buffer.byteLength(task.prompt, 'utf8') > ORCHESTRATION_PROMPT_MAX_BYTES) errors.push({ code: 'LCE_TASK_PROMPT_TOO_LARGE', field: task.taskId, message: 'task prompt exceeds 32 KiB' });
    if (typeof task.outputSchemaVersion !== 'string' || !task.outputSchemaVersion.trim()) errors.push({ code: 'LCE_OUTPUT_SCHEMA_REQUIRED', field: task.taskId, message: 'task output schema is required' });
    if (!Array.isArray(task.dependsOn)) errors.push({ code: 'LCE_TASK_DEPENDENCIES_INVALID', field: task.taskId, message: 'task dependencies must be an array' });
    if (!Array.isArray(task.capabilityRequirements) || task.capabilityRequirements.some((capability) => typeof capability !== 'string' || !capability.trim())) {
      errors.push({ code: 'LCE_CAPABILITY_INVALID', field: task.taskId, message: 'capability requirements must be non-empty strings' });
    }
    if (Array.isArray(task.capabilityRequirements) && Array.isArray(plan.capabilityRequirements)) {
      const declared = new Set(plan.capabilityRequirements);
      for (const capability of task.capabilityRequirements) {
        if (!declared.has(capability)) {
          errors.push({ code: 'LCE_TASK_CAPABILITY_UNDECLARED', field: task.taskId, message: `task requires capability '${capability}' the plan never declares` });
        }
      }
    }
  }
  for (const task of validTasks) {
    for (const dependency of Array.isArray(task.dependsOn) ? task.dependsOn : []) {
      if (!ids.has(dependency)) {
        errors.push({ code: 'LCE_PLAN_DEPENDENCY_UNKNOWN', field: task.taskId, message: `unknown dependency ${dependency}` });
      }
    }
  }
  if (hasCycle(validTasks.filter((task) => Array.isArray(task.dependsOn)))) errors.push({ code: 'LCE_PLAN_CYCLE', message: 'task DAG contains a cycle' });
  return errors.length ? fail(errors) : ok();
}

export type OrchestrationResult = {
  schemaVersion: string;
  planId: string;
  planVersion: string;
  runId: string;
  results: Array<{ taskId: string; status: 'succeeded' | 'failed' | 'blocked' | 'cancelled' | string; output: Record<string, unknown>; evidence: EvidencePointer[] }>;
};

export function validateOrchestrationResult(result: OrchestrationResult, plan?: OrchestrationPlan): ContractResult {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return fail([{ code: 'LCE_RESULT_INVALID', message: 'orchestration result must be an object' }]);
  }
  const errors: ContractError[] = [];
  if (result.schemaVersion !== LIFECYCLE_CONTRACT_VERSION) errors.push({ code: 'LCE_SCHEMA_VERSION_UNKNOWN', field: 'schemaVersion', message: 'unsupported result schema version' });
  pushId(errors, 'runId', result.runId);
  if (plan && result.planId !== plan.planId) {
    errors.push({ code: 'LCE_RESULT_PLAN_MISMATCH', field: 'planId', message: 'result belongs to a different plan' });
  }
  if (plan && result.planVersion !== plan.planVersion) {
    errors.push({ code: 'LCE_RESULT_PLAN_VERSION_MISMATCH', field: 'planVersion', message: 'result belongs to a different plan version' });
  }
  const expected = plan && Array.isArray(plan.tasks)
    ? new Set(plan.tasks.map((task) => task.taskId))
    : null;
  const seen = new Set<string>();
  if (!Array.isArray(result.results)) {
    errors.push({ code: 'LCE_RESULTS_INVALID', field: 'results', message: 'results must be an array' });
    return fail(errors);
  }
  if (result.results.length === 0) {
    errors.push({ code: 'LCE_RESULTS_EMPTY', field: 'results', message: 'at least one task result is required' });
  }
  for (const taskResult of result.results) {
    if (!taskResult || typeof taskResult !== 'object' || Array.isArray(taskResult)) {
      errors.push({ code: 'LCE_RESULT_INVALID', field: 'results', message: 'task result must be an object' });
      continue;
    }
    if (seen.has(taskResult.taskId)) errors.push({ code: 'LCE_RESULT_DUPLICATE_TASK', field: taskResult.taskId, message: 'duplicate task result' });
    seen.add(taskResult.taskId);
    if (expected && !expected.has(taskResult.taskId)) errors.push({ code: 'LCE_RESULT_TASK_UNKNOWN', field: taskResult.taskId, message: 'result task is not in the plan' });
    if (!['succeeded', 'failed', 'blocked', 'cancelled'].includes(taskResult.status)) errors.push({ code: 'LCE_RESULT_STATUS_UNKNOWN', field: taskResult.taskId, message: 'unknown task result status' });
    if (!taskResult.output || typeof taskResult.output !== 'object' || Array.isArray(taskResult.output)) {
      errors.push({ code: 'LCE_RESULT_OUTPUT_INVALID', field: taskResult.taskId, message: 'task result output must be an object' });
    }
    if (!Array.isArray(taskResult.evidence)) {
      errors.push({ code: 'LCE_RESULT_EVIDENCE_INVALID', field: taskResult.taskId, message: 'task result evidence must be an array' });
      continue;
    }
    for (const pointer of taskResult.evidence) {
      if (!pointer || typeof pointer !== 'object' || Array.isArray(pointer)) {
        errors.push({ code: 'LCE_POINTER_INVALID', field: taskResult.taskId, message: 'evidence pointer must be an object' });
        continue;
      }
      const pointerResult = validatePointer(pointer);
      if (!pointerResult.ok) errors.push(...pointerResult.errors);
    }
  }
  return errors.length ? fail(errors) : ok();
}

export type OmniExperimentRecord = {
  schemaVersion: string;
  runId: string;
  taskId?: string;
  attemptId?: string;
  commandClass: string;
  commandDigest: string;
  rawDigest: string;
  exitCode: number;
  terminalState: string;
  bytesBefore: number;
  bytesAfter: number;
  tokensBeforeEstimate: number;
  tokensAfterEstimate: number;
  latencyMs: number;
  signalPreserved: boolean;
  storage: string;
  durablePersistence: string;
  rawRetention: string;
  rewindPointer: EvidencePointer | null;
};

export type OmniExperimentRecordV2 = {
  schemaVersion: typeof OMNI_EXPERIMENT_CONTRACT_VERSION;
  runId: string;
  taskId: string;
  attemptId: string;
  commandClass: string;
  commandDigest: string;
  rawDigest: string;
  exitCode: number;
  terminalState: string;
  bytesBefore: number;
  bytesAfter: number;
  tokensBeforeEstimate: number;
  tokensAfterEstimate: number;
  latencyMs: number;
  signalPreserved: boolean;
  storage: string;
  durablePersistence: string;
  rawRetention: string;
  rewindPointer: EvidencePointer | null;
};

type OmniRecordLike = {
  schemaVersion: string;
  runId: unknown;
  taskId?: unknown;
  attemptId?: unknown;
  commandClass: unknown;
  commandDigest: unknown;
  rawDigest: unknown;
  exitCode: unknown;
  terminalState: unknown;
  bytesBefore: unknown;
  bytesAfter: unknown;
  tokensBeforeEstimate: unknown;
  tokensAfterEstimate: unknown;
  latencyMs: unknown;
  signalPreserved: unknown;
  storage: unknown;
  durablePersistence: unknown;
  rawRetention: unknown;
  rewindPointer: EvidencePointer | null;
};

function validateOmniRecordShared(record: OmniRecordLike, errors: ContractError[]): void {
  if (record.commandClass !== 'test_runner_output') errors.push({ code: 'LCE_OMNI_COMMAND_CLASS_UNKNOWN', field: 'commandClass', message: 'command class is not ratified for MVP' });
  if (typeof record.commandDigest !== 'string' || typeof record.rawDigest !== 'string' || !DIGEST_RE.test(record.commandDigest) || !DIGEST_RE.test(record.rawDigest)) {
    errors.push({ code: 'LCE_FINGERPRINT_DIGEST_INVALID', message: 'Omni digests must be hexadecimal' });
  }
  if (!['succeeded', 'failed', 'killed', 'timeout', 'oom'].includes(record.terminalState as string)) {
    errors.push({ code: 'LCE_OMNI_TERMINAL_STATE_UNKNOWN', field: 'terminalState', message: 'unknown terminal state' });
  }
  for (const [field, value] of Object.entries({
    bytesBefore: record.bytesBefore,
    bytesAfter: record.bytesAfter,
    tokensBeforeEstimate: record.tokensBeforeEstimate,
    tokensAfterEstimate: record.tokensAfterEstimate,
    latencyMs: record.latencyMs,
  })) {
    if (!Number.isFinite(value) || (value as number) < 0) errors.push({ code: 'LCE_OMNI_METRIC_INVALID', field, message: 'Omni metrics must be finite and non-negative' });
  }
  if (record.storage !== 'ephemeral_sqlite' || record.durablePersistence !== 'validated_postgres_metadata' || record.rawRetention !== 'delete_after_gate') {
    errors.push({ code: 'LCE_OMNI_STORAGE_BOUNDARY_INVALID', message: 'Omni hybrid storage boundary is fixed for MVP' });
  }
  if (record.rewindPointer) {
    const pointerResult = validatePointer(record.rewindPointer);
    if (!pointerResult.ok) errors.push(...pointerResult.errors);
  }
}

function validateOmniIdentities(record: OmniRecordLike, fields: ReadonlyArray<'runId' | 'taskId' | 'attemptId'>, errors: ContractError[]): void {
  for (const field of fields) {
    const value = record[field];
    if (typeof value !== 'string' || !ID_RE.test(value)) {
      errors.push({ code: 'LCE_OMNI_IDENTITY_INVALID', field, message: 'Omni identity must match [A-Za-z0-9_.:-]{1,160}' });
    }
  }
}

/**
 * Omni experiment record validator with explicit V1/V2 compatibility.
 * V1 records (schemaVersion '1') must remain parseable/auditable: `runId`
 * required, `taskId`/`attemptId` optional. V2 records (schemaVersion '2')
 * require all three identities. Unknown versions are rejected.
 */
export function validateOmniExperimentRecord(record: OmniExperimentRecord): ContractResult {
  const errors: ContractError[] = [];
  const schema = record?.schemaVersion;
  if (schema === LIFECYCLE_CONTRACT_VERSION) {
    validateOmniIdentities(record as OmniRecordLike, ['runId'], errors);
  } else if (schema === OMNI_EXPERIMENT_CONTRACT_VERSION) {
    validateOmniIdentities(record as OmniRecordLike, ['runId', 'taskId', 'attemptId'], errors);
  } else {
    errors.push({ code: 'LCE_SCHEMA_VERSION_UNKNOWN', field: 'schemaVersion', message: 'unsupported Omni record schema version' });
    return fail(errors);
  }
  validateOmniRecordShared(record as OmniRecordLike, errors);
  return errors.length ? fail(errors) : ok();
}

export type LedgerRow = {
  tool: string;
  disposition: Disposition;
  replacement: string;
  owner: 'core' | 'hook' | 'worker' | 'host' | 'pm';
  compatibility: 'one_release_alias' | 'hidden_power_user' | 'internal_now';
  removalGate: string;
};

const merged = (replacement: FacadeName): Omit<LedgerRow, 'tool'> => ({ disposition: 'MODE_MERGED', replacement, owner: 'core', compatibility: 'one_release_alias', removalGate: 'alias_parity_and_one_clean_release' });
const row = (disposition: Disposition, replacement: string, owner: LedgerRow['owner'], compatibility: LedgerRow['compatibility'], removalGate: string): Omit<LedgerRow, 'tool'> => ({ disposition, replacement, owner, compatibility, removalGate });

const MAPPING: Record<string, Omit<LedgerRow, 'tool'>> = {
  detect_signal: merged('route_request'), classify_project_context: merged('route_request'), reconcile_high_risk: merged('route_request'),
  action_gate: merged('authorize_action'), mission_boundary_check: merged('authorize_action'), runtime_state: merged('authorize_action'),
  project_brief: merged('workspace'), task_index: merged('workspace'), project_ensure: merged('workspace'),
  quiet_decision_lookup: merged('authority'), governance_memory_search: merged('authority'),
  critique_answer: merged('answer_guard'), retrieval_failure_message: merged('answer_guard'),
  repo_status: merged('repo'), repo_diff_stat: merged('repo'), repo_diff_files: merged('repo'), repo_diff_hunks: merged('repo'), repo_show_commit: merged('repo'), repo_recent_commits: merged('repo'), repo_read_file: merged('repo'), repo_search: merged('repo'),
  graphify_status: merged('graph'), graphify_query: merged('graph'), code_index_summary: merged('graph'),
  evidence_inspect: merged('evidence'), promote_to_evidence: merged('evidence'),
  memory_recall: merged('memory'), memory_status: merged('memory'), memory_checkpoint: merged('memory'),
  composer_chain: merged('orchestrate'), parallel_composer_chain: merged('orchestrate'),
  job_status: merged('job_status'), parallel_composer_status: merged('job_status'), cancel_composer_job: merged('job_status'), executor_status: merged('job_status'), executor_list: merged('job_status'), task_get: merged('job_status'), task_list: merged('job_status'),

  record_answer_learning: row('HOOK_EVENT', 'post_response_candidate_hook', 'hook', 'one_release_alias', 'hook_parity_and_one_clean_release'),
  memory_retain: row('HOOK_EVENT', 'lifecycle_continuity_hook', 'hook', 'one_release_alias', 'hook_parity_and_one_clean_release'),
  compose_context: row('CORE_INTERNAL', 'orchestration_context_capsule', 'core', 'one_release_alias', 'internal_caller_migration'),
  synthesize_with_role: row('CORE_INTERNAL', 'orchestration_or_host_response', 'core', 'one_release_alias', 'worker_first_parity'),
  llm_models: row('HOST_NATIVE', 'claude_code_capabilities', 'host', 'one_release_alias', 'host_capability_smoke'),
  governance_health_check: row('HOOK_EVENT', 'startup_health_hook', 'hook', 'one_release_alias', 'health_visibility_parity'),
  request_context_compaction: row('HOST_NATIVE', 'claude_code_compaction', 'host', 'one_release_alias', 'host_compaction_smoke'),
  get_pending_notifications: row('CORE_INTERNAL', 'job_status_notifications', 'core', 'one_release_alias', 'notification_parity'),
  task_append_activity: row('HOOK_EVENT', 'lifecycle_activity_event', 'hook', 'one_release_alias', 'hook_parity_and_one_clean_release'),
  task_reconcile_stale_locks: row('WORKER_JOB', 'startup_janitor', 'worker', 'one_release_alias', 'janitor_parity'),
  registry_lookup: row('CORE_INTERNAL', 'workspace_policy_enforcement', 'core', 'one_release_alias', 'blocked_path_parity'),
  registry_overview: row('CORE_INTERNAL', 'workspace_diagnostics', 'core', 'one_release_alias', 'diagnostic_parity'),

  browser_connect: row('OPTIONAL_ADAPTER', 'host_browser_adapter', 'host', 'hidden_power_user', 'no_external_mcp_callers'),
  browser_disconnect: row('OPTIONAL_ADAPTER', 'host_browser_adapter', 'host', 'hidden_power_user', 'no_external_mcp_callers'),
  browser_status: row('OPTIONAL_ADAPTER', 'host_browser_adapter', 'host', 'hidden_power_user', 'no_external_mcp_callers'),
  browser_get_selected: row('OPTIONAL_ADAPTER', 'host_browser_adapter', 'host', 'hidden_power_user', 'no_external_mcp_callers'),
  browser_get_selection_by_id: row('OPTIONAL_ADAPTER', 'host_browser_adapter', 'host', 'hidden_power_user', 'no_external_mcp_callers'),
  browser_get_evidence_by_task: row('OPTIONAL_ADAPTER', 'host_browser_adapter', 'host', 'hidden_power_user', 'no_external_mcp_callers'),
  browser_get_evidence_by_job: row('OPTIONAL_ADAPTER', 'host_browser_adapter', 'host', 'hidden_power_user', 'no_external_mcp_callers'),
  browser_screenshot: row('HOST_NATIVE', 'claude_code_browser', 'host', 'one_release_alias', 'host_browser_smoke'),
  browser_navigate: row('HOST_NATIVE', 'claude_code_browser', 'host', 'one_release_alias', 'host_browser_smoke'),
  browser_click: row('HOST_NATIVE', 'claude_code_browser', 'host', 'one_release_alias', 'host_browser_smoke'),
  browser_type: row('HOST_NATIVE', 'claude_code_browser', 'host', 'one_release_alias', 'host_browser_smoke'),
  browser_read: row('HOST_NATIVE', 'claude_code_browser', 'host', 'one_release_alias', 'host_browser_smoke'),
  task_create: row('HOST_NATIVE', 'claude_code_tasks', 'host', 'one_release_alias', 'host_task_smoke'),
  task_claim: row('HOST_NATIVE', 'claude_code_tasks', 'host', 'one_release_alias', 'host_task_smoke'),
  task_release: row('HOST_NATIVE', 'claude_code_tasks', 'host', 'one_release_alias', 'host_task_smoke'),
  task_update_status: row('HOST_NATIVE', 'claude_code_tasks', 'host', 'one_release_alias', 'host_task_smoke'),
  task_heartbeat: row('HOST_NATIVE', 'claude_code_tasks', 'host', 'one_release_alias', 'host_task_smoke'),

  executor_pool: row('WORKER_JOB', 'orchestrate_background_worker', 'worker', 'hidden_power_user', 'neutral_job_parity'),
  executor_dispatch: row('WORKER_JOB', 'orchestrate_background_worker', 'worker', 'hidden_power_user', 'neutral_job_parity'),
  pm_approve_next_role: row('POWER_USER', 'authorize_action', 'pm', 'hidden_power_user', 'approval_event_parity'),
  memory_forget_plan: row('POWER_USER', 'memory_forget_two_step', 'pm', 'hidden_power_user', 'two_step_delete_preserved'),
  memory_forget_apply: row('POWER_USER', 'memory_forget_two_step', 'pm', 'hidden_power_user', 'two_step_delete_preserved'),
  feedback_rules: row('POWER_USER', 'pm_policy_operation', 'pm', 'hidden_power_user', 'pm_policy_path_preserved'),
};

export type CapabilityDispositionLedger = { version: string; generatedFrom: string; sourceCount: number; rows: LedgerRow[] };
export function buildCapabilityDispositionLedger(options: { injectedToolNames?: string[] } = {}): CapabilityDispositionLedger {
  const names = TOOLS.map((tool) => tool.name).concat(options.injectedToolNames ?? []);
  const seen = new Set<string>();
  const rows: LedgerRow[] = [];
  for (const name of names) {
    if (seen.has(name)) throw new Error(`LCE_LEDGER_DUPLICATE_TOOL: ${name}`);
    seen.add(name);
    const mapping = MAPPING[name];
    if (!mapping) throw new Error(`LCE_LEDGER_TOOL_UNKNOWN: ${name}`);
    rows.push({ tool: name, ...mapping });
  }
  for (const mappedName of Object.keys(MAPPING)) if (!TOOLS.some((tool) => tool.name === mappedName)) throw new Error(`LCE_LEDGER_SOURCE_MISSING: ${mappedName}`);
  return { version: LIFECYCLE_CONTRACT_VERSION, generatedFrom: 'architecture/src/mcp/tool-schemas.ts:TOOLS', sourceCount: TOOLS.length, rows };
}

export const AUDIENCE_CLASSES = ['default', 'power_user', 'pm_only', 'host_native'] as const;
export type AudienceClass = (typeof AUDIENCE_CLASSES)[number];
export type ToolAudienceMetadata = {
  tool: string;
  audience: AudienceClass;
  replacementTool: string;
  replacementMode:
    | 'public_control'
    | 'power_user_gate'
    | 'core_internal'
    | 'host_native_capability'
    | 'lifecycle_hook'
    | 'worker_job'
    | 'facade_mode'
    | 'host_adapter'
    | 'removed';
  removalWindow: 'one_release_after_parity' | 'not_scheduled' | 'n_a';
  softDeprecated: boolean;
  antiHaluCore: boolean;
};

const REPLACEMENT_MODES: Record<Disposition, ToolAudienceMetadata['replacementMode']> = {
  PUBLIC_CONTROL: 'public_control',
  POWER_USER: 'power_user_gate',
  CORE_INTERNAL: 'core_internal',
  HOST_NATIVE: 'host_native_capability',
  HOOK_EVENT: 'lifecycle_hook',
  WORKER_JOB: 'worker_job',
  MODE_MERGED: 'facade_mode',
  OPTIONAL_ADAPTER: 'host_adapter',
  REMOVED: 'removed',
};

function audienceForRow(row: LedgerRow): AudienceClass {
  if (row.disposition === 'HOST_NATIVE') return 'host_native';
  if (row.disposition === 'POWER_USER') return 'pm_only';
  if (row.disposition === 'WORKER_JOB' || row.disposition === 'OPTIONAL_ADAPTER') return 'power_user';
  return 'default';
}

export function buildToolAudienceMetadata(
  options: { injectedToolNames?: string[] } = {},
): ToolAudienceMetadata[] {
  return buildCapabilityDispositionLedger(options).rows.map((row) => ({
    tool: row.tool,
    audience: audienceForRow(row),
    replacementTool: row.replacement,
    replacementMode: REPLACEMENT_MODES[row.disposition],
    removalWindow: row.compatibility === 'one_release_alias'
      ? 'one_release_after_parity'
      : row.compatibility === 'hidden_power_user'
        ? 'not_scheduled'
        : 'n_a',
    softDeprecated: SOFT_DEPRECATED_TOOLS.has(row.tool),
    antiHaluCore: (ANTI_HALU_CORE_TOOLS as readonly string[]).includes(row.tool),
  }));
}

export function filterToolSchemasByAudience(
  audience?: string,
): typeof TOOLS {
  if (!audience || audience === 'all') return TOOLS;
  if (!(AUDIENCE_CLASSES as readonly string[]).includes(audience)) {
    return TOOLS;
  }
  const byTool = new Map(
    buildToolAudienceMetadata().map((row) => [row.tool, row.audience]),
  );
  if (audience === 'pm_only') return TOOLS;
  return TOOLS.filter((tool) => {
    const toolAudience = byTool.get(tool.name);
    if (audience === 'power_user') {
      return toolAudience === 'default' || toolAudience === 'power_user';
    }
    return toolAudience === audience;
  });
}
