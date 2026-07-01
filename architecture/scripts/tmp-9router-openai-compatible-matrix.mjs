import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const outDir = path.join(process.cwd(), 'tmp');
const attemptsPerModel = Number(process.env.ATTEMPTS_PER_MODEL || 100);
const timeoutMs = Number(process.env.TIMEOUT_MS || 4500);
const concurrency = Number(process.env.CONCURRENCY || 24);
const only = (process.env.MODELS || '').split(',').map(s => s.trim()).filter(Boolean);

fs.mkdirSync(outDir, { recursive: true });

const gatewayKeyLine = fs.readFileSync('.env', 'utf8').split(/\r?\n/).find(l => l.startsWith('HERMES_9ROUTER_LOCAL_KEY='));
const gatewayKey = gatewayKeyLine?.split('=').slice(1).join('=').trim();
if (!gatewayKey) throw new Error('HERMES_9ROUTER_LOCAL_KEY missing');

const modelResp = await fetch('http://127.0.0.1:20128/v1/models', {
  headers: { Authorization: `Bearer ${gatewayKey}` },
});
if (!modelResp.ok) throw new Error(`models failed ${modelResp.status}`);
const modelJson = await modelResp.json();
let models = modelJson.data.map(x => x.id).filter(id => id.startsWith('al/')).sort();
if (only.length) models = models.filter(id => only.includes(id) || only.includes(id.slice(3)));
if (!models.length) throw new Error('no models loaded');

const tests = [];
for (const model of models) for (let attempt = 0; attempt < attemptsPerModel; attempt++) tests.push({ model, attempt });

const summary = new Map(models.map(model => [model, {
  model,
  total: 0,
  ok: 0,
  timeout: 0,
  status: {},
  codes: {},
  latencies: [],
  samples: [],
}]));

async function one({ model, attempt }) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  const started = Date.now();
  try {
    const r = await fetch('http://127.0.0.1:20128/v1/chat/completions', {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${gatewayKey}` },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }),
    });
    const latency = Date.now() - started;
    const body = await r.json().catch(() => ({}));
    return {
      model,
      attempt,
      ok: r.ok,
      status: r.status,
      code: body?.error?.code || null,
      message: String(body?.error?.message || '').slice(0, 160),
      latency,
    };
  } catch (e) {
    return {
      model,
      attempt,
      ok: false,
      status: e.name === 'AbortError' ? 'timeout' : 'error',
      code: e.name === 'AbortError' ? 'TIMEOUT' : 'FETCH_ERROR',
      message: String(e.message || e).slice(0, 160),
      latency: Date.now() - started,
    };
  } finally {
    clearTimeout(t);
  }
}

let done = 0;
let cursor = 0;
async function worker() {
  while (cursor < tests.length) {
    const item = tests[cursor++];
    const res = await one(item);
    const s = summary.get(res.model);
    s.total++;
    if (res.ok) {
      s.ok++;
      s.latencies.push(res.latency);
    } else {
      if (res.status === 'timeout') s.timeout++;
      s.status[res.status] = (s.status[res.status] || 0) + 1;
      s.codes[res.code || 'UNKNOWN'] = (s.codes[res.code || 'UNKNOWN'] || 0) + 1;
      if (s.samples.length < 3) s.samples.push({ status: res.status, code: res.code, message: res.message });
    }
    done++;
    if (done % 250 === 0 || done === tests.length) console.log(`progress ${done}/${tests.length}`);
  }
}

await Promise.all(Array.from({ length: concurrency }, () => worker()));

function p50(xs) {
  if (!xs.length) return null;
  const a = [...xs].sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)];
}

const result = [...summary.values()].map(s => ({
  model: s.model,
  ok: s.ok,
  total: s.total,
  okRate: +(s.ok / Math.max(1, s.total) * 100).toFixed(1),
  timeout: s.timeout,
  p50ms: p50(s.latencies),
  status: s.status,
  codes: s.codes,
  samples: s.samples,
})).sort((a, b) => b.okRate - a.okRate || b.ok - a.ok || (a.p50ms ?? 1e9) - (b.p50ms ?? 1e9));

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const jsonPath = path.join(outDir, `9router-openai-compatible-matrix-${stamp}.json`);
const txtPath = path.join(outDir, `9router-openai-compatible-matrix-${stamp}.txt`);
fs.writeFileSync(jsonPath, JSON.stringify({ gateway: '9router-local', attemptsPerModel, models: models.length, timeoutMs, concurrency, result }, null, 2));
fs.writeFileSync(txtPath, result.map(r => `${r.okRate.toFixed(1).padStart(5)}% ${String(r.ok).padStart(3)}/${String(r.total).padEnd(3)} p50=${String(r.p50ms ?? '-').padStart(5)} timeout=${String(r.timeout).padStart(3)} ${r.model} codes=${JSON.stringify(r.codes)}`).join(os.EOL));

console.log(`saved ${jsonPath}`);
console.log(`saved ${txtPath}`);
console.log(result.slice(0, 30).map(r => `${r.okRate}% ${r.ok}/${r.total} p50=${r.p50ms ?? '-'} timeout=${r.timeout} ${r.model}`).join('\n'));
