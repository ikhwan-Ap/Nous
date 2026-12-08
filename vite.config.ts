import path from "path"
import react from "@vitejs/plugin-react"
import { defineConfig, loadEnv } from "vite"

export function resolveBackendPort(value?: string): string {
  const port = value?.trim() || ''
  return /^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) <= 65535 ? port : '4500'
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const apiToken = process.env.NOUS_V2_API_TOKEN || env.NOUS_V2_API_TOKEN || ''
  const backendPort = resolveBackendPort(process.env.NOUS_V2_PORT || env.NOUS_V2_PORT)

  return {
    base: './',
    plugins: [react()],
    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "./src"),
      },
    },
    server: {
      port: 4501,
      strictPort: true,
      host: '127.0.0.1',
      watch: {
        ignored: ['**/.claude/worktrees/**'],
      },
      proxy: {
        '/api': {
          target: `http://127.0.0.1:${backendPort}`,
          changeOrigin: true,
          configure: (proxy) => {
            proxy.on('proxyReq', (_proxyReq, req) => {
              // Preserve any auth header the frontend may already send; only inject if absent
              if (!req.headers['authorization'] && apiToken) {
                _proxyReq.setHeader('Authorization', `Bearer ${apiToken}`);
              }
            });
          },
        },
      },
    },
  }
})
