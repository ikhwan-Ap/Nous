import path from "path"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const apiToken = process.env.NOUS_V2_API_TOKEN || ''

export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    port: 5173,
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8731',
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
})
