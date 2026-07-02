/* Memory Graph Tab — Cytoscape.js with dagre / cose-bilkent / cose layout switching
 * Dependencies: shared functions (tok, card, kpiCard, escapeHtml, fetchJson, currentControlSlug)
 */

// Register cose-bilkent extension if available
if (window.cytoscape && window.cytoscapeCoseBilkent) {
  try {
    window.cytoscape.use(window.cytoscapeCoseBilkent);
  } catch (e) {
    console.warn('cose-bilkent registration failed', e);
  }
}

var memoryGraphLayout = 'cose-bilkent'; // default: organic cluster

function cyTrustColor(label) {
  var map = {
    canonical: '#22c55e', code: '#16a34a',
    curated: '#38bdf8', usable: '#7dd3fc',
    governance: '#818cf8',
    metadata_index: '#f59e0b',
    reference: '#64748b',
    needs_review: '#f97316',
    raw_sample: '#a78bfa',
    llm_general: '#6366f1',
    unverified: '#475569',
  };
  return map[label] || '#64748b';
}

function cyKindShape(kind) {
  return {
    knowledge: 'ellipse',
    question: 'round-rectangle',
    answer: 'round-hexagon',
    topic: 'round-rectangle',
    trust: 'diamond',
    feedback: 'triangle',
  }[kind] || 'ellipse';
}

function nodeSize(n) {
  if (n.kind === 'knowledge') {
    var conf = (n.meta && n.meta.confidence) || 50;
    var reuse = (n.meta && n.meta.reusedCount) || 0;
    return Math.max(26, Math.min(52, 20 + conf / 10 + reuse * 3));
  }
  if (n.kind === 'topic') return 34;
  if (n.kind === 'trust') return 28;
  return 22;
}

function memoryGraphElements(graph) {
  var nodes = graph.nodes || [];
  var edges = graph.edges || [];
  return nodes.map(function(n) {
    var color = n.kind === 'trust' ? cyTrustColor(n.label) : undefined;
    if (n.kind === 'knowledge' && n.meta && n.meta.trustLabel) color = cyTrustColor(n.meta.trustLabel);
    return { data: Object.assign({ id: n.id, label: n.label, kind: n.kind, title: n.title || n.label, size: nodeSize(n), color: color || '#64748b' }, n.meta || {}) };
  }).concat(edges.map(function(e) {
    var srcNode = nodes.find(function(x) { return x.id === e.source; });
    var color = '#334155';
    if (e.label === 'FEEDBACK') color = '#ef4444';
    if (e.label === 'TOPIC') color = '#f59e0b';
    if (e.label === 'TRUST') color = srcNode ? cyTrustColor(srcNode.label) : '#f97316';
    return { data: { id: e.id, source: e.source, target: e.target, label: e.label, color: color } };
  }));
}

function getMemoryGraphLayout() {
  var name = memoryGraphLayout;
  if (name === 'cose-bilkent' && window.cytoscapeCoseBilkent) {
    return {
      name: 'cose-bilkent',
      animate: 'end',
      animationDuration: 800,
      nodeRepulsion: 8000,
      idealEdgeLength: 120,
      gravity: 0.3,
      numIter: 1500,
      tile: true,
      fit: true,
      padding: 32,
    };
  }
  if (name === 'dagre' && window.dagre) {
    return {
      name: 'dagre',
      rankDir: 'LR',
      rankSep: 140,
      nodeSep: 40,
      edgeSep: 20,
      animate: false,
      fit: true,
      padding: 32,
    };
  }
  return {
    name: 'cose',
    animate: true,
    animationDuration: 600,
    nodeRepulsion: 4000,
    idealEdgeLength: 100,
    gravity: 0.2,
    fit: true,
    padding: 32,
  };
}

