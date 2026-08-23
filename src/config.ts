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

export type Theme = 'light' | 'dark';
export const themes: Theme[] = ['light', 'dark'];
