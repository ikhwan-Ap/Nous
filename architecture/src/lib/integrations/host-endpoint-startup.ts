import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { isAuthorized } from '../security/auth.js';
import { removeHostEndpointHandoff, writeHostEndpointHandoff } from './host-endpoint-handoff.js';

export function isNativeAdmissionPath(path: string): boolean {
  return path === '/api/host-control/admission/start' || path === '/api/host-control/admission/resume';
}

/** Generate a per-server native credential, publish only after listen succeeds. */
export function attachHostEndpoint(server: Server, userDir?: string) {
  let token = randomBytes(32).toString('hex');
  let published = false;
  const publish = () => {
    const address = server.address();
    if (!address || typeof address === 'string' || !token) return;
    try {
      writeHostEndpointHandoff({ bind: address.address, port: address.port, token }, userDir);
      published = true;
    } catch {
      // Endpoint discovery failing must not stop the website preview. No error
      // body or credential is logged; native calls remain unauthenticated.
      published = false;
    }
  };
  const dispose = () => {
    server.off('listening', publish);
    server.off('close', dispose);
    process.off('exit', dispose);
    if (published) removeHostEndpointHandoff(token, userDir);
    published = false;
    token = '';
  };
  server.once('listening', publish);
  server.once('close', dispose);
  process.once('exit', dispose);
  return {
    authorized(path: string, header: string | undefined): boolean {
      return published && isNativeAdmissionPath(path) && isAuthorized(header ?? null, token);
    },
    dispose,
  };
}