function renderMemoryGraph(data) {
  var kpi = document.getElementById('memoryGraphKpi');
  var grid = document.getElementById('memoryGraphGrid');
  if (!kpi || !grid) return;
  var graph = data && data.graph && !data.graph.error ? data.graph : null;
  if (!graph) {
    kpi.innerHTML = kpiCard('Status', 'Unavailable', 'var(--red)');
    grid.innerHTML = card('Memory Graph', '<p class="empty">Graph unavailable' + (data && data.graph && data.graph.error ? ': ' + escapeHtml(data.graph.error) : '') + '</p>');
    return;
  }
  var nodes = graph.nodes || [];
  var edges = graph.edges || [];
  var topics = [];
  var trustLabels = [];
  nodes.forEach(function(n) {
    if (n.kind === 'topic' && topics.indexOf(n.label) === -1) topics.push(n.label);
    if (n.kind === 'trust' && trustLabels.indexOf(n.label) === -1) trustLabels.push(n.label);
  });

  kpi.innerHTML =
    kpiCard('Nodes', nodes.length, 'var(--accent)') +
    kpiCard('Edges', edges.length, 'var(--accent2)') +
    kpiCard('Knowledge', graph.stats ? graph.stats.knowledgeRows : 0, 'var(--green)') +
    kpiCard('Feedback', graph.stats ? graph.stats.feedbackRows : 0, 'var(--amber)') +
    kpiCard('Topics', topics.length, 'var(--text)') +
    kpiCard('Trust Levels', trustLabels.length, 'var(--muted)');

  var legend = '<div class="memory-graph-legend">' +
    [{ kind: 'knowledge', label: 'Knowledge' },
     { kind: 'question', label: 'Question' },
     { kind: 'answer', label: 'Answer' },
     { kind: 'topic', label: 'Topic' },
     { kind: 'trust', label: 'Trust' },
     { kind: 'feedback', label: 'Feedback' }].map(function(item) {
      return '<span><i style="background:' + (item.kind === 'trust' ? cyTrustColor('curated') : { knowledge: '#38bdf8', question: '#818cf8', answer: '#22c55e', topic: '#f59e0b', feedback: '#ef4444' }[item.kind]) + '"></i>' + item.label + '</span>';
    }).join('') +
    '</div>';

  var filterTopicOpts = '<option value="">Semua Topic</option>' + topics.map(function(t) { return '<option value="' + escapeHtml(t) + '">' + escapeHtml(t) + '</option>'; }).join('');
  var filterTrustOpts = '<option value="">Semua Trust</option>' + trustLabels.map(function(t) { return '<option value="' + escapeHtml(t) + '">' + escapeHtml(t) + '</option>'; }).join('');
  var filterStatusOpts = '<option value="">Semua Status</option><option value="active">Active</option><option value="superseded">Superseded</option><option value="rejected">Rejected</option>';
  var controls = '<div class="memory-graph-controls">' +
    '<select id="memFilterTopic" onchange="applyMemoryGraphFilter()">' + filterTopicOpts + '</select>' +
    '<select id="memFilterTrust" onchange="applyMemoryGraphFilter()">' + filterTrustOpts + '</select>' +
    '<select id="memFilterStatus" onchange="applyMemoryGraphFilter()">' + filterStatusOpts + '</select>' +
    '<button class="btn accent" onclick="applyMemoryGraphFilter()">Filter</button>' +
    '<button class="btn" onclick="resetMemoryGraphFilter()">Reset</button>' +
    '<button class="btn" onclick="fitMemoryGraph()">Fit</button>' +
    '<button class="btn" onclick="toggleMemoryGraphLayout()">Layout: ' + memoryGraphLayout + '</button>' +
    '</div>';

  grid.innerHTML =
    card('Hermes Memory Graph', legend + controls + '<div id="memoryGraphCanvas" class="memory-graph-canvas"><div class="memory-graph-tooltip" id="memGraphTooltip"></div></div>') +
    card('Trust Coloring', '<div class="flow-note-grid">' +
      '<div><strong>High Trust</strong><ul><li><i style="background:#22c55e"></i> canonical — PM locked</li><li><i style="background:#16a34a"></i> code — verified</li><li><i style="background:#38bdf8"></i> curated — cleaned</li><li><i style="background:#7dd3fc"></i> usable — critic ok</li></ul></div>' +
      '<div><strong>Low Trust</strong><ul><li><i style="background:#818cf8"></i> governance</li><li><i style="background:#f59e0b"></i> metadata_index</li><li><i style="background:#6366f1"></i> llm_general</li><li><i style="background:#475569"></i> unverified</li></ul></div>' +
      '</div>');

  if (!window.cytoscape) {
    document.getElementById('memoryGraphCanvas').innerHTML = '<p class="empty">Cytoscape belum load. Cek koneksi CDN.</p>';
    return;
  }
  if (memoryGraphCy) memoryGraphCy.destroy();
  var elements = memoryGraphElements(graph);
  memoryGraphCy = cytoscape({
    container: document.getElementById('memoryGraphCanvas'),
    elements: elements,
    style: [
      { selector: 'node', style: {
        'background-color': 'data(color)',
        'label': function(ele) { var l = ele.data('label'); return l && l.length > 28 ? l.slice(0, 27) + '…' : (l || ''); },
        'color': '#e4ecf7',
        'font-size': 9,
        'text-wrap': 'ellipsis',
        'text-max-width': 100,
        'text-valign': 'bottom',
        'text-margin-y': 6,
        'width': 'data(size)',
        'height': 'data(size)',
        'border-width': 1,
        'border-color': '#1b2a41',
        'background-opacity': 0.9,
        'transition-property': 'background-color, border-color, width, height',
        'transition-duration': 0.2,
      }},
      { selector: 'node[kind = "knowledge"]', style: { 'shape': 'ellipse' } },
      { selector: 'node[kind = "question"]', style: { 'shape': 'round-rectangle' } },
      { selector: 'node[kind = "answer"]', style: { 'shape': 'round-hexagon' } },
      { selector: 'node[kind = "topic"]', style: { 'shape': 'round-rectangle', 'background-color': '#f59e0b', 'width': 34, 'height': 34, 'font-weight': 800, 'font-size': 10 } },
      { selector: 'node[kind = "trust"]', style: { 'shape': 'diamond', 'width': 28, 'height': 28, 'font-weight': 800 } },
      { selector: 'node[kind = "feedback"]', style: { 'shape': 'triangle', 'width': 22, 'height': 22 } },
      { selector: 'node:selected', style: { 'border-width': 3, 'border-color': '#fff', 'background-opacity': 1 } },
      { selector: 'node.highlighted', style: { 'border-width': 3, 'border-color': '#38bdf8', 'background-opacity': 1 } },
      { selector: 'node.faded', style: { 'opacity': 0.15 } },
      { selector: 'edge', style: {
        'width': 1.2,
        'line-color': 'data(color)',
        'target-arrow-color': 'data(color)',
        'target-arrow-shape': 'triangle',
        'curve-style': 'bezier',
        'label': 'data(label)',
        'color': '#475569',
        'font-size': 7,
        'text-rotation': 'autorotate',
        'text-margin-y': -6,
        'opacity': 0.6,
        'transition-property': 'opacity',
        'transition-duration': 0.2,
      }},
      { selector: 'edge.highlighted', style: { 'width': 2.5, 'opacity': 1 } },
      { selector: 'edge.faded', style: { 'opacity': 0.08 } },
    ],
    layout: getMemoryGraphLayout(),
    minZoom: 0.2,
    maxZoom: 3,
    wheelSensitivity: 0.3,
    autoungrabify: false,
  });

  var tooltip = document.getElementById('memGraphTooltip');

  memoryGraphCy.on('mouseover', 'node', function(evt) {
    var d = evt.target.data();
    var lines = '<strong>' + escapeHtml(d.kind.toUpperCase()) + '</strong>';
    lines += escapeHtml(d.title || d.label || '');
    if (d.confidence != null) lines += '<div class="meta-row">Confidence: ' + d.confidence + '% | Reuse: ' + (d.reusedCount || 0) + '</div>';
    if (d.llmModel) lines += '<div class="meta-row">Model: ' + escapeHtml(d.llmModel) + '</div>';
    if (d.createdAt) lines += '<div class="meta-row">' + escapeHtml(String(d.createdAt).slice(0, 19).replace('T', ' ')) + '</div>';
    tooltip.innerHTML = lines;
    tooltip.classList.add('visible');
    var pos = evt.renderedPosition;
    var canvas = document.getElementById('memoryGraphCanvas');
    var rect = canvas.getBoundingClientRect();
    tooltip.style.left = Math.min(pos.x + 16, rect.width - 300) + 'px';
    tooltip.style.top = Math.min(pos.y + 16, rect.height - 100) + 'px';
  });

  memoryGraphCy.on('mouseout', 'node', function() {
    tooltip.classList.remove('visible');
  });

  memoryGraphCy.on('tap', 'node', function(evt) {
    memoryGraphCy.elements().removeClass('highlighted faded');
    var node = evt.target;
    var neighborhood = node.neighborhood().add(node);
    memoryGraphCy.elements().addClass('faded');
    neighborhood.removeClass('faded').addClass('highlighted');
    neighborhood.edges().addClass('highlighted');
  });

  memoryGraphCy.on('tap', function(evt) {
    if (evt.target === memoryGraphCy) {
      memoryGraphCy.elements().removeClass('highlighted faded');
    }
  });

  window._memGraphData = graph;
}

