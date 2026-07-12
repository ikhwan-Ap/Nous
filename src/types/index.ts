// ============================================
// HERMES DASHBOARD - TYPE DEFINITIONS
// ============================================

// ---- DASHBOARD TYPES ----
export interface StatMetric {
  id: string;
  label: string;
  value: number;
  change: number;
  changeType: 'positive' | 'negative' | 'neutral';
  icon: string;
}

export interface ChartDataPoint {
  name: string;
  value: number;
  value2?: number;
  category?: string;
}

export interface ActivityItem {
  id: string;
  title: string;
  description: string;
  timestamp: Date;
  type: 'success' | 'warning' | 'info' | 'error';
}

// ---- CHAT TYPES ----
export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: Date;
  type: 'text' | 'browser' | 'tool' | 'element';
  metadata?: BrowserMetadata | ElementMetadata | ToolMetadata;
}

export interface BrowserMetadata {
  url: string;
  title: string;
  status: 'loading' | 'loaded' | 'error';
}

export interface ElementMetadata {
  tagName: string;
  className: string;
  id: string;
  styles: Record<string, string>;
  attributes: Record<string, string>;
  dimensions: {
    width: number;
    height: number;
    x: number;
    y: number;
  };
}

export interface ToolMetadata {
  toolName: string;
  params: Record<string, unknown>;
  result?: Record<string, unknown>;
  status: 'running' | 'completed' | 'error';
}

export interface BrowserTool {
  id: string;
  name: string;
  icon: string;
  description: string;
}

// ---- TASK TYPES ----
export interface TodoItem {
  id: string;
  title: string;
  description: string;
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled';
  priority: 'low' | 'medium' | 'high' | 'urgent';
  createdAt: Date;
  updatedAt: Date;
  dueDate?: Date;
  tags: string[];
  assignee?: string;
}

export interface TodoFilter {
  status?: TodoItem['status'] | 'all';
  priority?: TodoItem['priority'] | 'all';
  search?: string;
  tags?: string[];
}

// ---- SIDEBAR TYPES ----
export interface NavItem {
  id: string;
  label: string;
  icon: string;
  path: string;
  badge?: number;
  children?: NavItem[];
}

// ---- THEME TYPES ----
export type ThemeMode = 'light' | 'dark' | 'system';

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  avatar: string;
  role: string;
  status: 'online' | 'offline' | 'away' | 'busy';
}
