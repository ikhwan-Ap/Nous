// Hermes Dashboard — pure vanilla JS (modern, semantic, accessible)
// All state lives here; no framework deps except Chart.js CDN.

if (window.cytoscape && window.dagre) {
  try {
    var ext = window.cytoscapeDagre || window.cytoscapeDagreLayout;
    if (ext) window.cytoscape.use(ext);
  } catch (e) {
    console.warn('dagre registration failed, fallback to cose', e);
  }
}

let charts = [];
let autoTimer = null;
let lastData = null;
let lastLlm = null;
let lastHealth = null;
let lastControl = null;
let lastAlerts = null;
let lastN8n = null;
let lastBridge = null;
let lastStorage = null;
let lastMemoryGraph = null;
let memoryGraphCy = null;
let controlDiag = '';
let projectsList = [];
let controlFormState = {
  path: 'my-monorepo',
  slug: 'my-monorepo',
  name: '',
  topics: '',
};
let activeTab = 'analytics';

// n8n webhook URL (override via localStorage 'hermesN8nUrl')
function n8nUrl() {
  return localStorage.getItem('hermesN8nUrl') || 'http://localhost:5678/webhook/hermes-chat';
}

function pct(numerator, denominator) {
  return denominator ? Math.round((numerator / denominator) * 100) : 0;
}

function tok() {
  let t = localStorage.getItem('hermesToken');
  if (!t) {
    t = prompt('Hermes API token (Bearer)');
    if (t) localStorage.setItem('hermesToken', t);
  }
  return t || '';
}

function resetToken() {
  localStorage.removeItem('hermesToken');
  refresh();
}

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2600);
}

