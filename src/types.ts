// Nous Dashboard API Types

export interface Project {
  slug: string;
  label: string;
  name?: string;
  rootExists?: boolean;
}

export interface ProjectListResponse {
  known?: Project[];
  projects?: Project[];
  activeProject?: string;
  projectsRoot?: string;
}

// Health
export interface HealthResponse {
  status: string;
  runtime: string;
  mode: string;
  autonomousExecution: boolean;
  assistantLayers?: string[];
  note?: string;
}

export interface N8nWorkflow {
  name: string;
  active: boolean;
}

export interface N8nStatus {
  n8nOnline: boolean;
  apiKeyConfigured: boolean;
  totalWorkflows?: number;
  activeWorkflows?: number;
  inactiveWorkflows?: number;
  missingWorkflows?: string[];
  workflows?: N8nWorkflow[];
  checkedAt?: string;
  workflowsError?: string;
  error?: { message: string };
}

// Governance Gates
export interface Gate {
  name: string;
  status: string;
  level: string;
}

export interface GatesResponse {
  global: Gate[];
  projectSlug: string;
  project: Gate[];
}

// Smoke
export interface SmokeRoute {
  apiCallCount?: number;
  apiCalls?: any[];
  apiErrors?: any[];
  pageErrors?: any[];
  routeContentReady?: boolean;
  pickerStuck?: boolean;
}

export interface SmokeChecklist {
  checked?: number;
  total?: number;
  items?: { label: string; checked: boolean }[];
  path?: string;
  mtime?: string;
}

export interface SmokeJudge {
  exists: boolean;
  data?: any;
  path?: string;
}

export interface SmokeRuntimeProbe {
  path?: string;
  mtime?: string;
  data?: { routes: Record<string, SmokeRoute> };
}

export interface SmokeSummaryResponse {
  runtimeProbe?: SmokeRuntimeProbe;
  judge?: SmokeJudge;
  checklist?: SmokeChecklist;
}

// Smoke Checklist V2 (structured sections)
export interface SmokeSectionGroup {
  label: string;
  items: { label: string; checked: boolean }[];
}

export interface SmokeSection {
  id: string;
  title: string;
  goal?: string;
  groups: SmokeSectionGroup[];
  notes?: { result?: string; screenshot?: string };
  signoff?: Record<string, string>;
}

export interface SmokeChecklistV2 {
  path: string | null;
  exists: boolean;
  mtime: string | null;
  totalItems: number;
  checkedItems: number;
  sections: SmokeSection[];
}

// Alerts
export interface Alert {
  id: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  status: 'open' | 'acknowledged' | 'resolved' | 'dismissed';
  source: string;
  event_type?: string;
  summary: string;
  detail?: string;
  created_at: string;
  acknowledged_by?: string;
}

export interface AlertsResponse {
  alerts: Alert[];
}

// Control Room
export interface ControlRoomHealth {
  safe: boolean;
  status?: string;
  activeProject?: string;
  local?: {
    databaseConfigured?: boolean;
    auditDirectory?: boolean;
    backupDirectory?: boolean;
    n8nWorkflowDirectory?: boolean;
  };
  backup?: {
    count?: number;
    newest?: string;
    newestAgeHours?: number;
  };
}

export interface ControlRoomSession {
  id: string;
  projectSlug: string;
  created_at: string;
}

export interface AuditEvent {
  id: string;
  at?: string;
  ts?: string;
  event?: string;
  eventType?: string;
  source?: string;
  severity?: string;
  summary?: string;
  projectSlug?: string;
}

export interface RiskLog {
  id: string;
  at?: string;
  level?: string;
  riskLevel?: string;
  message?: string;
  reason?: string;
  projectSlug?: string;
  policyGate?: string;
  matchedDomain?: string;
  path?: string;
}

export interface GraphifyStatus {
  available: boolean;
  version?: string;
  nodes?: number;
  edges?: number;
  communities?: number;
  treeHtml?: boolean;
  error?: string;
}

