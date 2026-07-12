import {
  LayoutDashboard,
  MessageSquare,
  Activity,
  AlertCircle,
  Database,
  Flame,
  Settings,
  ListTodo,
  Users,
  Network,
  BarChart3,
  Cpu,
  GitBranch,
  Shield,
  Package,
  type LucideIcon,
} from 'lucide-react';

export const config = {
  api: {
    baseUrl: import.meta.env.VITE_API_BASE_URL || '',
    timeout: 30000,
  },
  dev: {
    port: 3100,
  },
  features: {
    autoRefresh: true,
    defaultRefreshInterval: 10000,
  },
} as const;

export interface NavItem {
  id: string;
  label: string;
  icon: LucideIcon;
  path: string;
  badge?: 'task-count' | 'browser-status'; // dynamic badge type
}

export interface NavGroup {
  id: string;
  label: string;
  items: NavItem[];
  advanced?: boolean;
}

export const navGroups: NavGroup[] = [
  {
    id: 'overview',
    label: 'Overview',
    items: [
      { id: 'dashboard', label: 'PM Cockpit', icon: LayoutDashboard, path: '/' },
    ],
  },
  {
    id: 'control-layer',
    label: 'Control Layer',
    items: [
      { id: 'tasks', label: 'Tasks', icon: ListTodo, path: '/tasks', badge: 'task-count' },
      { id: 'chat', label: 'Chat + Browser', icon: MessageSquare, path: '/chat', badge: 'browser-status' },
    ],
  },
  {
    id: 'observability',
    label: 'Observability',
    items: [
      { id: 'health', label: 'Health', icon: Activity, path: '/health' },
      { id: 'alerts', label: 'Alerts', icon: AlertCircle, path: '/alerts' },
    ],
  },
  {
    id: 'intelligence',
    label: 'Project Intelligence',
    items: [
      { id: 'analytics', label: 'Analytics', icon: BarChart3, path: '/analytics' },
      { id: 'artifacts', label: 'Artifacts', icon: Package, path: '/artifacts' },
    ],
  },
  {
    id: 'advanced',
    label: 'Advanced / Debug',
    items: [
      { id: 'control-room', label: 'Control Room', icon: Settings, path: '/control-room' },
      { id: 'llm-metrics', label: 'LLM Metrics', icon: Cpu, path: '/llm-metrics' },
      { id: 'graphify', label: 'Graphify', icon: Network, path: '/graphify' },
      { id: 'memory-graph', label: 'Memory Graph', icon: Network, path: '/memory-graph' },
      { id: 'scanners', label: 'Scanners', icon: Shield, path: '/scanners' },
      { id: 'workers', label: 'Workers', icon: Users, path: '/workers' },
      { id: 'bridge', label: 'Bridge', icon: GitBranch, path: '/bridge' },
      { id: 'storage', label: 'Storage', icon: Database, path: '/storage' },
      { id: 'smoke', label: 'Smoke', icon: Flame, path: '/smoke' },
    ],
    advanced: true,
  },
];

export const allNavItems: NavItem[] = navGroups.flatMap((g) => g.items);

export interface PageMeta {
  title: string;
  subtitle: string;
}

const pageMeta: Record<string, PageMeta> = {
  '/': { title: 'PM Cockpit', subtitle: 'What needs your attention right now' },
  '/chat': { title: 'Chat + Browser', subtitle: 'Interact with Hermes and control a live browser session' },
  '/tasks': { title: 'Tasks', subtitle: 'Control Layer task lifecycle, ownership, and activity' },
  '/control-room': { title: 'Control Room', subtitle: 'Advanced: task lifecycle and agent management' },
  '/health': { title: 'Health', subtitle: 'System health, governance gates, and service status' },
  '/alerts': { title: 'Alerts', subtitle: 'Active alerts and triage actions' },
  '/llm-metrics': { title: 'LLM Metrics', subtitle: 'Advanced: model latency, tokens, and error rates' },
  '/analytics': { title: 'Analytics', subtitle: 'Evidence coverage and reuse metrics' },
  '/graphify': { title: 'Graphify', subtitle: 'Advanced: code graph build and query' },
  '/memory-graph': { title: 'Memory Graph', subtitle: 'Advanced: memory nodes and relationships' },
  '/scanners': { title: 'Scanners', subtitle: 'Advanced: scan reports and findings' },
  '/artifacts': { title: 'Artifacts', subtitle: 'Evidence artifacts and promotion' },
  '/workers': { title: 'Workers', subtitle: 'Advanced: external worker status and health' },
  '/bridge': { title: 'Bridge', subtitle: 'Advanced: Nous-Hermes bridge configuration' },
  '/storage': { title: 'Storage', subtitle: 'Advanced: database tables and storage footprint' },
  '/smoke': { title: 'Smoke', subtitle: 'Advanced: release readiness checklist and verdict' },
};

export function getPageMeta(path: string): PageMeta {
  return pageMeta[path] || { title: 'Hermes', subtitle: '' };
}

export type Theme = 'light' | 'dark';
export const themes: Theme[] = ['light', 'dark'];
