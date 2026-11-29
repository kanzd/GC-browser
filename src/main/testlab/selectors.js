// Element resolution for the regression runner. RESOLVER is injected into the
// page under test (in an isolated world) and finds the element a test step targets
// using the same naming rules as the recorder, most robust locator first.

const RESOLVER = String.raw`
(() => {
  if (window.__cvFind) return;
  const TESTID = ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa'];
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const norm = (s) => clean(s).toLowerCase();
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
    if (el.id) { const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l && text(l)) return text(l); }
    const wrap = el.closest && el.closest('label');
    if (wrap) { const c = wrap.cloneNode(true); c.querySelectorAll('input,select,textarea').forEach((n) => n.remove()); if (text(c)) return text(c); }
    return null;
  }
  function accName(el) {
    const r = role(el);
    const l = labelOf(el);
    if (l) return l;
    if (['textbox', 'searchbox', 'combobox', 'checkbox', 'radio'].includes(r)) return attr(el, 'placeholder') || attr(el, 'title') || attr(el, 'name');
    const t = text(el);
    if (t) return t;
    return attr(el, 'title') || attr(el, 'alt') || (el.querySelector && el.querySelector('img[alt]') && el.querySelector('img[alt]').getAttribute('alt')) || attr(el, 'value');
  }
  const ROLE_SCOPE = 'a,button,input,select,textarea,summary,h1,h2,h3,h4,h5,h6,[role]';
  const byName = (els, want) => {
    const w = norm(want);
    const exact = els.filter((el) => norm(accName(el)) === w);
    return exact.length ? exact : els.filter((el) => norm(accName(el)).includes(w));
  };
  const STRATEGIES = [
    ['testId', (t) => [...document.querySelectorAll(TESTID.map((a) => '[' + a + '="' + CSS.escape(t.testId) + '"]').join(','))]],
    ['id', (t) => { const el = document.getElementById(t.id); return el ? [el] : []; }],
    ['role', (t) => {
      const els = [...document.querySelectorAll(ROLE_SCOPE)].filter((el) => role(el) === t.role);
      return t.name ? byName(els, t.name) : els;
    }],
    ['label', (t) => byName([...document.querySelectorAll('input,select,textarea,[role=textbox],[role=combobox],[role=checkbox]')].filter((el) => labelOf(el)), t.label)
      .filter((el) => norm(labelOf(el)).includes(norm(t.label)))],
    ['placeholder', (t) => [...document.querySelectorAll('input,textarea')].filter((el) => norm(attr(el, 'placeholder')) === norm(t.placeholder))],
    ['text', (t) => {
      const w = norm(t.text);
      const clickable = [...document.querySelectorAll('a,button,[role=button],[role=link],[role=tab],[role=menuitem],summary,label,li,td,span,div,p,h1,h2,h3,h4')];
      const exact = clickable.filter((el) => norm(text(el)) === w);
      if (exact.length) return exact;
      return clickable.filter((el) => norm(text(el)).includes(w) && el.children.length === 0);
    }],
    ['css', (t) => { try { return [...document.querySelectorAll(t.css)]; } catch { return []; } }],
  ];
  // Returns { ok, strategy, count, x, y } and remembers the element as window.__cvEl.
  window.__cvFind = (t) => {
    if (!t || typeof t !== 'object') return { ok: false, error: 'No target' };
    for (const [key, fn] of STRATEGIES) {
      if (!t[key]) continue;
      let els = [];
      try { els = fn(t).filter(visible); } catch { els = []; }
      if (!els.length) continue;
      const el = els[Math.min(Number(t.nth) || 0, els.length - 1)];
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      window.__cvEl = el;
      return { ok: true, strategy: key, count: els.length, x: r.left + r.width / 2, y: r.top + r.height / 2,
        tag: el.tagName.toLowerCase(), type: (el.getAttribute('type') || '').toLowerCase(), checked: !!el.checked,
        disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true' };
    }
    return { ok: false };
  };
  window.__cvCount = (t) => {
    for (const [key, fn] of STRATEGIES) { if (t[key]) { try { return fn(t).filter(visible).length; } catch { return 0; } } }
    return 0;
  };
  window.__cvText = () => text(document.body);
})();
`;

// Human-readable description of a target, for reports and the hub UI.
function describeTarget(t = {}) {
  if (t.testId) return `[data-testid="${t.testId}"]`;
  if (t.role && t.name) return `${t.role} "${t.name}"`;
  if (t.label) return `field "${t.label}"`;
  if (t.placeholder) return `field "${t.placeholder}"`;
  if (t.text) return `"${t.text}"`;
  if (t.name) return `"${t.name}"`;
  if (t.id) return `#${t.id}`;
  return t.css || 'element';
}

module.exports = { RESOLVER, describeTarget };