/* ── Tab switching (semantic + accessible) ── */
function switchTab(name) {
  activeTab = name;
  document.querySelectorAll('.tab').forEach(function (t) {
    var active = t.dataset.panel === 'panel-' + name;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('.panel').forEach(function (p) {
    var active = p.id === 'panel-' + name;
    p.classList.toggle('active', active);
    p.hidden = !active;
  });
  requestAnimationFrame(function () {
    if (name === 'analytics' && lastData) renderAnalytics(lastData);
    if (name === 'llm' && lastLlm) renderLlm(lastLlm);
    if (name === 'health' && lastHealth) renderHealth(lastHealth);
    if (name === 'control') {
      if (lastControl) renderControl(lastControl);
      else loadControlRoom();
    }
    if (name === 'graphify') {
      if (lastControl && lastControl.graphify) renderGraphifyTab(lastControl.graphify);
      else loadControlRoom();
    }
    if (name === 'alerts') loadAlerts();
    if (name === 'bridge') loadBridge();
    if (name === 'storage') loadStorage();
    if (name === 'memory-graph') loadMemoryGraph();
    if (name === 'chat') loadProjectsForChat();
  });
}

/* ── Chart helpers ── */
function destroyCharts() {
  charts.forEach(function (c) { c.destroy(); });
  charts = [];
}

function makeDoughnut(id, labels, values, colors) {
  var ctx = document.getElementById(id);
  if (!ctx) return;
  var chart = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: labels,
      datasets: [{
        data: values,
        backgroundColor: colors,
        borderColor: '#0b1424',
        borderWidth: 3,
        hoverOffset: 8,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '65%',
      plugins: {
        legend: {
          position: 'bottom',
          labels: { color: '#64748b', padding: 16, font: { size: 11, weight: '600' }, usePointStyle: true, pointStyle: 'circle' },
        },
        tooltip: {
          backgroundColor: '#111d30',
          borderColor: '#1b2a41',
          borderWidth: 1,
          padding: 10,
          titleFont: { size: 12, weight: '600' },
          bodyFont: { size: 12 },
          cornerRadius: 8,
        },
      },
      animation: { animateRotate: true, duration: 600 },
    },
  });
  charts.push(chart);
}

/* ── HTML Helpers ── */
function kpiCard(label, value, colorClass) {
  var color = colorClass || 'var(--accent)';
  return (
    '<article class="kpi-card">' +
      '<span class="val" style="color:' + color + '">' + value + '</span>' +
      '<span class="lbl">' + label + '</span>' +
    '</article>'
  );
}

function barRow(name, info, count, max, fillClass) {
  var w = Math.max(pct(count, max), 0.5);
  return (
    '<div class="bar-row">' +
      '<span class="name">' + name + '</span>' +
      '<span class="info">' + info + '</span>' +
    '</div>' +
    '<div class="bar-wrap">' +
      '<div class="bar-fill ' + (fillClass || '') + '" style="width:' + w + '%"></div>' +
    '</div>'
  );
}

function card(title, html) {
  return '<section class="card"><h2>' + title + '</h2>' + html + '</section>';
}

function renderMermaidDiagrams() {
  if (!window.mermaid) return;
  try {
    window.mermaid.initialize({ startOnLoad: false, theme: 'dark', securityLevel: 'strict' });
    window.mermaid.run({ querySelector: '.mermaid' });
  } catch (err) {
    console.warn('Mermaid render failed', err);
  }
}

function statusBadge(status) {
  if (status === 'ok') return '<span class="badge badge-g"><span class="status-dot ok"></span>OK</span>';
  if (status === 'timeout') return '<span class="badge badge-a"><span class="status-dot warn"></span>TIMEOUT</span>';
  return '<span class="badge badge-r"><span class="status-dot err"></span>ERR</span>';
}

function fmtMs(ms) {
  return ms < 1000 ? ms + 'ms' : (ms / 1000).toFixed(1) + 's';
}

function fmtNum(n) {
  return n == null ? '—' : n;
}

function escapeHtml(str) {
  return String(str).replace(/[<>&"']/g, function (c) {
    return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/* ── Auto-refresh ── */
function toggleAuto() {
  var on = document.getElementById('auto').checked;
  if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
  if (on) autoTimer = setInterval(refresh, 10000);
}

/* ── Main refresh loop ── */
async function refresh() {
  var token = tok();
  if (!token) {
    document.getElementById('topStatus').textContent = '— enter token to load';
    return;
  }
  document.getElementById('topStatus').textContent = 'loading…';

  try {
    var results = await Promise.allSettled([
      fetch('/api/analytics', { headers: { Authorization: 'Bearer ' + token } }),
      fetch('/api/llm-metrics', { headers: { Authorization: 'Bearer ' + token } }),
      fetch('/api/health', { headers: { Authorization: 'Bearer ' + token } }),
    ]);

    // Check any endpoint for 401
    for (var i = 0; i < results.length; i++) {
      var res = results[i];
      if (res.status === 'fulfilled' && res.value && res.value.status === 401) {
        document.getElementById('topStatus').textContent = 'unauthorized — klik Key';
        toast('Unauthorized — check token');
        return;
      }
    }

    // analytics
    var aRes = results[0];
    if (aRes.status === 'rejected') {
      document.getElementById('topStatus').textContent = 'analytics fetch error';
      toast('Analytics fetch failed');
    }
    if (aRes.status === 'fulfilled' && aRes.value.ok) {
      var ad = await aRes.value.json();
      lastData = ad;
      if (activeTab === 'analytics') renderAnalytics(ad);
    } else if (aRes.status === 'fulfilled') {
      document.getElementById('topStatus').textContent = 'analytics error ' + aRes.value.status;
    }

    // llm-metrics
    var lRes = results[1];
    if (lRes.status === 'fulfilled' && lRes.value.ok) {
      var ld = await lRes.value.json();
      lastLlm = ld;
      if (activeTab === 'llm') renderLlm(ld);
    }

    // health
    var hRes = results[2];
    if (hRes.status === 'fulfilled' && hRes.value.ok) {
      var hd = await hRes.value.json();
      lastHealth = hd;
      if (activeTab === 'health') renderHealth(hd);
    }

    document.getElementById('topStatus').textContent = 'updated ' + new Date().toLocaleTimeString();
    if (activeTab === 'control') loadControlRoom();
    if (activeTab === 'alerts') loadAlerts();
    if (activeTab === 'bridge') loadBridge();
    if (activeTab === 'storage') loadStorage();
    // Always poll: alert badge + n8n status + offline-cache bridge/storage (lightweight)
    refreshAlertBadge();
    refreshN8nStatus();

    // Pre-fetch bridge data for offline viewing
    var t = tok();
    if (t) {
      fetchJson('/api/sessions').then(function(d) { lastBridge = Object.assign(lastBridge || {}, { sessions: d }); }).catch(function(){});
    }
  } catch (err) {
    document.getElementById('topStatus').textContent = 'error: ' + (err.message || err);
    toast('Fetch error — check server');
    console.error('Dashboard refresh error:', err);
  }
}

/* ── Analytics Tab ── */
function renderAnalytics(data) {
  destroyCharts();
  var a = data.analytics;
  if (!a) {
    document.getElementById('topStatus').textContent = 'analytics unavailable (DB off?)';
    return;
  }

  var kpi = document.getElementById('kpi');
  var cards = document.getElementById('cards');

  // KPI
  kpi.innerHTML =
    kpiCard('Active', a.totals.active, 'var(--accent)') +
    kpiCard('Total', a.totals.total, 'var(--text)') +
    kpiCard('Superseded', a.totals.superseded || 0, 'var(--amber)') +
    kpiCard('Rejected', a.totals.rejected || 0, 'var(--red)') +
    kpiCard('Reused rows', a.reuse.reusedRows, 'var(--green)') +
    kpiCard('Total reuse', a.reuse.totalReuse, 'var(--amber)') +
    kpiCard('LLM %', a.llmGeneralRatio + '%', 'var(--accent2)') +
    kpiCard('Challenges', a.challenges.total, 'var(--orange)') +
    kpiCard('Chal. Superseded', a.challenges.superseded || 0, 'var(--muted)');

  cards.innerHTML = '';

  var maxT = Math.max(1, ...a.coverageByTopic.map(function (x) { return x.count; }));
  var maxB = Math.max(1, ...a.confidenceBuckets.map(function (x) { return x.count; }));
  var maxS = Math.max(1, ...a.sourceMix.map(function (x) { return x.count; }));
  var maxR = Math.max(1, ...(a.riskMix || []).map(function (x) { return x.count; }));
  var maxL = Math.max(1, ...a.trustLabelMix.map(function (x) { return x.count; }));

  var ta = a.totals.active || 1;

  var CONF_CLASS = { '0-40': 'c-40', '41-60': 'c-60', '61-80': 'c-80', '81-100': 'c-100' };
  var CONF_COLOR = { '0-40': '#ef4444', '41-60': '#f59e0b', '61-80': '#38bdf8', '81-100': '#22c55e' };

  // Coverage
  cards.innerHTML += card('Coverage by Topic',
    a.coverageByTopic.map(function (x) {
      return barRow(escapeHtml(x.topic), 'avg ' + Math.round(x.avgConfidence) + '% · reuse ' + (x.reuseTotal || 0), x.count, maxT, '');
    }).join(''));

  // Confidence — doughnut + bars
  var confBars = a.confidenceBuckets.map(function (x) {
    return barRow(x.bucket, pct(x.count, ta) + '%', x.count, maxB, CONF_CLASS[x.bucket] || '');
  }).join('');
  cards.innerHTML += card('Confidence Distribution',
    '<div class="chart-box"><canvas id="chartConf"></canvas></div>' + confBars);

  // Source mix
  cards.innerHTML += card('Source Mix',
    a.sourceMix.map(function (x) {
      return barRow(escapeHtml(x.sourceType) || 'other', x.count, x.count, maxS, '');
    }).join(''));

  // Trust labels
  cards.innerHTML += card('Trust Label Mix',
    a.trustLabelMix.map(function (x) {
      return barRow(escapeHtml(x.trustLabel), 'avg ' + Math.round(x.avgConfidence) + '%', x.count, maxL, '');
    }).join(''));

  // Risk — doughnut + bars
  var riskMix = a.riskMix || [];
  var riskBars = riskMix.map(function (x) {
    var cls = 'risk-' + String(x.risk || 'unknown').toLowerCase().replace(/\s+/g, '-');
    return barRow(escapeHtml(x.risk), '', x.count, maxR, cls);
  }).join('');
  cards.innerHTML += card('Risk Mix',
    '<div class="chart-box"><canvas id="chartRisk"></canvas></div>' + riskBars);

  // Top reused table
  if (a.topReused && a.topReused.length) {
    var reusedRows = a.topReused.map(function(r) {
      return '<tr><td>' + escapeHtml(r.topic) + '</td><td><span class="badge badge-m">' + r.reusedCount + 'x</span></td>' +
             '<td>' + r.confidence + '%</td><td>' + escapeHtml(r.trustLabel || '—') + '</td><td class="muted" style="max-width:300px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
             escapeHtml(r.question) + '</td></tr>';
    }).join('');
    var reusedHTML = '<table><thead><tr><th>Topic</th><th>Reuse</th><th>Conf</th><th>Trust</th><th>Query</th></tr></thead><tbody>' + reusedRows + '</tbody></table>';
    cards.innerHTML += card('Top Reused Queries', reusedHTML);
  }

  // Generated timestamp
  if (a.generatedAt) {
    cards.innerHTML += card('Generated At', '<p class="empty" style="text-align:left">' + escapeHtml(a.generatedAt) + '</p>');
  }

  // Charts
  try {
    makeDoughnut('chartConf',
      a.confidenceBuckets.map(function (x) { return x.bucket; }),
      a.confidenceBuckets.map(function (x) { return x.count; }),
      a.confidenceBuckets.map(function (x) { return CONF_COLOR[x.bucket] || '#64748b'; })
    );
    if (riskMix.length) {
      makeDoughnut('chartRisk',
        riskMix.map(function (x) { return x.risk; }),
        riskMix.map(function (x) { return x.count; }),
        ['#22c55e', '#f59e0b', '#f97316', '#ef4444'].slice(0, riskMix.length)
      );
    }
  } catch (e) {
    console.error('Chart render error:', e);
  }
}

/* ── LLM Metrics Tab ── */
function renderLlm(data) {
  var kpi = document.getElementById('llmKpi');
  var grid = document.getElementById('llmGrid');

  var errors = (data.byStatus && data.byStatus.error || 0) +
               (data.byStatus && data.byStatus.timeout || 0) +
               (data.byStatus && data.byStatus.no_provider || 0);

  var okCalls = (data.byStatus && data.byStatus.ok) || 0;
  var noConfig = (data.byStatus && data.byStatus.no_config) || 0;

  kpi.innerHTML =
    kpiCard('Total Calls', data.total, 'var(--accent)') +
    kpiCard('OK', okCalls, 'var(--green)') +
    kpiCard('Errors', errors, errors > 0 ? 'var(--red)' : 'var(--green)') +
    kpiCard('No Config', noConfig, noConfig > 0 ? 'var(--amber)' : 'var(--green)') +
    kpiCard('Esc Avg Hops', data.escalationHopsAvg, 'var(--accent2)');

  grid.innerHTML = '';

  if (data.total === 0) {
    grid.innerHTML = card('LLM Metrics', '<p class="empty">No LLM calls yet</p>');
    return;
  }

  var roleEntries = Object.entries(data.byRole || {}).sort(function (a, b) { return b[1].count - a[1].count; });
  var roleTable = '<table><thead><tr><th>Role</th><th>Calls</th><th>Avg Latency</th><th>Avg Input Tok</th><th>Avg Out Len</th><th>Err %</th></tr></thead><tbody>' +
    roleEntries.map(function (r) {
      var v = r[1];
      return '<tr><td><strong>' + escapeHtml(r[0]) + '</strong></td><td>' + v.count + '</td><td>' + fmtMs(v.avgLatencyMs) + '</td>' +
             '<td>' + fmtNum(Math.round(v.avgInputTokensEst)) + '</td><td>' + v.avgOutputLength + '</td>' +
             '<td>' + (v.errorRate > 0 ? '<span class="badge badge-o">' + v.errorRate + '%</span>' : '<span class="badge badge-g">0%</span>') + '</td></tr>';
    }).join('') + '</tbody></table>';
  grid.innerHTML += card('By Role', roleTable);

  var recentRows = (data.recent || []).map(function (r) {
    return '<tr><td style="font-size:12px">' + new Date(r.at).toLocaleTimeString() + '</td><td>' + escapeHtml(r.role) + '</td>' +
           '<td class="muted">' + escapeHtml(r.model) + '</td><td class="muted">' + escapeHtml(r.provider || '—') + '</td>' +
           '<td>' + fmtMs(r.latencyMs) + '</td><td>' + fmtNum(Math.round(r.inputTokensEst || 0)) + '</td>' +
           '<td>' + (r.outputLength || 0) + '</td><td><span class="badge badge-m">' + r.escalationHops + '</span></td><td>' + statusBadge(r.status) + '</td></tr>';
  }).join('');
  var recentHTML = '<table><thead><tr><th>Time</th><th>Role</th><th>Model</th><th>Provider</th><th>Latency</th><th>In Tok</th><th>Out Len</th><th>Hops</th><th></th></tr></thead><tbody>' + recentRows + '</tbody></table>';
  grid.innerHTML += card('Recent Calls', recentHTML);

  if (data.generatedAt) {
    grid.innerHTML += card('Generated At', '<p class="empty" style="text-align:left">' + escapeHtml(data.generatedAt) + '</p>');
  }
}

/* ── Health Tab ── */
function renderHealth(d) {
  var kpi = document.getElementById('healthKpi');
  var grid = document.getElementById('healthGrid');

  kpi.innerHTML =
    kpiCard('Status', d.status || '—', d.status === 'ok' ? 'var(--green)' : 'var(--amber)') +
    kpiCard('Runtime', d.runtime, d.runtime === 'ENABLED' ? 'var(--green)' : 'var(--red)') +
    kpiCard('Mode', d.mode, 'var(--accent2)') +
    kpiCard('Autonomous', d.autonomousExecution ? 'ON' : 'OFF', d.autonomousExecution ? 'var(--orange)' : 'var(--green)') +
    kpiCard('LLM', d.llm ? 'Active' : 'Off', d.llm ? 'var(--green)' : 'var(--muted)') +
    kpiCard('Project', d.activeProject || '—', 'var(--text)');

  grid.innerHTML = '';

  var gates = [
    { name: 'P-002 — Raw RAG', status: 'APPROVED', cls: 'badge-g' },
    { name: 'P-003 — Auto-fix / Executor', status: 'BLOCKED', cls: 'badge-r' },
    { name: 'DEC-007 — Phase 4 Runtime', status: d.runtime === 'ENABLED' ? 'ENABLED' : 'NOT_ENABLED', cls: d.runtime === 'ENABLED' ? 'badge-g' : 'badge-r' },
    { name: 'P-009 — Stock Cutover', status: 'BLOCKED', cls: 'badge-r' },
    { name: 'A8 — Executor Wiring', status: d.writeAccess ? 'WIRED' : 'DEFERRED', cls: d.writeAccess ? 'badge-g' : 'badge-a' },
  ];
  var gateTable = '<table><thead><tr><th>Gate</th><th>Status</th></tr></thead><tbody>' +
    gates.map(function (g) { return '<tr><td>' + escapeHtml(g.name) + '</td><td><span class="badge ' + g.cls + '">' + g.status + '</span></td></tr>'; }).join('') +
    '</tbody></table>';
  grid.innerHTML += card('Gate Status', gateTable);

  var layers = (d.assistantLayers || []).map(function (l) { return '<tr><td style="font-size:13px">' + escapeHtml(l) + '</td></tr>'; }).join('');
  grid.innerHTML += card('Active Assistant Layers', '<table><tbody>' + layers + '</tbody></table>');

  var note = escapeHtml(d.note || '');
  grid.innerHTML += card('Server Note', '<p style="font-size:13px;color:var(--muted);line-height:1.6">' + (note || '—') + '</p>');

  // n8n widget (D2)
  grid.innerHTML += card('n8n Workflows', renderN8nStatus(lastN8n));
}

function renderN8nStatus(n) {
  if (!n) return '<p class="empty">Click reload to fetch n8n status</p>';
  if (n.error) return '<p class="empty" style="color:var(--red)">' + escapeHtml(n.error.message || 'unknown error') + '</p>';
  var dot = n.n8nOnline ? '<span class="status-dot ok"></span>' : '<span class="status-dot err"></span>';
  var rows = [
    ['Online', n.n8nOnline ? 'YES' : 'NO'],
    ['API key configured', n.apiKeyConfigured ? 'yes' : 'no'],
    ['Total workflows', String(n.totalWorkflows != null ? n.totalWorkflows : '—')],
    ['Active', String(n.activeWorkflows != null ? n.activeWorkflows : '—')],
    ['Inactive', String(n.inactiveWorkflows != null ? n.inactiveWorkflows : '—')],
    ['Missing expected', (n.missingWorkflows || []).length ? n.missingWorkflows.join(', ') : 'none'],
    ['Checked at', n.checkedAt || '—'],
  ];
  var head = '<p style="margin:0 0 8px">' + dot + ' <strong>' + (n.n8nOnline ? 'n8n online' : 'n8n offline') + '</strong></p>';
  var body = '<table class="kv">' + rows.map(function (r) { return '<tr><td>' + escapeHtml(r[0]) + '</td><td>' + escapeHtml(String(r[1])) + '</td></tr>'; }).join('') + '</table>';
  var wfList = '';
  if (Array.isArray(n.workflows) && n.workflows.length) {
    wfList = '<div class="table-wrap" style="margin-top:8px"><table><thead><tr><th>Name</th><th>Active</th></tr></thead><tbody>' + n.workflows.map(function (w) {
      return '<tr><td>' + escapeHtml(w.name) + '</td><td>' + (w.active ? '<span class="badge badge-g">YES</span>' : '<span class="badge badge-m">NO</span>') + '</td></tr>';
    }).join('') + '</tbody></table></div>';
  }
  if (n.workflowsError) wfList += '<p class="empty" style="text-align:left">workflows: ' + escapeHtml(n.workflowsError) + '</p>';
  return head + body + wfList;
}

async function refreshN8nStatus() {
  try {
    var res = await fetch('/api/n8n/status', { headers: authHeaders() });
    if (!res.ok && res.status !== 503) return;
    lastN8n = await res.json();
    if (activeTab === 'health' && lastHealth) renderHealth(lastHealth);
  } catch (err) { /* silent */ }
}

/* ── Alerts Tab (C3) ── */
async function refreshAlertBadge() {
  try {
    var data = await fetchJson('/api/alerts?status=open&limit=200');
    var openCount = (data.alerts || []).length;
    var badge = document.getElementById('alertBadge');
    if (badge) {
      badge.textContent = openCount;
      badge.className = 'badge ' + (openCount === 0 ? 'badge-g' : openCount < 5 ? 'badge-a' : 'badge-r');
    }
  } catch (err) { /* silent */ }
}

async function loadAlerts() {
  try {
    var status = document.getElementById('alertStatusFilter').value;
    var severity = document.getElementById('alertSeverityFilter').value;
    var qs = [];
    if (status) qs.push('status=' + encodeURIComponent(status));
    if (severity) qs.push('severity=' + encodeURIComponent(severity));
    qs.push('limit=100');
    var data = await fetchJson('/api/alerts?' + qs.join('&'));
    lastAlerts = data.alerts || [];
    renderAlerts(lastAlerts);
  } catch (err) {
    var list = document.getElementById('alertList');
    if (list) list.innerHTML = '<p class="empty" style="color:var(--red)">' + escapeHtml(err.message || String(err)) + '</p>';
  }
}

function renderAlerts(alerts) {
  var kpi = document.getElementById('alertsKpi');
  var list = document.getElementById('alertList');
  if (!kpi || !list) return;
  var bySeverity = { critical: 0, high: 0, medium: 0, low: 0 };
  var byStatus = { open: 0, acknowledged: 0, resolved: 0, dismissed: 0 };
  alerts.forEach(function (a) {
    if (bySeverity[a.severity] != null) bySeverity[a.severity]++;
    if (byStatus[a.status] != null) byStatus[a.status]++;
  });
  kpi.innerHTML =
    kpiCard('Open', byStatus.open, byStatus.open ? 'var(--red)' : 'var(--green)') +
    kpiCard('Acknowledged', byStatus.acknowledged, 'var(--amber)') +
    kpiCard('Critical', bySeverity.critical, bySeverity.critical ? 'var(--red)' : 'var(--green)') +
    kpiCard('High', bySeverity.high, bySeverity.high ? 'var(--orange)' : 'var(--green)') +
    kpiCard('Total', alerts.length, 'var(--accent)');
  if (!alerts.length) { list.innerHTML = '<p class="empty">No alerts match filter</p>'; return; }
  list.innerHTML = alerts.map(function (a) {
    var ackBtn = a.status === 'open'
      ? '<button class="btn accent" onclick="acknowledgeAlert(\'' + a.id + '\')">Acknowledge</button>'
      : '<span class="badge badge-m">' + escapeHtml(a.status) + '</span>';
    var ts = new Date(a.created_at).toLocaleString();
    var sev = severityBadge(a.severity);
    return (
      '<article class="alert-card sev-' + escapeHtml(a.severity) + ' status-' + escapeHtml(a.status) + '">' +
        '<header class="alert-head">' +
          '<span class="alert-time">' + escapeHtml(ts) + '</span>' +
          sev +
          '<span class="badge badge-m">' + escapeHtml(a.source) + '</span>' +
          (a.event_type ? '<span class="badge badge-m">' + escapeHtml(a.event_type) + '</span>' : '') +
        '</header>' +
        '<h3 class="alert-summary">' + escapeHtml(a.summary) + '</h3>' +
        (a.detail ? '<p class="alert-detail">' + escapeHtml(a.detail) + '</p>' : '') +
        '<footer class="alert-foot">' +
          (a.acknowledged_by ? '<span class="alert-meta">Ack by ' + escapeHtml(a.acknowledged_by) + '</span>' : '') +
          ackBtn +
        '</footer>' +
      '</article>'
    );
  }).join('');
}

async function acknowledgeAlert(id) {
  try {
    await fetchJson('/api/alerts/' + id + '/acknowledge', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ acknowledgedBy: 'dashboard' }),
    });
    toast('Alert acknowledged');
    await loadAlerts();
    await refreshAlertBadge();
  } catch (err) {
    toast('Ack failed: ' + (err.message || err));
  }
}

async function acknowledgeAllOpen() {
  if (!lastAlerts || !lastAlerts.length) { toast('No alerts loaded'); return; }
  var open = lastAlerts.filter(function (a) { return a.status === 'open'; });
  if (!open.length) { toast('No open alerts'); return; }
  if (!confirm('Acknowledge ' + open.length + ' open alert(s)?')) return;
  for (var i = 0; i < open.length; i++) {
    try {
      await fetchJson('/api/alerts/' + open[i].id + '/acknowledge', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ acknowledgedBy: 'dashboard-bulk' }),
      });
    } catch (err) { /* skip */ }
  }
  toast('Bulk acknowledged');
  await loadAlerts();
  await refreshAlertBadge();
}