export interface ControlRoomResponse {
  health?: ControlRoomHealth;
  projects?: { projects: Project[] };
  sessions?: { sessions: ControlRoomSession[] };
  audit?: { events: AuditEvent[] };
  risks?: { logs: RiskLog[] };
  graphify?: GraphifyStatus;
  errors?: { index: number; message: string }[];
  loadedAt: string;
}

// Bridge / Sessions
export interface BridgeSession {
  id: string;
  projectSlug: string;
  created_at: string;
}

export interface SessionsResponse {
  sessions: BridgeSession[];
}

// External Workers
export interface ExternalWorkerRuntime {
  '9router'?: { online: boolean; error?: string };
  opencode?: { found: boolean; version?: string };
  'claude-code'?: { found: boolean; version?: string };
}

export interface ExternalWorkerBatchPreview {
  id?: string;
  batchId?: string;
  role: string;
  tool?: 'opencode' | 'claude-code';
  lane?: string;
  model?: string;
  source?: 'primary' | 'parallel' | string;
  batchIndex?: number;
  status?: string;
  availability?: 'available' | 'missing' | 'alias_or_combo' | 'unknown';
}

export interface ExternalWorkerRoleRouting {
  role: string;
  model: string | null;
  parallelModels: string[];
  lane: string;
  batches: ExternalWorkerBatchPreview[];
}

export interface ExternalWorkerStatus {
  generatedAt?: string;
  configPath?: string;
  configFound?: boolean;
  readOnly?: boolean;
  note?: string;
  runtime: ExternalWorkerRuntime;
  maxActiveBatches?: number;
  judgeSemaphore?: number;
  concurrency?: { maxActiveBatches: number; activeBatches: number; queueDepth: number };
  parallel?: {
    enabled?: boolean;
    mode?: string;
    strategy?: string;
    maxActiveBatches?: number;
    maxQueueDepth?: number;
    judgeSemaphore?: number;
    roles?: Record<string, string[]>;
  };
  externalWorkers?: {
    enabled?: boolean;
    defaultLane?: string;
    lanes?: Record<string, { cli: string; description?: string; model: string; provider?: string; roles?: string[] }>;
    roleOverrides?: Record<string, { lane: string; model?: string }>;
    cliPaths?: Record<string, string>;
  };
  modelAliases?: Record<string, { model: string }>;
  providers?: Record<string, { type?: string; baseUrl?: string; apiKeyEnv?: string; apiKeyConfigured?: boolean }>;
  routing?: Record<string, unknown>;
  roleRouting?: ExternalWorkerRoleRouting[];
  cli?: {
    opencode?: { available?: boolean; command?: string | null; note?: string };
    claudeCode?: { available?: boolean; command?: string | null; note?: string };
    env?: {
      OPENCODE_BIN?: boolean;
      CLAUDE_CODE_BIN?: boolean;
      ANTHROPIC_API_KEY?: boolean;
      ANTHROPIC_AUTH_TOKEN?: boolean;
    };
  };
}

export interface ExternalWorkerPreviewRequest {
  role: string;
  task?: string;
  tools?: Array<'opencode' | 'claude-code'>;
  maxBatches: number;
}

export interface ExternalWorkerPreviewResponse {
  generatedAt?: string;
  readOnly?: boolean;
  role?: string;
  taskPreview?: string;
  inferredLane?: string;
  inferredCraftRole?: string | null;
  note?: string;
  batches: ExternalWorkerBatchPreview[];
}

// 9router Provider Management
export interface NineRouterKeyInfo {
  id: string;
  name: string;
  apiKeyPreview: string;
  isActive: number;
  priority: number;
  lastUsedAt?: string;
  errorCode?: number;
  lastError?: string;
  backoffLevel?: number;
  testStatus?: string;
  consecutiveUseCount?: number;
}

export interface NineRouterProviderGroup {
  nodeId: string;
  nodeName: string;
  baseUrl: string;
  prefix: string;
  defaultModel?: string;
  keys: NineRouterKeyInfo[];
  totalKeys: number;
  activeKeys: number;
}

export interface NineRouterProvidersResponse {
  groups: NineRouterProviderGroup[];
  totalProviders: number;
  totalKeys: number;
  activeKeys: number;
  inactiveKeys: number;
  dbPath: string;
  online: boolean;
}

