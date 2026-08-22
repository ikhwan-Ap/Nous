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
  sessionToken: string;
  activeProject: string;
  eventSource: string;
  expiresAt: string;
}

export interface SessionsResponse {
  sessions: BridgeSession[];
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
