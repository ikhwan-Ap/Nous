export function parseProviderData<T extends object = Record<string, unknown>>(dataStr: string): T {
  try {
    return JSON.parse(dataStr) as T;
  } catch {
    return {} as T;
  }
}

export function previewApiKey(key: string | undefined): string {
  if (!key) return '';
  if (key.length <= 12) return '***';
  return key.slice(0, 6) + '...' + key.slice(-4);
}