function authHeaders(extra) {
  var token = tok();
  return Object.assign({ Authorization: 'Bearer ' + token }, extra || {});
}

async function fetchJson(path, options) {
  var res = await fetch(path, options || { headers: authHeaders() });
  if (res.status === 401) throw new Error('unauthorized');
  var data = await res.json().catch(function () { return {}; });
  if (!res.ok) throw new Error((data.error && (data.error.message || data.error)) || data.error || path + ' ' + res.status);
  return data;
}

function settledValue(result) {
  return result.status === 'fulfilled' ? result.value : null;
}

function rememberControlForm() {
  var pathEl = document.getElementById('projectPath');
  var slugEl = document.getElementById('projectSlug');
  var nameEl = document.getElementById('projectName');
  var topicsEl = document.getElementById('projectTopics');
  if (pathEl) controlFormState.path = pathEl.value.trim();
  if (slugEl) controlFormState.slug = slugEl.value.trim();
  if (nameEl) controlFormState.name = nameEl.value.trim();
  if (topicsEl) controlFormState.topics = topicsEl.value;
}

function currentControlSlug() {
  rememberControlForm();
  return controlFormState.slug || 'my-monorepo';
}

async function loadControlRoom() {
  var token = tok();
  if (!token) return;
  var slug = currentControlSlug();
  var slugParam = encodeURIComponent(slug);
  var results = await Promise.allSettled([
    fetchJson('/api/control-room/health'),
    fetchJson('/api/projects'),
    fetchJson('/api/sessions?projectSlug=' + slugParam),
    fetchJson('/api/metrics/tokens?projectSlug=' + slugParam + '&days=1'),
    fetchJson('/api/audit/events?limit=50'),
    fetchJson('/api/risk/logs?projectSlug=' + slugParam + '&limit=50'),
    fetchJson('/api/control-room/learning-loop?projectSlug=' + slugParam),
    fetchJson('/api/graphify/status?projectSlug=' + slugParam),
  ]);
  lastControl = {
    health: settledValue(results[0]),
    projects: settledValue(results[1]),
    sessions: settledValue(results[2]),
    metrics: settledValue(results[3]),
    audit: settledValue(results[4]),
    risks: settledValue(results[5]),
    learning: settledValue(results[6]),
    graphify: settledValue(results[7]),
    errors: results.map(function (r, i) { return r.status === 'rejected' ? { index: i, message: r.reason.message || String(r.reason) } : null; }).filter(Boolean),
    loadedAt: new Date().toISOString(),
  };
  controlDiag = lastControl.errors.map(function(e) {
    var names = ['health','projects','sessions','metrics','audit','risks','learning','graphify'];
    return names[e.index] + ': ' + e.message;
  }).join('\n');
  renderControl(lastControl);
}