export interface NineRouterModel {
  id: string;
  object: string;
  owned_by: string;
}

export interface NineRouterModelsResponse {
  models: NineRouterModel[];
  total: number;
  online: boolean;
}

export interface NineRouterBulkAddEntry {
  name: string;
  apiKey: string;
  baseUrl: string;
  prefix?: string;
  defaultModel?: string;
  nodeName?: string;
}

export interface NineRouterBulkAddRequest {
  entries: NineRouterBulkAddEntry[];
  autoFetchModels?: boolean;
}

export interface NineRouterBulkAddResponse {
  added: number;
  failed: number;
  errors: string[];
  ids: string[];
  modelsDiscovered?: number;
}

export interface NineRouterToggleRequest {
  id: string;
  isActive: boolean;
}

export interface NineRouterDeleteRequest {
  id: string;
}

export interface NineRouterFetchModelsRequest {
  baseUrl: string;
  apiKey: string;
}

export interface NineRouterFetchModelsResponse {
  models: NineRouterModel[];
  total: number;
  error?: string;
}

// Graphify
export interface GraphifyOverviewItem {
  slug: string;
  status: GraphifyStatus;
}

export interface GraphifyQueryRequest {
  slug: string;
  query: string;
}

export interface GraphifyQueryResponse {
  result: any;
}

// Storage
export interface StorageSummary {
  tables: Record<string, number>;
  totalRows: number;
}

export interface StorageSummaryResponse {
  summary: StorageSummary;
}

// Model Discovery
export type ModelAvailability = 'available' | 'missing' | 'alias_or_combo' | 'unknown';

export interface ConfiguredModel {
  model: string;
  source: 'primary' | 'parallel';
  role: string;
  availability: ModelAvailability;
}

export interface ModelDiscoverySnapshot {
  generatedAt: string;
  role: string;
  lineup: ConfiguredModel[];
  live: { online: boolean; modelCount: number; error?: string };
  cacheAgeSeconds: number;
}

export interface ModelDiscoveryResponse {
  generatedAt: string;
  snapshots: ModelDiscoverySnapshot | ModelDiscoverySnapshot[];
  allRoles: string[];
}

// Wiring Update
export interface WiringUpdateRequest {
  role: string;
  primaryModel?: string;
  parallelModels?: string[];
}

export interface WiringUpdateResponse {
  ok: boolean;
  role: string;
  primaryModel: string | null;
  parallelModels: string[];
  savedAt: string;
}

// Artifacts
export interface ArtifactListItem {
  id: string;
  projectSlug: string | null;
  jobId: string | null;
  jobType: string | null;
  artifactType: string;
  lifecycleState: string;
  path: string | null;
  digest: string | null;
  sizeBytes: number | null;
  retentionUntil: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ArtifactEvent {
  id: string;
  eventType: string;
  fromState: string | null;
  toState: string | null;
  actor: string | null;
  reason: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ArtifactDetail extends ArtifactListItem {
  url: string | null;
  sourceCommit: string | null;
  sourceBranch: string | null;
  generatedBy: string | null;
  metadata: Record<string, unknown>;
  promotedAt: string | null;
  events: ArtifactEvent[];
}

export interface ArtifactsListResponse {
  artifacts: ArtifactListItem[];
  count: number;
}

export interface ArtifactPromoteResponse {
  ok: boolean;
  knowledgeId?: string;
  reason?: string;
}

// Feedback
export interface FeedbackRequest {
  projectSlug: string;
  sessionId: string;
  question: string;
  answer: string;
  feedback: 'positive' | 'negative';
}

export interface BrowserTool {
  id: string;
  name: string;
  description: string;
  icon: string;
}

export interface StatMetric {
  id: string;
  label: string;
  value: number;
  change: number;
  changeType: 'positive' | 'negative' | 'neutral';
  icon: string;
}

export interface ChartDataPoint {
  date?: string;
  value: number;
  value2?: number;
  name?: string;
  label?: string;
  category?: string;
}

export interface ActivityItem {
  id: string;
  type: string;
  title: string;
  description?: string;
  timestamp: Date;
  metadata?: Record<string, unknown>;
}
