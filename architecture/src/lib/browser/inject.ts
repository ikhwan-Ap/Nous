import { randomBytes } from 'node:crypto';

export const INJECTED_SELECT_UI_SCRIPT = `
(function() {
  if (window.__nousSelectUI) return;
  window.__nousSelectUI = true;

  var nonce = null;
  var callbackName = '__nousSelectCallback';
  var selectMode = false;
  var highlight, tooltip;

  function createUI() {
    var btn = document.createElement('button');
    btn.textContent = 'Select Element';
    btn.setAttribute('data-nous-select', 'true');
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
      if (!selectMode) {
        highlight.style.display = 'none';
        tooltip.style.display = 'none';
      }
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

  function emitSelection(el) {
    var rect = getRect(el);
    highlight.style.display = 'none';
    tooltip.style.display = 'none';
    selectMode = false;
    var btn = document.querySelector('[data-nous-select]');
    if (btn) { btn.style.borderColor = '#4A90D9'; btn.style.color = '#4A90D9'; btn.textContent = 'Select Element'; }

    if (window[callbackName] && nonce) {
      window[callbackName]({
        token: nonce,
        selector: buildSelector(el),
        boundingRect: rect,
        pageUrl: location.href,
        pageTitle: document.title,
        viewport: { width: window.innerWidth, height: window.innerHeight, deviceScaleFactor: window.devicePixelRatio }
      });
    }
  }

  document.addEventListener('mouseover', function(e) {
    if (!selectMode) return;
    if (e.target.hasAttribute && e.target.hasAttribute('data-nous-select')) return;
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
    if (e.target.hasAttribute && e.target.hasAttribute('data-nous-select')) return;
    e.preventDefault();
    e.stopPropagation();
    emitSelection(e.target);
  }, true);

  window.__nousSetNonce = function(n) { nonce = n; };

  if (document.body) createUI();
  else document.addEventListener('DOMContentLoaded', createUI);
})();
`;

export function generateNonce(): string {
  return randomBytes(16).toString('hex');
}
