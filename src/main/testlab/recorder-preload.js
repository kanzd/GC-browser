// Test Lab recorder. Runs in every top-level http(s) page of the normal session,
// but stays completely idle unless the site is in Dev mode. When recording, it
// reports real (trusted) user actions with robust selectors, page snapshots after
// each action, network results (Resource Timing) and the scripts the page loads.
// Sensitive field values (passwords, card numbers, one-time codes) are flagged so
// the main process can keep them out of anything sent to an AI model.
const { ipcRenderer } = require('electron');

const proto = typeof location !== 'undefined' ? location.protocol : '';
if ((proto === 'http:' || proto === 'https:') && window.top === window) {
  let recording = false;
  try { recording = !!ipcRenderer.sendSync('testlab:hello', location.href); } catch { /* not a tab */ }
  const send = (type, data) => { if (recording) ipcRenderer.send('testlab:event', { type, t: Date.now(), url: location.href, ...data }); };

  // ------------------------------------------------------- element info
  const TESTID = ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa'];
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const attr = (el, n) => { const v = el.getAttribute && el.getAttribute(n); return v && v.trim() ? v.trim() : null; };
  const text = (el) => clean(el.innerText || el.textContent);
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0;
  };
  function role(el) {
    const explicit = attr(el, 'role');
    if (explicit) return explicit.split(/\s+/)[0];
    const t = el.tagName.toLowerCase(), type = (attr(el, 'type') || '').toLowerCase();
    if (t === 'button' || t === 'summary' || (t === 'input' && ['button', 'submit', 'reset', 'image'].includes(type))) return 'button';
    if (t === 'a' && el.hasAttribute('href')) return 'link';
    if (t === 'input' && type === 'checkbox') return 'checkbox';
    if (t === 'input' && type === 'radio') return 'radio';
    if (t === 'input' && type === 'search') return 'searchbox';
    if (t === 'select') return 'combobox';
    if (t === 'textarea' || (t === 'input' && ['', 'text', 'email', 'tel', 'url', 'password', 'number'].includes(type))) return 'textbox';
    if (/^h[1-6]$/.test(t)) return 'heading';
    return null;
  }
  function labelOf(el) {
    if (attr(el, 'aria-label')) return attr(el, 'aria-label');
    const by = attr(el, 'aria-labelledby');
    if (by) { const t = by.split(/\s+/).map((id) => document.getElementById(id)).filter(Boolean).map(text).join(' '); if (t) return t; }
    if (el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l && text(l)) return text(l); }
    const wrap = el.closest && el.closest('label');
    if (wrap) { const c = wrap.cloneNode(true); c.querySelectorAll('input,select,textarea').forEach((n) => n.remove()); if (text(c)) return text(c); }
    return null;
  }
  function accName(el) {
    const r = role(el);
    const l = labelOf(el);
    if (l) return l.slice(0, 80);
    if (['textbox', 'searchbox', 'combobox', 'checkbox', 'radio'].includes(r)) return attr(el, 'placeholder') || attr(el, 'title') || attr(el, 'name');
    const t = text(el);
    if (t) return t.slice(0, 80);
    return attr(el, 'title') || attr(el, 'alt') || (el.querySelector && el.querySelector('img[alt]') && el.querySelector('img[alt]').getAttribute('alt')) || attr(el, 'value');
  }
  const stableId = (id) => id && /^[A-Za-z][\w-]{0,40}$/.test(id) && !/\d{3,}/.test(id) && !/^(radix|headlessui|react|mui|ember|ext-gen)/i.test(id);
  function cssPath(el) {
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && parts.length < 5; n = n.parentElement) {
      if (stableId(n.id)) { parts.unshift(`#${CSS.escape(n.id)}`); break; }
      let p = n.tagName.toLowerCase();
      const cls = [...n.classList].filter((c) => /^[a-zA-Z][\w-]{1,30}$/.test(c) && !/\d{3,}|^(css|sc|jsx|emotion|svelte)-/.test(c)).slice(0, 2);
      if (cls.length) p += `.${cls.map((c) => CSS.escape(c)).join('.')}`;
      const sibs = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n.tagName) : [];
      if (sibs.length > 1) p += `:nth-of-type(${sibs.indexOf(n) + 1})`;
      parts.unshift(p);
      if (n === document.body) break;
    }
    return parts.join(' > ');
  }
  function describe(el) {
    const d = { tag: el.tagName.toLowerCase() };
    const tid = TESTID.map((a) => attr(el, a)).find(Boolean);
    if (tid) d.testId = tid;
    if (stableId(el.id)) d.id = el.id;
    const r = role(el);
    if (r) d.role = r;
    const name = accName(el);
    if (name) d.name = name;
    if (['input', 'select', 'textarea'].includes(d.tag)) {
      const l = labelOf(el); if (l) d.label = l.slice(0, 80);
      const ph = attr(el, 'placeholder'); if (ph) d.placeholder = ph;
      if (attr(el, 'type')) d.type = attr(el, 'type');
    } else {
      const t = text(el); if (t && t.length <= 80) d.text = t;
    }
    d.css = cssPath(el);
    // Disambiguate repeated controls ("Edit" on every row): index among same tag + name.
    if (name) {
      const same = [...document.getElementsByTagName(el.tagName)].filter((n) => visible(n) && accName(n) === name);
      if (same.length > 1) d.nth = same.indexOf(el);
    }
    return d;
  }
  const SECRET = /pass(word)?|secret|token|otp|one-?time|cvv|cvc|card.?num|ssn|pin\b/i;
  const isSecret = (el) => (attr(el, 'type') || '').toLowerCase() === 'password'
    || /^(current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp)/.test(attr(el, 'autocomplete') || '')
    || SECRET.test(`${attr(el, 'name') || ''} ${el.id || ''} ${labelOf(el) || ''}`);

  // ---------------------------------------------------------- snapshots
  function snapshot() {
    const pick = (sel, n, len = 80) => [...document.querySelectorAll(sel)].filter(visible).map(text).filter(Boolean)
      .map((s) => s.slice(0, len)).filter((v, i, a) => a.indexOf(v) === i).slice(0, n);
    return {
      url: location.href,
      title: document.title,
      headings: pick('h1,h2,h3', 8),
      messages: pick('[role=alert],[role=status],[aria-live],.toast,.alert,.error,.notice,.message,.flash,.snackbar', 6, 140),
      actions: pick('button,[role=button],a[href]', 24, 40),
      fields: [...document.querySelectorAll('input,select,textarea')].filter(visible).slice(0, 12).map((el) => ({ name: accName(el), type: el.type || el.tagName.toLowerCase() })),
      text: text(document.querySelector('main') || document.body).slice(0, 700),
    };
  }
  let snapTimer = null;
  const snapSoon = () => { clearTimeout(snapTimer); snapTimer = setTimeout(() => send('snapshot', { snapshot: snapshot() }), 800); };

  // ------------------------------------------------------------ actions
  const CLICKABLE = 'a,button,input,select,textarea,label,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=switch],[role=option],[onclick],[data-testid],[data-test],[data-cy]';
  const TEXTUAL = /^(|text|email|search|tel|url|password|number|date|time|datetime-local|month|week)$/i;
  const lastFill = new WeakMap();

  function onClick(e) {
    if (!e.isTrusted || e.button !== 0) return;
    const el = (e.target.closest && e.target.closest(CLICKABLE)) || e.target;
    if (!(el instanceof Element)) return;
    const tag = el.tagName.toLowerCase(), type = (attr(el, 'type') || '').toLowerCase();
    // Focus clicks on text fields and selects are captured by fill/select instead.
    if (tag === 'select' || tag === 'textarea' || (tag === 'input' && TEXTUAL.test(type))) return;
    if (tag === 'input' && (type === 'checkbox' || type === 'radio')) return; // handled on change
    if (tag === 'label' && el.control && (el.control.type === 'checkbox' || el.control.type === 'radio')) return;
    send('action', { action: 'click', target: describe(el) });
    snapSoon();
  }
  function recordFill(el) {
    const v = el.value;
    if (lastFill.get(el) === v) return;
    lastFill.set(el, v);
    send('action', { action: 'fill', target: describe(el), value: v, secret: isSecret(el) });
  }
  function onChange(e) {
    if (!e.isTrusted) return;
    const el = e.target;
    if (!(el instanceof Element)) return;
    const tag = el.tagName.toLowerCase(), type = (attr(el, 'type') || '').toLowerCase();
    if (tag === 'select') {
      const opt = el.selectedOptions && el.selectedOptions[0];
      send('action', { action: 'select', target: describe(el), value: opt ? clean(opt.textContent) || opt.value : el.value });
    } else if (tag === 'input' && (type === 'checkbox' || type === 'radio')) {
      send('action', { action: el.checked ? 'check' : 'uncheck', target: describe(el) });
    } else if (tag === 'textarea' || (tag === 'input' && TEXTUAL.test(type))) {
      recordFill(el);
    } else return;
    snapSoon();
  }
  function onKey(e) {
    if (!e.isTrusted || e.repeat || !['Enter', 'Escape'].includes(e.key)) return;
    const el = document.activeElement;
    const tag = el && el.tagName.toLowerCase();
    if (e.key === 'Enter' && tag === 'textarea') return; // newline, not a submit
    if (el && (tag === 'input' || tag === 'textarea') && TEXTUAL.test(el.type || '')) recordFill(el);
    send('action', { action: 'press', key: e.key, target: el && el !== document.body ? describe(el) : undefined });
    snapSoon();
  }

  // ----------------------------------------------- network and scripts
  const seenScripts = new Set();
  let po = null;
  function startObserver() {
    if (po) return;
    po = new PerformanceObserver((list) => {
      const net = [];
      const scripts = [];
      for (const en of list.getEntries()) {
        if (['fetch', 'xmlhttprequest', 'beacon'].includes(en.initiatorType)) {
          net.push({ url: en.name, status: en.responseStatus || 0, kind: en.initiatorType, ms: Math.round(en.duration) });
        } else if ((en.initiatorType === 'script' || en.initiatorType === 'other' || en.initiatorType === 'link') && !seenScripts.has(en.name)
          && /\.(m?js|jsx|ts|tsx)(\?|$)/.test(en.name)) {
          seenScripts.add(en.name); scripts.push(en.name);
        }
      }
      if (net.length) send('network', { requests: net });
      if (scripts.length) send('scripts', { scripts });
    });
    try { po.observe({ type: 'resource', buffered: true }); } catch { /* unsupported */ }
  }
  function reportScriptTags() {
    const tags = [...document.scripts].filter((s) => s.src).map((s) => ({ url: s.src, module: s.type === 'module' }));
    if (tags.length) send('scripts', { tags });
  }

  // ------------------------------------------------------ start / stop
  const LISTENERS = [['click', onClick], ['change', onChange], ['keydown', onKey]];
  function start() {
    LISTENERS.forEach(([n, fn]) => document.addEventListener(n, fn, true));
    startObserver();
    const ready = () => { send('pageview', { title: document.title }); reportScriptTags(); snapSoon(); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, { once: true }); else ready();
  }
  function stop() {
    LISTENERS.forEach(([n, fn]) => document.removeEventListener(n, fn, true));
    if (po) { po.disconnect(); po = null; }
  }
  ipcRenderer.on('testlab:record', (_e, on) => {
    const next = !!on;
    if (next === recording) return;
    recording = next;
    if (recording) start(); else stop();
  });
  if (recording) start();
}