function renderControl(data) {
  var kpi = document.getElementById('controlKpi');
  var grid = document.getElementById('controlGrid');
  var health = data.health || {};
  var projects = (data.projects && data.projects.projects) || [];
  var sessions = (data.sessions && data.sessions.sessions) || [];
  var events = (data.audit && data.audit.events) || [];
  var risks = (data.risks && data.risks.logs) || [];
  var learning = data.learning || {};
  var calls = data.metrics && data.metrics.summary ? data.metrics.summary.totalCalls : 0;
  var loopColor = learning.status === 'synced' ? 'var(--green)' : (learning.status === 'degraded' ? 'var(--amber)' : 'var(--red)');

  kpi.innerHTML =
    kpiCard('Safe', health.safe ? 'YES' : 'NO', health.safe ? 'var(--green)' : 'var(--red)') +
    kpiCard('Projects', projects.length, 'var(--accent)') +
    kpiCard('Sessions', sessions.length, 'var(--accent2)') +
    kpiCard('Token Calls', calls || 0, 'var(--amber)') +
    kpiCard('Avg Latency', (data.metrics && data.metrics.summary && data.metrics.summary.avgLatency) ? fmtMs(data.metrics.summary.avgLatency) : '—', 'var(--muted)') +
    kpiCard('Audit Events', events.length, 'var(--text)') +
    kpiCard('Learning Loop', (learning.status || 'n/a').toUpperCase(), loopColor) +
    kpiCard('Risk Logs', risks.length, risks.length ? 'var(--orange)' : 'var(--green)');

  grid.innerHTML = controlImportCard() +
    (controlDiag ? card('Control Room Diagnostics', '<pre class="code-block">' + escapeHtml(controlDiag) + '</pre>') : '') +
    card('Graphify Evidence Graph', renderGraphifyStatus(data.graphify)) +
    card('Learning Loop (n8n &rarr; Hermes)', renderLearningLoop(learning)) +
    card('Local Health', renderControlHealth(health)) +
    card('Project List', renderProjects(projects)) +
    card('Sessions', renderSessions(sessions)) +
    card('Token Metrics', renderTokenMetrics(data.metrics)) +
    card('Audit Ledger', renderAudit(events)) +
    card('Risk Logs', renderRiskLogs(risks)) +
    renderControlErrors(data.errors);
}

function renderGraphifyTab(g) {
  var kpi = document.getElementById('graphifyKpi');
  var grid = document.getElementById('graphifyGrid');
  if (!kpi || !grid) return;
  if (!g || !g.available) {
    kpi.innerHTML = kpiCard('Status', 'Unavailable', 'var(--red)');
    grid.innerHTML = renderGraphifyStatus(g);
    return;
  }
  kpi.innerHTML =
    kpiCard('Version', g.version || '—', 'var(--accent)') +
    kpiCard('Nodes', g.nodes || 0, 'var(--accent2)') +
    kpiCard('Edges', g.edges || 0, 'var(--green)') +
    kpiCard('Communities', g.communities || 0, 'var(--amber)') +
    kpiCard('Tree HTML', g.treeHtml ? 'YES' : 'NO', g.treeHtml ? 'var(--green)' : 'var(--muted)');
  grid.innerHTML = renderGraphifyStatus(g);
}

function renderGraphifyStatus(g) {
  if (!g || !g.available) {
    return '<div class="empty-state">' +
      '<p class="empty-title">Graphify belum siap</p>' +
      '<p class="empty-desc">Graphify adalah engine evidence graph (code map) opsional. Hermes tetap berjalan tanpa ini.</p>' +
      (g && g.error ? '<pre class="code-block" style="text-align:left">' + escapeHtml(g.error) + '</pre>' : '') +
      '<div class="code-block">uv tool install graphifyy[mcp]</div>' +
      '<p class="empty-desc">Setelah install, klik <strong>Build Graphify</strong> untuk membuat graph dari project.</p>' +
      '</div>';
  }
  var rows = [
    ['Version', g.version || '—'],
    ['Graph Nodes', g.nodes != null ? String(g.nodes) : '—'],
    ['Graph Edges', g.edges != null ? String(g.edges) : '—'],
    ['Communities', g.communities != null ? String(g.communities) : '—'],
  ];
  var html = '<table class="kv">' + rows.map(function (r) { return '<tr><td>' + escapeHtml(r[0]) + '</td><td>' + escapeHtml(String(r[1])) + '</td></tr>'; }).join('') + '</table>';
  if (g.nodes > 0) {
    html += '<div class="actions-row" style="margin-top:8px"><button class="btn accent" onclick="queryGraphify()">Query Graph</button><button class="btn" onclick="openGraphTree()" title="D3 collapsible tree visualisasi kode">Open Graph Tree</button><button class="btn" onclick="viewGraphReport()">View Report</button></div>';
  } else {
    html += '<p class="empty" style="text-align:left;margin-top:8px">Graphify terinstall tapi graph belum dibuat. Klik <strong>Build Graphify</strong> di Project Import.</p>';
  }
  return html;
}

async function queryGraphify() {
  try {
    var q = prompt('Tanya Graphify:');
    if (!q) return;
    var slug = currentControlSlug();
    if (!slug) { toast('Isi Slug dulu (atau import project terlebih dahulu)'); return; }
    var result = await fetchJson('/api/graphify/query', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ projectSlug: slug, question: q }),
    });
    toast('Graphify: ' + result.nodes.length + ' nodes');
  } catch (err) {
    toast('Graphify query failed: ' + (err.message || err));
  }
}

function openGraphTree() {
  var slug = currentControlSlug();
  if (!slug) { toast('Isi Slug dulu'); return; }
  window.open('/api/graphify/tree?projectSlug=' + encodeURIComponent(slug), '_blank');
}

async function viewGraphReport() {
  var slug = currentControlSlug();
  if (!slug) { toast('Isi Slug dulu'); return; }
  try {
    var res = await fetch('/api/graphify/report?projectSlug=' + encodeURIComponent(slug));
    if (!res.ok) { toast('Report tidak ditemukan — build Graphify dulu'); return; }
    var text = await res.text();
    var lines = text.split('\n').slice(0, 40);
    alert('GRAPH_REPORT.md (40 baris pertama):\n\n' + lines.join('\n'));
  } catch (err) {
    toast('Gagal baca report: ' + (err.message || err));
  }
}

function renderLearningLoop(l) {
  if (!l || !Object.keys(l).length) return '<p class="empty">Unavailable</p>';
  var rows = [
    ['Status', l.status || '—'],
    ['Enabled', l.enabled ? 'yes' : 'no'],
    ['Audit Events (24h)', l.auditEventsLast24h != null ? String(l.auditEventsLast24h) : '—'],
    ['Feedback Inserted (24h)', l.feedbackInsertedLast24h != null ? String(l.feedbackInsertedLast24h) : '—'],
    ['Knowledge Inserted (24h)', l.knowledgeInsertedLast24h != null ? String(l.knowledgeInsertedLast24h) : '—'],
  ];
  var html = '<table class="kv">' + rows.map(function (r) { return '<tr><td>' + escapeHtml(r[0]) + '</td><td>' + escapeHtml(String(r[1])) + '</td></tr>'; }).join('') + '</table>';
  if (l.status === 'db_disconnected') html += '<p class="empty" style="text-align:left">DB tidak terhubung — event hanya tercatat ke file ledger, Hermes tidak belajar. Cek HERMES_DATABASE_URL.</p>';
  else if (l.status === 'degraded') html += '<p class="empty" style="text-align:left">Sebagian event audit belum masuk memory. Cek log ingest.</p>';
  else if (l.status === 'disabled') html += '<p class="empty" style="text-align:left">Loop dimatikan via HERMES_LEARNING_LOOP_ENABLED=false.</p>';
  return html;
}

