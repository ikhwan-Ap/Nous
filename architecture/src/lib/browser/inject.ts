import { randomBytes } from 'node:crypto';

export const INJECTED_SELECT_UI_SCRIPT = `
(function() {
  if (window.__hermesSelectUI) return;
  window.__hermesSelectUI = true;

  var nonce = null;
  var callbackName = '__hermesSelectCallback';
  var selectMode = false;
  var lastHovered = null;
  var highlight, tooltip, bubble, bubbleTextarea, pendingElement;

  function createUI() {
    var btn = document.createElement('button');
    btn.textContent = 'Select Element';
    btn.setAttribute('data-hermes-select', 'true');
    Object.assign(btn.style, {
      position: 'fixed', bottom: '16px', right: '16px', zIndex: '2147483647',
      padding: '8px 16px', borderRadius: '6px', border: '2px solid #4A90D9',
      background: '#1a1a2e', color: '#4A90D9', fontFamily: 'monospace',
      fontSize: '14px', cursor: 'pointer', boxShadow: '0 4px 12px rgba(0,0,0,0.4)'
    });

    highlight = document.createElement('div');
    Object.assign(highlight.style, {
      position: 'absolute', border: '2px solid #ff4444', background: 'rgba(255,68,68,0.1)',
      zIndex: '2147483646', pointerEvents: 'none', display: 'none'
    });

    tooltip = document.createElement('div');
    Object.assign(tooltip.style, {
      position: 'absolute', background: '#1a1a2e', color: '#e0e0e0',
      padding: '4px 8px', borderRadius: '4px', fontFamily: 'monospace', fontSize: '12px',
      zIndex: '2147483647', pointerEvents: 'none', display: 'none', maxWidth: '400px',
      overflow: 'hidden', textOverflow: 'ellipsis'
    });

    document.body.appendChild(btn);
    document.body.appendChild(highlight);
    document.body.appendChild(tooltip);

    btn.addEventListener('click', function() {
      selectMode = !selectMode;
      btn.style.borderColor = selectMode ? '#ff4444' : '#4A90D9';
      btn.style.color = selectMode ? '#ff4444' : '#4A90D9';
      btn.textContent = selectMode ? 'Cancel Select' : 'Select Element';
    });
  }

  function buildSelector(el) {
    if (el.id) return '#' + CSS.escape(el.id);
    var path = [];
    while (el && el.nodeType === 1 && el !== document.body) {
      var idx = 1, sib = el.previousElementSibling;
      while (sib) { if (sib.tagName === el.tagName) idx++; sib = sib.previousElementSibling; }
      path.unshift(el.tagName.toLowerCase() + ':nth-of-type(' + idx + ')');
      el = el.parentElement;
    }
    return path.length ? path.join(' > ') : 'body';
  }

  function getRect(el) {
    var r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height, top: r.top, right: r.right, bottom: r.bottom, left: r.left };
  }

  function isPasswordInput(el) {
    return el.tagName === 'INPUT' && el.type === 'password';
  }

  function closeBubble() {
    if (bubble) { bubble.remove(); bubble = null; bubbleTextarea = null; pendingElement = null; }
  }

  function sendToAgent() {
    if (!pendingElement || !bubbleTextarea) return;
    var instruction = bubbleTextarea.value.trim();
    if (!instruction) return;

    var el = pendingElement;
    var selector = buildSelector(el);
    var textContent = isPasswordInput(el) ? '[REDACTED]' : (el.innerText || '').slice(0, 2000);
    var outerHtml = el.outerHTML.slice(0, 2000);
    var rect = getRect(el);

    closeBubble();
    highlight.style.display = 'none';
    tooltip.style.display = 'none';

    if (window[callbackName] && nonce) {
      window[callbackName]({
        token: nonce,
        selector: selector,
        textContent: textContent,
        outerHtml: outerHtml,
        boundingRect: rect,
        pageUrl: location.href,
        pageTitle: document.title,
        viewport: { width: window.innerWidth, height: window.innerHeight, deviceScaleFactor: window.devicePixelRatio },
        instruction: instruction
      });
    }
  }

  function showBubble(el, r) {
    closeBubble();
    pendingElement = el;

    bubble = document.createElement('div');
    Object.assign(bubble.style, {
      position: 'absolute',
      left: Math.min(window.scrollX + r.left, window.scrollX + window.innerWidth - 340) + 'px',
      top: Math.max(window.scrollY + r.bottom + 8, window.scrollY + 8) + 'px',
      width: '320px',
      background: '#1a1a2e',
      border: '1px solid #4A90D9',
      borderRadius: '8px',
      padding: '12px',
      zIndex: '2147483647',
      boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
      fontFamily: 'monospace'
    });

    var label = document.createElement('div');
    label.textContent = 'Instruction for agent';
    Object.assign(label.style, { color: '#4A90D9', fontSize: '11px', marginBottom: '6px', fontWeight: 'bold' });

    bubbleTextarea = document.createElement('textarea');
    bubbleTextarea.placeholder = 'What should the agent do with this element?';
    Object.assign(bubbleTextarea.style, {
      width: '100%', minHeight: '60px', background: '#0d0d1a', color: '#e0e0e0',
      border: '1px solid #333', borderRadius: '4px', padding: '6px', fontSize: '13px',
      fontFamily: 'monospace', resize: 'vertical', outline: 'none', boxSizing: 'border-box'
    });
    bubbleTextarea.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendToAgent(); }
    });

    var btnRow = document.createElement('div');
    Object.assign(btnRow.style, { display: 'flex', gap: '6px', marginTop: '8px', justifyContent: 'flex-end' });

    var cancelBtn = document.createElement('button');
    cancelBtn.textContent = 'Cancel';
    Object.assign(cancelBtn.style, {
      padding: '4px 12px', borderRadius: '4px', border: '1px solid #555', background: 'transparent',
      color: '#999', fontSize: '12px', cursor: 'pointer', fontFamily: 'monospace'
    });
    cancelBtn.addEventListener('click', function() {
      closeBubble();
      selectMode = false;
      var btn = document.querySelector('[data-hermes-select]');
      if (btn) { btn.style.borderColor = '#4A90D9'; btn.style.color = '#4A90D9'; btn.textContent = 'Select Element'; }
    });

    var sendBtn = document.createElement('button');
    sendBtn.textContent = 'Send to Agent';
    Object.assign(sendBtn.style, {
      padding: '4px 12px', borderRadius: '4px', border: '1px solid #4A90D9', background: '#4A90D9',
      color: '#fff', fontSize: '12px', cursor: 'pointer', fontFamily: 'monospace', fontWeight: 'bold'
    });
    sendBtn.addEventListener('click', sendToAgent);

    btnRow.appendChild(cancelBtn);
    btnRow.appendChild(sendBtn);
    bubble.appendChild(label);
    bubble.appendChild(bubbleTextarea);
    bubble.appendChild(btnRow);
    document.body.appendChild(bubble);
    bubbleTextarea.focus();
  }

  document.addEventListener('mouseover', function(e) {
    if (!selectMode) return;
    if (e.target.hasAttribute && e.target.hasAttribute('data-hermes-select')) return;
    lastHovered = e.target;
    var r = e.target.getBoundingClientRect();
    Object.assign(highlight.style, {
      left: (window.scrollX + r.left) + 'px', top: (window.scrollY + r.top) + 'px',
      width: r.width + 'px', height: r.height + 'px', display: 'block'
    });
    var tag = e.target.tagName.toLowerCase();
    var text = (e.target.innerText || '').slice(0, 60).trim();
    tooltip.textContent = tag + (text ? ': ' + text : '');
    Object.assign(tooltip.style, {
      left: (window.scrollX + r.left) + 'px', top: (window.scrollY + r.bottom + 4) + 'px', display: 'block'
    });
  });

  document.addEventListener('click', function(e) {
    if (!selectMode) return;
    if (e.target.hasAttribute && e.target.hasAttribute('data-hermes-select')) return;
    if (bubble && bubble.contains(e.target)) return;
    e.preventDefault();
    e.stopPropagation();

    var r = e.target.getBoundingClientRect();
    showBubble(e.target, r);
  }, true);

  window.__hermesSetNonce = function(n) { nonce = n; };

  if (document.body) createUI();
  else document.addEventListener('DOMContentLoaded', createUI);
})();
`;

export function generateNonce(): string {
  return randomBytes(16).toString('hex');
}
