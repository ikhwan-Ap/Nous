import {
  LayoutDashboard,
  MessageSquare,
  Activity,
  AlertCircle,
  Database,
  Flame,
  Settings,
  ListTodo,
  Network,
  Package,
  type LucideIcon,
} from 'lucide-react';

export const config = {
  api: {
    baseUrl: import.meta.env?.VITE_API_BASE_URL || '',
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
  /** Workflow-level description shown under the workspace root. */
  description: string;
  items: NavItem[];
  advanced?: boolean;
}

export const navGroups: NavGroup[] = [
  {
    id: 'start',
    label: 'Start',
    description: 'Where the current project stands',
    items: [
      { id: 'dashboard', label: 'Project Orientation', icon: LayoutDashboard, path: '/' },
    ],
  },
  {
    id: 'work',
    label: 'Work',
    description: 'Delegated browser work and its queue',
    items: [
      { id: 'chat', label: 'Browser Workspace', icon: MessageSquare, path: '/chat' },
      { id: 'tasks', label: 'Browser Task Queue', icon: ListTodo, path: '/tasks', badge: 'task-count' },
    ],
  },
  {
    id: 'verify',
    label: 'Verify',
    description: 'Evidence and structural context',
    items: [
      { id: 'artifacts', label: 'Artifacts', icon: Package, path: '/artifacts' },
      { id: 'graphify', label: 'Graphify Structure', icon: Network, path: '/graphify' },
    ],
  },
  {
    id: 'operate',
    label: 'Operate',
    description: 'Runtime signals and release readiness',
    items: [
      { id: 'alerts', label: 'Alerts', icon: AlertCircle, path: '/alerts' },
      { id: 'health', label: 'Health', icon: Activity, path: '/health' },
      { id: 'smoke', label: 'Release Checks', icon: Flame, path: '/smoke' },
    ],
  },
  {
    id: 'advanced',
    label: 'Advanced',
    description: 'Operator tools behind the routine surface',
    items: [
      { id: 'control-room', label: 'Control Room', icon: Settings, path: '/control-room' },
      { id: 'storage', label: 'Storage', icon: Database, path: '/storage' },
    ],
    advanced: true,
  },
];

export const allNavItems: NavItem[] = navGroups.flatMap((g) => g.items);

const advancedItemIds = new Set(
  navGroups
    .filter((g) => g.advanced)
    .flatMap((g) => g.items.map((i) => i.id)),
);

/** @returns true if the path belongs to an advanced-group nav item */
export function isAdvancedRoute(path: string): boolean {
  const item = allNavItems.find((n) => n.path === path);
  return item != null && advancedItemIds.has(item.id);
}

/**
 * Pure helper for advanced group visibility.
 * On an advanced route: always visible (selected page must be reachable).
 * On a non-advanced route: manual toggle controls.
 */
export function shouldShowAdvancedGroup(path: string, manualToggle: boolean): boolean {
  return isAdvancedRoute(path) || manualToggle;
}

export interface PageMeta {
  title: string;
  subtitle: string;
}

const pageMeta: Record<string, PageMeta> = {
  '/': { title: 'Project Orientation', subtitle: 'Current project, projected lifecycle state, and next safe action' },
  '/chat': { title: 'Browser Workspace', subtitle: 'Task delegation remains visible; direct browser control is unavailable until the secure handshake closes' },
  '/tasks': { title: 'Browser Task Queue', subtitle: 'Browser-task projection and evidence' },
  '/control-room': { title: 'Control Room', subtitle: 'Task lifecycle and agent management' },
  '/health': { title: 'Health', subtitle: 'System health, governance gates, and service status' },
  '/alerts': { title: 'Alerts', subtitle: 'Active alerts' },
  '/graphify': { title: 'Graphify Structure', subtitle: 'Code-structure hints tied to the current published digest; non-authoritative' },
  '/artifacts': { title: 'Artifacts', subtitle: 'Evidence artifacts' },
  '/storage': { title: 'Storage', subtitle: 'Database tables and storage footprint' },
  '/smoke': { title: 'Release Checks', subtitle: 'Release readiness checklist and verdict' },
};

export function getPageMeta(path: string): PageMeta {
  return pageMeta[path] || { title: 'Nous', subtitle: '' };
}

export type Theme = 'light' | 'dark';
export const themes: Theme[] = ['light', 'dark'];
