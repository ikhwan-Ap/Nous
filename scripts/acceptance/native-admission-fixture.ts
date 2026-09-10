// Disposable cross-language fixture. Generates its own local credential, never
// prints it. Canonical rows are fixtures, not production lifecycle acceptance.
import { createServer } from 'node:http';
import { attachHostEndpoint } from '../../architecture/src/lib/integrations/host-endpoint-startup.js';
import { routeNativeAdmission } from '../../architecture/src/routes/native-admission-routes.js';

const directory = process.argv[2];
if (!directory) throw new Error('fixture directory required');
const server = createServer((req, res) => {
  // The method is part of the authorization decision, exactly as in the real
  // server: admission is POST-only and the desktop read set is GET-only.
  if (!endpoint.authorized(req.url ?? '', req.headers.authorization, req.method)) {
    const body = '{}';
    res.writeHead(401, { 'Content-Length': '2' }).end(body);
    return;
  }
  void routeNativeAdmission(req, res, {
    maxBodyBytes: 4096, activeProjectId: 'p1',
    activeSessionId: req.headers['x-nous-session'] === 's1' ? 's1' : '',
    resolveCanonicalExecution: async (_project, execution) => execution === 'e1'
      ? { found: true, execution: { projectId: 'p1', sessionId: 's1', executionId: 'e1', taskId: 't1', state: 'admitted' } }
      : { found: false, reason: 'unknown_execution' },
    composeTaskContext: async () => null,
  }).catch(() => { res.writeHead(500).end(); });
});
const endpoint = attachHostEndpoint(server, directory);
const stop = () => { endpoint.dispose(); server.close(); };
process.stdin.resume();
process.stdin.on('end', stop);
process.on('SIGTERM', stop);
server.listen(0, '127.0.0.1', () => process.stdout.write('ready\n'));