function controlImportCard() {
  var path = escapeHtml(controlFormState.path || 'my-monorepo');
  var slug = escapeHtml(controlFormState.slug || 'my-monorepo');
  var name = escapeHtml(controlFormState.name || '');
  var topics = escapeHtml(controlFormState.topics || '');
  return card('Project Import',
    '<div class="form-grid">' +
      '<div class="form-field full"><label for="projectPath">Project Path</label><input id="projectPath" value="' + path + '" autocomplete="off" placeholder="Folder path (absolut atau relatif ke workspace)" oninput="rememberControlForm()"></div>' +
      '<div class="form-field"><label for="projectSlug">Slug</label><input id="projectSlug" value="' + slug + '" autocomplete="off" placeholder="auto dari folder" oninput="rememberControlForm()"></div>' +
      '<div class="form-field"><label for="projectName">Name</label><input id="projectName" value="' + name + '" autocomplete="off" placeholder="auto dari folder" oninput="rememberControlForm()"></div>' +
      '<div class="form-field full"><label for="projectTopics">Topics JSON <span class="muted">(auto-generate jika kosong)</span></label><textarea id="projectTopics" oninput="rememberControlForm()">' + topics + '</textarea></div>' +
    '</div>' +
    '<input id="projectFolderPicker" type="file" webkitdirectory directory multiple style="display:none" onchange="importSelectedFolder(this.files)">' +
    '<div class="actions-row">' +
      '<button class="btn accent" onclick="chooseProjectFolder()" title="Browser: pilih folder, auto-detect, fill form (no DB import)">Detect & Fill (Browser)</button>' +
      '<button class="btn" onclick="importProjectPath()" title="Server: scan path, auto-detect, insert ke DB">Detect & Import (Server Path)</button>' +
      '<button class="btn" onclick="buildGraphify()" title="Build graph dari project aktif (butuh Graphify terinstall)">Build Graphify</button>' +
      '<button class="btn" onclick="loadControlRoom()" title="Refresh data Control Room">Reload</button>' +
    '</div>' +
    '<div class="help-box" style="margin-top:12px">' +
      '<p><strong>Detect & Fill (Browser):</strong> pilih folder lewat file picker — client scan, auto-detect stack, isi form (tanpa DB import).</p>' +
      '<p><strong>Detect & Import (Server Path):</strong> isi <strong>Project Path</strong> di atas, lalu klik — server scan, auto-detect, insert ke DB.</p>' +
      '<p><strong>Build Graphify:</strong> butuh Graphify terinstall. Path baca dari <strong>Project Path</strong> di atas; slug baca dari <strong>Slug</strong>.</p>' +
    '</div>'
  );
}

async function importProject() {
  try {
    var slug = document.getElementById('projectSlug').value.trim();
    var name = document.getElementById('projectName').value.trim();
    var topics = JSON.parse(document.getElementById('projectTopics').value);
    var result = await fetchJson('/api/projects/import', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ slug: slug, name: name, topics: topics }),
    });
    toast('Imported ' + result.slug);
    await loadControlRoom();
    await loadProjectsForChat();
  } catch (err) {
    toast('Import failed: ' + (err.message || err));
  }
}

function chooseProjectFolder() {
  var picker = document.getElementById('projectFolderPicker');
  if (picker) picker.click();
}

async function importSelectedFolder(files) {
  try {
    var list = Array.from(files || []);
    if (!list.length) return;
    var firstPath = list[0].webkitRelativePath || list[0].name;
    var folder = firstPath.split('/')[0] || 'project';
    var names = new Set(list.map(function (file) { return file.webkitRelativePath || file.name; }));
    var markers = [];
    function has(path) { return names.has(folder + '/' + path) || names.has(path); }
    function hasPrefix(path) { return list.some(function (file) { return (file.webkitRelativePath || file.name).startsWith(folder + '/' + path); }); }
    if (has('composer.json')) markers.push('composer.json');
    if (has('artisan')) markers.push('artisan');
    if (hasPrefix('app/Http/')) markers.push('app/Http');
    if (has('routes/web.php')) markers.push('routes/web.php');
    if (has('routes/api.php')) markers.push('routes/api.php');
    if (hasPrefix('Modules/')) markers.push('Modules');
    if (has('package.json')) markers.push('package.json');
    if (has('tsconfig.json')) markers.push('tsconfig.json');
    if (has('apps/backend/prisma/schema.prisma') || has('prisma/schema.prisma')) markers.push('prisma');
    var frameworks = [];
    if (markers.includes('artisan') || markers.includes('app/Http') || markers.includes('routes/web.php') || markers.includes('routes/api.php')) frameworks.push('laravel');
    if (markers.includes('Modules')) frameworks.push('laravel-modules');
    if (markers.includes('prisma')) frameworks.push('prisma');
    var stack = frameworks.includes('laravel') ? 'laravel' : markers.includes('composer.json') ? 'php' : markers.includes('tsconfig.json') ? 'typescript' : markers.includes('package.json') ? 'javascript' : 'unknown';
    var slug = folder.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
    var topics = [{ topic: 'project', label: 'Project Overview', authority: markers, conflicts: [], nextAction: 'review', bootAllowlist: markers }];
    if (stack !== 'unknown') topics.push({ topic: stack, label: stack + ' Stack', authority: markers, conflicts: [], nextAction: 'review', bootAllowlist: markers });
    frameworks.forEach(function (framework) { topics.push({ topic: framework, label: framework + ' Framework', authority: markers, conflicts: [], nextAction: 'review', bootAllowlist: markers }); });
    document.getElementById('projectPath').value = folder;
    document.getElementById('projectSlug').value = slug;
    document.getElementById('projectName').value = folder;
    document.getElementById('projectTopics').value = JSON.stringify(topics, null, 2);
    rememberControlForm();
    controlDiag = 'Detected folder: ' + folder + '\nSlug: ' + slug + '\nStack: ' + stack + '\nMarkers: ' + (markers.join(', ') || 'none') + '\n\nBrowser detect only fills form. Use Server Path import if DB import needed.';
    toast('Detected ' + slug + ' (' + stack + ')');
    await loadControlRoom();
  } catch (err) {
    toast('Folder import failed: ' + (err.message || err));
  }
}

async function buildGraphify() {
  try {
    rememberControlForm();
    var path = controlFormState.path;
    var slug = controlFormState.slug;
    if (!path) { toast('Isi Project Path dulu'); return; }
    if (!slug) {
      var parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
      var last = parts[parts.length - 1] || 'project';
      slug = last.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
      controlFormState.slug = slug;
      document.getElementById('projectSlug').value = slug;
    }
    toast('Building Graphify... (bisa 2-10 menit)');
    var result = await fetchJson('/api/projects/build-graphify', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ path: path, projectSlug: slug }),
    });
    toast('Graphify built: ' + result.nodes + ' nodes, ' + result.edges + ' edges');
    await loadControlRoom();
  } catch (err) {
    controlDiag = 'Build Graphify error:\n' + (err.message || String(err));
    toast('Graphify build failed: ' + (err.message || err));
    await loadControlRoom();
  }
}

async function importProjectPath() {
  try {
    var path = document.getElementById('projectPath').value.trim();
    var slug = document.getElementById('projectSlug').value.trim();
    var name = document.getElementById('projectName').value.trim();
    if (!path) { toast('Isi Project Path dulu'); return; }
    var result = await fetchJson('/api/projects/import-path', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ path: path, slug: slug || undefined, name: name || undefined }),
    });
    document.getElementById('projectSlug').value = result.slug || slug;
    document.getElementById('projectName').value = result.name || name;
    if (result.root) document.getElementById('projectPath').value = result.root;
    rememberControlForm();
    toast('Imported ' + result.slug + ' (' + (result.stack && result.stack.stack || 'unknown') + ')');
    await loadControlRoom();
    await loadProjectsForChat();
  } catch (err) {
    controlDiag = 'Import path error:\n' + (err.message || String(err));
    toast('Import path failed: ' + (err.message || err));
    await loadControlRoom();
  }
}

function renderControlHealth(h) {
  if (!h || !Object.keys(h).length) return '<p class="empty">Unavailable</p>';
  var local = h.local || {};
  var rows = [
    ['Status', h.status || '—'],
    ['Active Project', h.activeProject || '—'],
    ['Database Configured', local.databaseConfigured ? 'yes' : 'no'],
    ['Audit Directory', local.auditDirectory ? 'yes' : 'no'],
    ['Backup Directory', local.backupDirectory ? 'yes' : 'no'],
    ['n8n Workflow Directory', local.n8nWorkflowDirectory ? 'yes' : 'no'],
    ['Backup Count', h.backup ? String(h.backup.count) : '—'],
    ['Backup Newest', h.backup && h.backup.newest ? h.backup.newest : '—'],
    ['Backup Age (h)', h.backup && h.backup.newestAgeHours != null ? String(Math.round(h.backup.newestAgeHours)) : '—'],
  ];
  return '<table><tbody>' + rows.map(function (r) { return '<tr><td>' + escapeHtml(r[0]) + '</td><td>' + escapeHtml(String(r[1])) + '</td></tr>'; }).join('') + '</tbody></table>';
}

function renderProjects(projects) {
  if (!projects.length) return '<p class="empty">No projects or DB unavailable</p>';
  return '<div class="table-wrap"><table><thead><tr><th>Slug</th><th>Name</th><th>Stack</th><th>Frameworks</th><th>Markers</th><th>Topics</th></tr></thead><tbody>' + projects.map(function (p) {
    return '<tr><td>' + escapeHtml(p.slug) + '</td><td>' + escapeHtml(p.name) + '</td><td><span class="badge badge-m">' + escapeHtml(p.stack || 'unknown') + '</span></td><td>' + escapeHtml((p.frameworks || []).join(', ') || '—') + '</td><td>' + escapeHtml((p.markers || []).slice(0, 5).join(', ') || (p.rootExists === false ? 'repo missing' : '—')) + '</td><td><span class="badge badge-m">' + escapeHtml(p.topicCount) + '</span></td></tr>';
  }).join('') + '</tbody></table></div>';
}

