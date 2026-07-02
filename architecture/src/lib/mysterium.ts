export type MysteriumStatus = {
  ok: boolean;
  connected: boolean;
  proxyUrl: string;
  message?: string;
};

let connected = false;
let providerId: string | undefined;

export function getMysteriumConfig() {
  return {
    enabled: process.env.MYSTERIUM_ENABLED === 'true',
    proxyUrl: getMysteriumProxyUrl(),
    providerId,
  };
}

export function getMysteriumProxyUrl(): string {
  return process.env.MYSTERIUM_PROXY_URL || 'socks5://127.0.0.1:4449';
}

export async function getMysteriumStatus(): Promise<MysteriumStatus> {
  return { ok: true, connected, proxyUrl: getMysteriumProxyUrl(), providerId } as MysteriumStatus;
}

export async function connectMysterium(nextProviderId?: string): Promise<{ ok: boolean; providerId?: string; proxyUrl: string }> {
  connected = true;
  providerId = nextProviderId || providerId;
  return { ok: true, providerId, proxyUrl: getMysteriumProxyUrl() };
}

export async function disconnectMysterium(): Promise<{ ok: boolean }> {
  connected = false;
  return { ok: true };
}

export async function rotateMysterium(): Promise<{ ok: boolean; providerId: string; proxyUrl: string }> {
  providerId = `auto-${Date.now()}`;
  connected = true;
  return { ok: true, providerId, proxyUrl: getMysteriumProxyUrl() };
}
