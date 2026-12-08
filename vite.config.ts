import path from "path"
import react from "@vitejs/plugin-react"
import { defineConfig, loadEnv, type Plugin } from "vite"

export function resolveBackendPort(value?: string): string {
  const port = value?.trim() || ''
  return /^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) <= 65535 ? port : '4500'
}

const CYTOSCAPE_DIST_RE =
  /(?:^|[\\/])node_modules[\\/]cytoscape[\\/]dist[\\/]cytoscape\.(?:esm|cjs|umd)\.(?:m?js)$/;

const CYTOSCAPE_EXTEND_RE =
  /var extend = Object\.assign != null \? Object\.assign\.bind\(Object\) : function \(tgt\) \{[\s\S]*?return tgt;\r?\n\};/;

const CYTOSCAPE_SAFE_EXTEND = `var extend = function extend(tgt) {
  var target = Object(tgt);
  var args = arguments;
  for (var i = 1; i < args.length; i++) {
    var obj = args[i];
    if (obj == null) {
      continue;
    }
    var keys = Object.keys(obj);
    for (var j = 0; j < keys.length; j++) {
      var k = keys[j];
      if (!Object.prototype.hasOwnProperty.call(target, k) && Object.prototype.hasOwnProperty.call(Object.prototype, k)) {
        Object.defineProperty(target, k, {
          value: obj[k],
          writable: true,
          enumerable: true,
          configurable: true
        });
      } else {
        target[k] = obj[k];
      }
    }
  }
  return target;
};`;

const CYTOSCAPE_BEZIER_TO_STRING_RE =
  /f\.toString = function \(\) \{\r?\n\s*return str;\r?\n\s*\};/;

const CYTOSCAPE_SAFE_BEZIER_TO_STRING = `Object.defineProperty(f, 'toString', {
    value: function () { return str; },
    writable: true,
    enumerable: true,
    configurable: true
  });`;

/**
 * Rewrites Cytoscape's property assignments that trigger the ECMAScript
 * override mistake when Tauri's `app.security.freezePrototype: true` runs
 * `Object.freeze(Object.prototype)` before application scripts evaluate.
 *
 * 1. `extend` (`Object.assign.bind(Object)`) copies `{ parse, toString }` onto
 *    `Selector.prototype` at module eval, throwing `TypeError` against the
 *    non-writable inherited `Object.prototype.toString`. Defining own
 *    properties via `Object.defineProperty` when a key collides with
 *    `Object.prototype` avoids `[[Set]]` while preserving runtime semantics.
 * 2. `generateBezier` assigns `f.toString = ...`, rewritten to
 *    `Object.defineProperty` so it also survives a frozen `Function.prototype`.
 */
export function patchCytoscapeForFrozenPrototype(code: string): string {
  if (!CYTOSCAPE_EXTEND_RE.test(code)) {
    throw new Error(
      'nous-cytoscape-freeze-prototype-compat: expected Cytoscape `extend` helper not found — re-verify compatibility with app.security.freezePrototype=true',
    );
  }
  if (!CYTOSCAPE_BEZIER_TO_STRING_RE.test(code)) {
    throw new Error(
      'nous-cytoscape-freeze-prototype-compat: expected Cytoscape `generateBezier` `f.toString` assignment not found — re-verify compatibility with app.security.freezePrototype=true',
    );
  }
  return code
    .replace(CYTOSCAPE_EXTEND_RE, CYTOSCAPE_SAFE_EXTEND)
    .replace(CYTOSCAPE_BEZIER_TO_STRING_RE, CYTOSCAPE_SAFE_BEZIER_TO_STRING);
}

export function isCytoscapeDistModule(id: string): boolean {
  const cleanId = id.split('?', 1)[0] ?? id;
  return CYTOSCAPE_DIST_RE.test(cleanId);
}

function cytoscapeFreezeSafePlugin(): Plugin {
  return {
    name: 'nous-cytoscape-freeze-prototype-compat',
    enforce: 'pre',
    transform(code, id) {
      if (!isCytoscapeDistModule(id)) return null;
      return {
        code: patchCytoscapeForFrozenPrototype(code),
        map: null,
      };
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const apiToken = process.env.NOUS_V2_API_TOKEN || env.NOUS_V2_API_TOKEN || ''
  const backendPort = resolveBackendPort(process.env.NOUS_V2_PORT || env.NOUS_V2_PORT)

  return {
    base: './',
    plugins: [cytoscapeFreezeSafePlugin(), react()],
    optimizeDeps: {
      // Keep cytoscape's self-contained ESM build routed through the transform
      // plugin in dev mode (`npm run desktop:dev`) as well as production builds.
      exclude: ['cytoscape'],
    },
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