function renderSessions(sessions) {
  if (!sessions.length) return '<p class="empty">No active sessions</p>';
  return '<div class="table-wrap"><table><thead><tr><th>Token</th><th>Project</th><th>Source</th><th>Expires</th></tr></thead><tbody>' + sessions.map(function (s) {
    return '<tr><td>' + escapeHtml(s.sessionToken) + '</td><td>' + escapeHtml(s.activeProject) + '</td><td>' + escapeHtml(s.eventSource) + '</td><td>' + escapeHtml(s.expiresAt) + '</td></tr>';
  }).join('') + '</tbody></table></div>';
}

function renderTokenMetrics(metrics) {
  if (!metrics || !metrics.summary) return '<p class="empty">Metrics unavailable</p>';
  var s = metrics.summary;
  var roles = Object.entries(s.byRole || {}).map(function (r) {
    return '<tr><td>' + escapeHtml(r[0]) + '</td><td>' + (r[1].count || 0) + '</td><td>' + (r[1].input || 0) + '</td><td>' + (r[1].output || 0) + '</td></tr>';
  }).join('');
  var safety = metrics.safety || {};
  return '<table><tbody><tr><td>Total Calls</td><td>' + (s.totalCalls || 0) + '</td></tr><tr><td>Total Input</td><td>' + (s.totalInput || 0) + '</td></tr><tr><td>Total Output</td><td>' + (s.totalOutput || 0) + '</td></tr><tr><td>Avg Latency</td><td>' + fmtMs(s.avgLatency || 0) + '</td></tr><tr><td>Executor Calls</td><td>' + (safety.executorCalls || 0) + '</td></tr><tr><td>Errors</td><td>' + (safety.errors || 0) + '</td></tr><tr><td>Timeouts</td><td>' + (safety.timeouts || 0) + '</td></tr></tbody></table>' +
    '<div class="table-wrap"><table><thead><tr><th>Role</th><th>Calls</th><th>Input</th><th>Output</th></tr></thead><tbody>' + (roles || '<tr><td colspan="4">No role metrics</td></tr>') + '</tbody></table></div>';
}

function renderAudit(events) {
  if (!events.length) return '<p class="empty">No audit events</p>';
  return '<div class="table-wrap"><table><thead><tr><th>Time</th><th>Source</th><th>Type</th><th>Severity</th><th>Summary</th></tr></thead><tbody>' + events.map(function (e) {
    return '<tr><td>' + escapeHtml(e.ts || '') + '</td><td>' + escapeHtml(e.source || '') + '</td><td>' + escapeHtml(e.eventType || '') + '</td><td>' + severityBadge(e.severity) + '</td><td>' + escapeHtml(e.summary || '') + '</td></tr>';
  }).join('') + '</tbody></table></div>';
}

function renderRiskLogs(logs) {
  if (!logs.length) return '<p class="empty">No risk logs</p>';
  return '<div class="table-wrap"><table><thead><tr><th>Project</th><th>Risk</th><th>Gate</th><th>Domain</th><th>Path</th><th>Reason</th></tr></thead><tbody>' + logs.map(function (r) {
    return '<tr><td>' + escapeHtml(r.projectSlug || '') + '</td><td>' + severityBadge(r.riskLevel) + '</td><td>' + escapeHtml(r.policyGate || '') + '</td><td>' + escapeHtml(r.matchedDomain || '') + '</td><td>' + escapeHtml(r.path || '') + '</td><td>' + escapeHtml(r.reason || '') + '</td></tr>';
  }).join('') + '</tbody></table></div>';
}

function severityBadge(severity) {
  var s = String(severity || 'low').toLowerCase();
  var cls = s === 'critical' ? 'badge-r' : s === 'high' ? 'badge-o' : s === 'medium' ? 'badge-a' : 'badge-g';
  return '<span class="badge ' + cls + '">' + escapeHtml(s.toUpperCase()) + '</span>';
}

function renderControlErrors(errors) {
  if (!errors || !errors.length) return '';
  return card('Endpoint Errors', '<pre class="code-block">' + escapeHtml(JSON.stringify(errors, null, 2)) + '</pre>');
}

/* ── Export ── */
function exportJson() {
  var payload = {
    analytics: lastData,
    llmMetrics: lastLlm,
    health: lastHealth,
    controlRoom: lastControl,
    exportedAt: new Date().toISOString(),
  };
  var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = 'hermes-dashboard-' + new Date().toISOString().slice(0, 10) + '.json';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  toast('Exported ✓');
}

/* ── Chat ── */
let chatSessionId = localStorage.getItem('chatSessionId') || null;
let chatHistory = JSON.parse(localStorage.getItem('chatHistory') || '[]');

function generateSessionId() { return 'dashboard-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10); }

function resetChatSession() {
  chatSessionId = generateSessionId();
  localStorage.setItem('chatSessionId', chatSessionId);
  chatHistory = [];
  localStorage.setItem('chatHistory', '[]');
  document.getElementById('chatSessionInfo').textContent = 'Session: ' + chatSessionId.slice(0, 16) + '...';
  document.getElementById('chatMessages').innerHTML = '';
  toast('Session baru dibuat');
}

// Load chat history from localStorage
function loadChatHistory() {
  if (chatSessionId) {
    document.getElementById('chatSessionInfo').textContent = 'Session: ' + chatSessionId.slice(0, 16) + '...';
    chatHistory.forEach(function(h) {
      appendChatBubble(h.role, h.content, h.meta, false);
    });
  }
}

// Load project list for chat selector
async function loadProjectsForChat() {
  try {
    var data = await fetchJson('/api/projects');
    var projects = data.projects || [];
    projectsList = projects;
    var select = document.getElementById('chatProject');
    if (!select || !projects.length) return;
    var current = select.value;
    select.innerHTML = '';
    projects.forEach(function(p) {
      var opt = document.createElement('option');
      opt.value = p.slug;
      opt.textContent = (p.name || p.slug) + (p.stack ? ' · ' + p.stack : '');
      select.appendChild(opt);
    });
    if (current) select.value = current;
    else select.value = 'my-monorepo';
  } catch (err) {
    console.warn('Failed to load projects for chat:', err);
  }
}

async function sendChat() {
  var input = document.getElementById('chatInput');
  var rawQuestion = input.value.trim();
  if (!rawQuestion) return;
  var token = tok();
  if (!token) { toast('Enter API token first'); return; }

  var wantsDetail = /\b(detail|detailed|sumber|bukti|evidence|lengkap|rinci|panjang|mendalam|full|deep|analisa penuh|analisis penuh)\b/i.test(rawQuestion);
  var wantsShort = /\b(short|ringkas|singkat|compact|pendek)\b/i.test(rawQuestion);
  var question = rawQuestion.replace(/\b(detail|detailed|sumber|bukti|evidence|lengkap|rinci|panjang|mendalam|full|deep|analisa penuh|analisis penuh|short|ringkas|singkat|compact|pendek)\b/gi, '').replace(/\s+/g, ' ').trim();
  if (!question) { question = rawQuestion; }

  if (!chatSessionId) { chatSessionId = generateSessionId(); localStorage.setItem('chatSessionId', chatSessionId); }
  document.getElementById('chatSessionInfo').textContent = 'Session: ' + chatSessionId.slice(0, 16) + '...';

  var project = document.getElementById('chatProject').value || 'my-monorepo';
  var backend = document.getElementById('chatBackend').value || 'hermes-v2';
  var container = document.getElementById('chatMessages');

  // Save to history
  chatHistory.push({ role: 'user', content: rawQuestion, meta: null });
  localStorage.setItem('chatHistory', JSON.stringify(chatHistory));

  // User bubble
  appendChatBubble('user', rawQuestion, null);
  input.value = '';
  input.style.height = 'auto';

  // Loading
  var loadingId = 'loading-' + Date.now();
  container.innerHTML += '<div class="chat-message assistant" id="' + loadingId + '"><div class="chat-bubble">' + (backend === 'n8n' ? 'Mengirim ke n8n...' : 'Thinking...') + '</div></div>';
  container.scrollTop = container.scrollHeight;

  try {
    var res;
    if (backend === 'n8n') {
      // Send via n8n webhook (same as Telegram flow)
      res = await fetch(n8nUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: question,
          sessionId: chatSessionId,
          source: 'dashboard',
          projectSlug: project,
          userId: 'dashboard-user',
        }),
      });
    } else {
      // Direct to hermes-v2 (original)
      res = await fetch('/v1/chat/completions', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          model: 'hermes-v2',
          messages: [{ role: 'user', content: question }],
          sessionId: chatSessionId,
          source: 'dashboard',
          projectSlug: project,
          compact: !wantsDetail,
          showEvidence: wantsDetail,
        }),
      });
    }

    var el = document.getElementById(loadingId);
    if (el) el.remove();

    if (res.status === 401) { toast('Unauthorized'); return; }
    if (!res.ok) {
      appendChatBubble('assistant', 'Error: ' + res.status + ' (' + backend + ')', null);
      return;
    }

    var data = await res.json();
    var content, meta;
    if (backend === 'n8n') {
      // n8n response format
      content = data.response || data.message || data.answer || JSON.stringify(data);
      meta = { project: project, source: 'n8n' };
    } else {
      content = data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : 'No response';
      meta = data.hermes || {};
    }

    // Save to history
    chatHistory.push({ role: 'assistant', content: content, meta: meta });
    localStorage.setItem('chatHistory', JSON.stringify(chatHistory));

    appendChatBubble('assistant', content, meta);
  } catch (err) {
    var el2 = document.getElementById(loadingId);
    if (el2) el2.remove();
    appendChatBubble('assistant', 'Error: ' + (err.message || err) + ' (backend: ' + backend + ')', null);
  }
}