async function loadMemoryGraph() {
  var token = tok();
  if (!token) return;
  try {
    var slug = currentControlSlug ? currentControlSlug() : 'my-monorepo';
    var data = await fetchJson('/api/memory/graph?projectSlug=' + encodeURIComponent(slug) + '&limit=80');
    lastMemoryGraph = data;
    renderMemoryGraph(data);
  } catch (err) {
    var grid = document.getElementById('memoryGraphGrid');
    if (grid) grid.innerHTML = card('Memory Graph Error', '<p class="empty" style="color:var(--red)">' + escapeHtml(err.message || String(err)) + '</p>');
  }
}

function applyMemoryGraphFilter() {
  if (!memoryGraphCy || !window._memGraphData) return;
  var topic = (document.getElementById('memFilterTopic') || {}).value || '';
  var trust = (document.getElementById('memFilterTrust') || {}).value || '';
  var status = (document.getElementById('memFilterStatus') || {}).value || '';
  var nodes = window._memGraphData.nodes || [];
  var visibleIds = new Set();
  nodes.forEach(function(n) {
    var match = true;
    if (topic && n.kind === 'knowledge' && n.meta && n.meta.topic !== topic) match = false;
    if (trust && n.kind === 'knowledge' && n.meta && n.meta.trustLabel !== trust) match = false;
    if (status && n.kind === 'knowledge' && n.meta && n.meta.status !== status) match = false;
    if (match) {
      visibleIds.add(n.id);
      if (n.kind === 'knowledge') {
        visibleIds.add('q:' + n.id.replace('k:', ''));
        visibleIds.add('a:' + n.id.replace('k:', ''));
      }
    }
  });
  memoryGraphCy.nodes().forEach(function(ele) {
    ele.style('opacity', visibleIds.has(ele.data('id')) ? 1 : 0.08);
  });
  memoryGraphCy.edges().forEach(function(ele) {
    var s = ele.data('source');
    var t = ele.data('target');
    ele.style('opacity', visibleIds.has(s) && visibleIds.has(t) ? 0.6 : 0.03);
  });
}

function resetMemoryGraphFilter() {
  if (!memoryGraphCy) return;
  var t = document.getElementById('memFilterTopic'); if (t) t.value = '';
  var u = document.getElementById('memFilterTrust'); if (u) u.value = '';
  var s = document.getElementById('memFilterStatus'); if (s) s.value = '';
  memoryGraphCy.elements().removeClass('highlighted faded');
  memoryGraphCy.nodes().forEach(function(ele) { ele.removeStyle('opacity'); });
  memoryGraphCy.edges().forEach(function(ele) { ele.removeStyle('opacity'); });
  memoryGraphCy.fit(undefined, 32);
}

function fitMemoryGraph() {
  if (memoryGraphCy) memoryGraphCy.fit(undefined, 32);
}

function toggleMemoryGraphLayout() {
  var order = ['cose-bilkent', 'cose', 'dagre'];
  var idx = order.indexOf(memoryGraphLayout);
  memoryGraphLayout = order[(idx + 1) % order.length];
  if (lastMemoryGraph) renderMemoryGraph(lastMemoryGraph);
}