function appendChatBubble(role, content, meta, save) {
  if (save !== false) {
    // Save to history
    if (!chatHistory.find(h => h.content === content && h.role === role)) {
      chatHistory.push({ role: role, content: content, meta: meta });
      localStorage.setItem('chatHistory', JSON.stringify(chatHistory.slice(-50))); // Keep last 50
    }
  }

  var container = document.getElementById('chatMessages');
  var html = '<div class="chat-message ' + role + '"><div class="chat-bubble">' + escapeHtml(content) + '</div>';
  if (meta && (meta.showEvidence || meta.llmUsed || meta.reconcile || meta.confidence || meta.source || meta.stack)) {
    html += '<div class="chat-meta">';
    html += 'Conf: ' + (meta.confidence || '—') + '% | ';
    html += 'LLM: ' + (meta.llmUsed ? 'yes' : 'no') + ' | ';
    html += 'Src: ' + escapeHtml(meta.source || meta.sourceType || '—') + ' | ';
    html += 'Project: ' + escapeHtml(meta.project || '—');
    if (meta.stack) html += ' | Stack: ' + escapeHtml(meta.stack) + (meta.frameworks && meta.frameworks.length ? ' (' + escapeHtml(meta.frameworks.join(', ')) + ')' : '');
    if (meta.reconcile && meta.reconcile.oneLine) html += ' | Risk: ' + escapeHtml(meta.reconcile.oneLine);
    html += '</div>';
  }
  html += '<div class="chat-feedback">' +
    '<button onclick="sendFeedback(\'' + role + '\', \'' + escapeAttr(content) + '\', \'good\')">👍</button>' +
    '<button onclick="sendFeedback(\'' + role + '\', \'' + escapeAttr(content) + '\', \'bad\')">👎</button>' +
    '</div>';
  html += '</div>';
  container.innerHTML += html;
  container.scrollTop = container.scrollHeight;
}

function escapeAttr(str) { return String(str).replace(/[&<>"']/g, '').slice(0, 200); }

async function sendFeedback(role, answer, rating) {
  var token = tok();
  if (!token) return;
  try {
    await fetch('/api/feedback', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        sessionId: chatSessionId || '',
        source: 'dashboard',
        projectSlug: document.getElementById('chatProject').value,
        question: (chatHistory.slice(-2)[0] || {}).content || '',
        answer: answer,
        rating: rating,
        feedbackType: rating === 'good' ? 'reuse' : 'reject',
      }),
    });
    toast(rating === 'good' ? '👍 Terima kasih!' : '👎 Dicatat');
  } catch (err) {
    // silent
  }
}

document.getElementById('chatInput').addEventListener('keydown', function (e) {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); }
});

/* ── Nous⇄Hermes Bridge Tab ── */
async function loadBridge() {
  var token = tok();
  if (!token) return;
  try {
    var [health, llm, sessions, metrics, audit, learning, analytics] = await Promise.all([
      fetchJson('/api/health').catch(function() { return null; }),
      fetchJson('/api/llm-metrics').catch(function() { return null; }),
      fetchJson('/api/sessions').catch(function() { return null; }),
      fetchJson('/api/metrics/tokens?projectSlug=my-monorepo&days=1').catch(function() { return null; }),
      fetchJson('/api/audit/events?limit=20').catch(function() { return null; }),
      fetchJson('/api/control-room/learning-loop?projectSlug=my-monorepo').catch(function() { return null; }),
      fetchJson('/api/analytics').catch(function() { return null; }),
    ]);
    lastBridge = {
      health: health,
      llm: llm,
      sessions: sessions,
      metrics: metrics,
      audit: audit,
      learning: learning,
      analytics: analytics,
      loadedAt: new Date().toISOString(),
    };
    renderBridge(lastBridge);
  } catch (err) {
    console.error('Bridge load error:', err);
  }
}

function bridgeVerdict(item) {
  var cls = item.ok ? 'verdict-ok' : (item.warn ? 'verdict-warn' : 'verdict-bad');
  return '<div class="bridge-verdict ' + cls + '"><strong>' + escapeHtml(item.label) + '</strong><span>' + escapeHtml(item.value) + '</span><p>' + escapeHtml(item.note) + '</p></div>';
}

function renderMermaidBridge(input) {
  var chart = [
    'flowchart LR',
    '  U[User / PM] --> N[Nous Gateway]',
    '  U --> D[Dashboard Chat]',
    '  U --> A[n8n / OpenAI Client]',
    '  N -->|MCP tools if needed| M[Hermes MCP]',
    '  N -->|flexible direct LLM path| R[9router / Planner]',
    '  D -->|/v1/chat/completions| H[Hermes v2 Composer]',
    '  A -->|/v1 or /api/audit/events| H',
    '  M --> E[Evidence Search]',
    '  H --> E',
    '  E --> C[Context Pack: repo + docs + memory + graph]',
    '  C --> L[Internal LLM]',
    '  L --> G[Critic + Guard]',
    '  G --> O[Answer]',
    '  G -->|if safe| K[assistant_knowledge low-trust]',
    '  A -->|audit event| F[assistant_feedback]',
    '  F --> P[Learning Loop]',
    '  P -->|safe only| K',
    '  K -->|later retrieval| C',
    '  PM[PM Approval / Code Evidence] --> X[Promotion Gate]',
    '  X --> S[canonical / code source of truth]',
    '  S --> C',
    '  classDef live fill:#0f2d1b,stroke:#22c55e,color:#e4ecf7',
    '  classDef warn fill:#33250b,stroke:#f59e0b,color:#e4ecf7',
    '  classDef todo fill:#20183a,stroke:#818cf8,color:#e4ecf7',
    '  class H,E,C,L,G,O,K,F,P live',
    '  class R,N,M warn',
    '  class X,S,PM todo',
  ].join('\n');
  return '<div class="mermaid bridge-mermaid">' + escapeHtml(chart) + '</div>';
}

function renderBridge(data) {
  var kpi = document.getElementById('bridgeKpi');
  var grid = document.getElementById('bridgeGrid');
  if (!kpi || !grid) return;

  var health = data.health || {};
  var llm = data.llm || {};
  var sessions = (data.sessions && data.sessions.sessions) || [];
  var metrics = data.metrics || {};
  var auditEvents = (data.audit && data.audit.events) || [];
  var learning = data.learning || {};
  var analytics = data.analytics && data.analytics.analytics ? data.analytics.analytics : {};
  var trustRows = analytics.trustLabelMix || [];
  var canonicalCount = trustRows.reduce(function(sum, row) {
    var label = String(row.trustLabel || '').toLowerCase();
    return sum + ((label === 'canonical' || label === 'code') ? Number(row.count || 0) : 0);
  }, 0);
  var telegramSess = sessions.filter(function(s) { return s.eventSource === 'telegram'; });
  var dashboardSess = sessions.filter(function(s) { return s.eventSource === 'dashboard' || s.eventSource === 'unknown'; });
  var n8nSess = sessions.filter(function(s) { return s.eventSource === 'n8n'; });
  var tokenCalls = (metrics.summary && metrics.summary.totalCalls) || 0;
  var knowledge24h = learning.knowledgeInsertedLast24h != null ? learning.knowledgeInsertedLast24h : 0;
  var feedback24h = learning.feedbackInsertedLast24h != null ? learning.feedbackInsertedLast24h : 0;
  var composerLive = health.status === 'ok' && health.llm === true;
  var runtimeUsed = (llm.total || 0) > 0 || tokenCalls > 0;
  var learningLive = learning.status === 'synced';
  var sourceTruthReady = canonicalCount > 0;

  kpi.innerHTML =
    kpiCard('Composer Server', composerLive ? 'JALAN' : 'CEK', composerLive ? 'var(--green)' : 'var(--red)') +
    kpiCard('Composer Calls', llm.total || 0, runtimeUsed ? 'var(--green)' : 'var(--amber)') +
    kpiCard('Learning Loop', (learning.status || 'unknown').toUpperCase(), learningLive ? 'var(--green)' : 'var(--amber)') +
    kpiCard('Knowledge 24h', knowledge24h, knowledge24h ? 'var(--green)' : 'var(--muted)') +
    kpiCard('Feedback 24h', feedback24h, feedback24h ? 'var(--green)' : 'var(--muted)') +
    kpiCard('Canonical/Code Rows', canonicalCount, sourceTruthReady ? 'var(--green)' : 'var(--accent2)');

  var verdicts = [
    { label: 'Apakah Hermes v2 jalan?', value: composerLive ? 'YA' : 'TIDAK / belum kebaca', ok: composerLive, note: composerLive ? 'Endpoint /api/health OK dan LLM aktif.' : 'Cek server :8731, token, atau HERMES_DATABASE_URL.' },
    { label: 'Apakah flow composer terpakai?', value: runtimeUsed ? 'YA, ada call' : 'BELUM ADA BUKTI LIVE', ok: runtimeUsed, warn: !runtimeUsed, note: runtimeUsed ? 'Ada LLM/token metrics dari Hermes v2.' : 'Belum ada call tercatat sejak server hidup atau metrics kosong.' },
    { label: 'Apakah data baru masuk memory?', value: knowledge24h || feedback24h ? 'YA' : 'BELUM 24 JAM INI', ok: Boolean(knowledge24h || feedback24h), warn: !(knowledge24h || feedback24h), note: 'Knowledge=' + knowledge24h + ', feedback=' + feedback24h + ' dalam 24 jam.' },
    { label: 'Apakah jadi source of truth?', value: sourceTruthReady ? 'ADA ' + canonicalCount + ' ROW' : 'BELUM OTOMATIS', ok: sourceTruthReady, warn: !sourceTruthReady, note: sourceTruthReady ? 'Sudah ada canonical/code di analytics.' : 'Perlu promotion gate: PM approval untuk canonical, repo/test evidence untuk code.' },
  ].map(bridgeVerdict).join('');

  var dataTiming = '<div class="flow-note-grid">' +
    '<div><strong>Kapan Hermes dapat data?</strong><ul><li><b>Saat menjawab via composer</b>: search repo/docs/memory dipakai real-time.</li><li><b>Saat jawaban lolos critic</b>: masuk assistant_knowledge low-trust.</li><li><b>Saat n8n/audit event masuk</b>: feedback + metadata disimpan learning loop.</li><li><b>Saat import/Graphify</b>: project map/evidence pointer diperbarui.</li></ul></div>' +
    '<div><strong>Kapan perlu inject lagi?</strong><ul><li>Kalau file baru belum pernah ditanya/search/import.</li><li>Kalau evidence cuma ada di disk tapi belum masuk Graphify/metadata.</li><li>Kalau jawaban masih llm_general/metadata_index dan perlu jadi pegangan.</li><li>Kalau mau jadi final: promote ke canonical/code.</li></ul></div>' +
    '</div>';

  grid.innerHTML =
    card('Verdict Live', '<div class="bridge-verdict-grid">' + verdicts + '</div>') +
    card('Flow Nous ⇄ Hermes v2', renderMermaidBridge({})) +
    card('Kapan Data Masuk / Perlu Inject', dataTiming);

  if (sessions.length) {
    var rows = sessions.slice(0, 8).map(function(s) {
      return '<tr><td>' + escapeHtml(s.sessionToken.slice(0, 16)) + '...</td>' +
        '<td>' + escapeHtml(s.activeProject) + '</td>' +
        '<td>' + escapeHtml(s.eventSource) + '</td>' +
        '<td>' + escapeHtml(s.expiresAt) + '</td></tr>';
    }).join('');
    grid.innerHTML += card('Session Aktif Ringkas', '<table><thead><tr><th>Token</th><th>Project</th><th>Source</th><th>Expires</th></tr></thead><tbody>' + rows + '</tbody></table>');
  }

  renderMermaidDiagrams();
}

/* ── DB Storage Tab ── */
async function loadStorage() {
  var token = tok();
  if (!token) return;
  try {
    var [control, audit, health] = await Promise.all([
      fetchJson('/api/control-room/health').catch(function() { return null; }),
      fetchJson('/api/audit/events?limit=50').catch(function() { return null; }),
      fetchJson('/api/health').catch(function() { return null; }),
    ]);
    lastStorage = {
      control: control,
      audit: audit,
      health: health,
      loadedAt: new Date().toISOString(),
    };
    renderStorage(lastStorage);
  } catch (err) {
    console.error('Storage load error:', err);
  }
}

function renderStorage(data) {
  var kpi = document.getElementById('storageKpi');
  var grid = document.getElementById('storageGrid');
  if (!kpi || !grid) return;

  var control = data.control || {};
  var local = control.local || {};
  var audit = data.audit || {};
  var events = audit.events || [];

  kpi.innerHTML =
    kpiCard('Audit Events', events.length, 'var(--accent)') +
    kpiCard('DB Configured', local.databaseConfigured ? 'YES' : 'NO', local.databaseConfigured ? 'var(--green)' : 'var(--red)') +
    kpiCard('Audit Dir', local.auditDirectory ? 'YES' : 'NO', local.auditDirectory ? 'var(--green)' : 'var(--red)') +
    kpiCard('Backup Dir', local.backupDirectory ? 'YES' : 'NO', local.backupDirectory ? 'var(--green)' : 'var(--red)') +
    kpiCard('Backup Count', control.backup ? control.backup.count : 0, 'var(--amber)') +
    kpiCard('Safe Mode', control.safe ? 'YES' : 'NO', control.safe ? 'var(--green)' : 'var(--red)');

  grid.innerHTML = '';

  // What Hermes stores to database
  var whatStored = '<div class="storage-list">' +
    '<h3>📦 Database Tables (PostgreSQL)</h3>' +
    '<ul>' +
    '<li><strong>projects</strong> — slug, name, topics, metadata</li>' +
    '<li><strong>workspace_sessions</strong> — session_token, project_id, repo_root, branch, touched_files, event_source, expires_at</li>' +
    '<li><strong>llm_metrics</strong> — role, model, latency, input_tokens, output_length, status, escalation_hops</li>' +
    '<li><strong>audit_events</strong> — source, event_type, severity, summary, detail, project_slug, created_at</li>' +
    '<li><strong>risk_logs</strong> — project_slug, risk_level, policy_gate, matched_domain, path, reason, created_at</li>' +
    '<li><strong>feedback</strong> — session_id, question, answer, rating, feedback_type, project_slug, created_at</li>' +
    '<li><strong>knowledge</strong> — question, answer, domain, confidence, trust_label, sources, llm_model, created_at</li>' +
    '<li><strong>alerts</strong> — severity, status, source, event_type, summary, detail, acknowledged_by, created_at</li>' +
    '</ul>' +
    '<h3>🗂️ File Storage (Local)</h3>' +
    '<ul>' +
    '<li><strong>logs/gateway.log</strong> — inbound messages, responses, errors</li>' +
    '<li><strong>logs/errors.log</strong> — MCP errors, tool failures</li>' +
    '<li><strong>logs/agent.log</strong> — agent reasoning, tool calls</li>' +
    '<li><strong>audit/ledger.jsonl</strong> — audit event ledger (immutable)</li>' +
    '<li><strong>sessions/*.json</strong> — session state (ephemeral)</li>' +
    '</ul>' +
    '</div>';
  grid.innerHTML += card('What Hermes Stores', whatStored);

  var intakeGuide = '<div class="storage-list">' +
    '<h3>Data baru masuk Hermes v2 lewat 4 pintu</h3>' +
    '<ul>' +
    '<li><strong>Chat</strong> — pertanyaan dijawab, lalu jawaban yang lolos critic bisa masuk knowledge low-trust.</li>' +
    '<li><strong>Audit event</strong> — n8n/control-room kirim event ke <code>/api/audit/events</code>, lalu learning loop simpan feedback/metadata.</li>' +
    '<li><strong>Import/Graphify</strong> — project scan, graph, metrics, dan pointer evidence masuk sebagai metadata/index.</li>' +
    '<li><strong>Promotion</strong> — PM/code evidence menaikkan data jadi canonical/code. Bagian ini masih perlu gate resmi.</li>' +
    '</ul>' +
    '<h3>Trust cepat</h3>' +
    '<ul>' +
    '<li><strong>llm_general</strong> = history belajar, bukan kebenaran final.</li>' +
    '<li><strong>metadata_index</strong> = pointer/peta evidence.</li>' +
    '<li><strong>curated/usable</strong> = cukup kuat, tapi belum final.</li>' +
    '<li><strong>canonical/code</strong> = source of truth setelah PM approval atau bukti repo/test.</li>' +
    '</ul>' +
    '</div>';
  grid.innerHTML += card('Kapan Data Baru Masuk', intakeGuide);

  // Recent audit events
  if (events.length) {
    var rows = events.slice(0, 10).map(function(e) {
      return '<tr><td>' + escapeHtml(e.ts || '') + '</td>' +
        '<td>' + escapeHtml(e.source || '') + '</td>' +
        '<td>' + escapeHtml(e.eventType || '') + '</td>' +
        '<td>' + severityBadge(e.severity) + '</td>' +
        '<td>' + escapeHtml(e.summary || '') + '</td></tr>';
    }).join('');
    grid.innerHTML += card('Recent Audit Events (10 terakhir)', '<table><thead><tr><th>Time</th><th>Source</th><th>Type</th><th>Severity</th><th>Summary</th></tr></thead><tbody>' + rows + '</tbody></table>');
  }

  // DB connection status
  var dbStatus = '<div class="storage-status">' +
    '<p><strong>Database URL:</strong> ' + (local.databaseConfigured ? '✅ Configured' : '❌ Not configured') + '</p>' +
    '<p><strong>Audit Directory:</strong> ' + (local.auditDirectory ? '✅ Exists' : '❌ Missing') + '</p>' +
    '<p><strong>Backup Directory:</strong> ' + (local.backupDirectory ? '✅ Exists' : '❌ Missing') + '</p>' +
    '<p><strong>Backups:</strong> ' + (control.backup && control.backup.count ? '✅ ' + control.backup.count + ' file(s)' : '⚠️ No backups') + '</p>' +
    '</div>';
  grid.innerHTML += card('Storage Status', dbStatus);
}

/* ── Boot ── */
refresh();
loadProjectsForChat();
loadChatHistory();
