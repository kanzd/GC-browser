/* Developer Hub UI. Talks to the main process through window.hub (devhub-preload.js). */
(() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtBytes = (n) => (!n ? '—' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} kB` : `${(n / 1048576).toFixed(1)} MB`);
  const fmtMs = (n) => (n == null ? '…' : n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(2)} s`);
  const copy = (t) => navigator.clipboard.writeText(t);

  let snap = { requests: [], console: [], ai: { configured: false } };
  const requests = new Map();
  let consoleItems = [];

  // ------------------------------------------------------------- tabs
  const panes = document.querySelectorAll('.pane');
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-pane]');
    if (!b) return;
    document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
    panes.forEach((p) => p.classList.toggle('on', p.id === `pane-${b.dataset.pane}`));
    if (b.dataset.pane === 'workspace') wsRefresh();
  });
  $('close').addEventListener('click', () => hub.call('close'));
  const WIDTHS = ['narrow', 'medium', 'wide', 'half'];
  let widthKey = 'medium';
  const showWidth = () => { $('width').title = `Panel width: ${widthKey} (click to change)`; };
  hub.call('getWidth').then((w) => { widthKey = w; showWidth(); });
  $('width').addEventListener('click', async () => {
    widthKey = WIDTHS[(WIDTHS.indexOf(widthKey) + 1) % WIDTHS.length];
    await hub.call('setWidth', widthKey);
    showWidth();
  });
  document.querySelectorAll('.preserve').forEach((c) => c.addEventListener('change', (e) => {
    document.querySelectorAll('.preserve').forEach((x) => { x.checked = e.target.checked; });
    hub.call('setPreserve', e.target.checked);
  }));
  document.querySelectorAll('.subtabs').forEach((nav) => nav.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    nav.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  }));

  // --------------------------------------------------- markdown (safe)
  function md(src) {
    const blocks = [];
    let s = String(src).replace(/```[\w+-]*\n?([\s\S]*?)(```|$)/g, (_, code) => { blocks.push(code.replace(/\n$/, '')); return `\u0000${blocks.length - 1}\u0000`; });
    s = esc(s)
      .replace(/^#{1,6} (.+)$/gm, '<h4>$1</h4>')
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/^(?:[-*] .+\n?)+/gm, (m) => `<ul>${m.trim().split('\n').map((l) => `<li>${l.replace(/^[-*] /, '')}</li>`).join('')}</ul>`)
      .replace(/^(?:\d+\. .+\n?)+/gm, (m) => `<ol>${m.trim().split('\n').map((l) => `<li>${l.replace(/^\d+\. /, '')}</li>`).join('')}</ol>`)
      .split(/\n{2,}/).map((p) => (/^<(h4|ul|ol)|^\u0000/.test(p.trim()) ? p : `<p>${p.replace(/\n/g, '<br>')}</p>`)).join('');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<pre><code>${esc(blocks[Number(i)])}</code></pre>`);
  }

  // JSON viewer
  function jsonTree(v, key, open = true) {
    const label = key != null ? `<span class="k">${esc(key)}</span>: ` : '';
    if (v === null || typeof v !== 'object') {
      const cls = typeof v === 'string' ? 's' : typeof v === 'number' ? 'n' : typeof v === 'boolean' ? 'b' : 'z';
      const txt = typeof v === 'string' ? JSON.stringify(v) : String(v);
      return `<div>${label}<span class="${cls}">${esc(txt.length > 600 ? `${txt.slice(0, 600)}…` : txt)}</span></div>`;
    }
    const entries = Array.isArray(v) ? v.map((x, i) => [i, x]) : Object.entries(v);
    const head = Array.isArray(v) ? `Array(${v.length})` : `{${entries.length}}`;
    return `<details${open ? ' open' : ''}><summary>${label}<span class="z">${head}</span></summary>${entries.map(([k, x]) => jsonTree(x, k, false)).join('')}</details>`;
  }
  const tryJson = (t) => { try { return JSON.parse(t); } catch { return undefined; } };

  // ------------------------------------------------------ AI answer box
  function aiBox(container, { kind, id, title }) {
    const box = el('div', 'ai');
    box.innerHTML = `<div class="ai-h">✨ <b>AI</b><span class="grow"></span></div><div class="md"></div>`;
    container.append(box);
    const head = box.querySelector('.ai-h');
    const body = box.querySelector('.md');
    if (!snap.ai?.configured) {
      body.innerHTML = '<p>Connect an AI model (cloud or local) to get explanations.</p>';
      const b = el('button', 'btn-s', 'Open AI settings');
      b.addEventListener('click', () => hub.call('openSettings', '#ai'));
      body.append(b);
      return;
    }
    const history = [];
    const run = (followUp) => {
      const runId = `${Date.now()}${Math.random()}`;
      let text = '';
      const out = el('div', 'cursor');
      if (followUp) { const q = el('p'); q.innerHTML = `<strong>You:</strong> ${esc(followUp)}`; body.append(q); }
      body.append(out);
      const stop = el('button', 'btn-s', 'Stop');
      stop.addEventListener('click', () => hub.call('ai:cancel', runId));
      head.append(stop);
      const off = (msg) => {
        if (msg.runId !== runId) return;
        if (msg.chunk) { text += msg.chunk; out.innerHTML = md(text); }
        if (msg.done || msg.error) {
          aiListeners.delete(off);
          out.classList.remove('cursor');
          stop.remove();
          if (msg.error) { box.classList.add('err'); out.innerHTML = `<p>${esc(msg.error)}</p>`; return; }
          if (followUp) history.push({ role: 'user', content: followUp });
          history.push({ role: 'assistant', content: text });
          addFollow();
        }
      };
      aiListeners.add(off);
      hub.call('ai:explain', { runId, kind, id, followUp, history: history.slice() }).catch((err) => off({ runId, error: err.message }));
    };
    const addFollow = () => {
      box.querySelector('.follow')?.remove();
      const f = el('form', 'follow');
      const input = el('input', 'field grow');
      input.placeholder = 'Ask a follow-up…';
      f.append(input, el('button', 'btn-s', 'Ask'));
      f.addEventListener('submit', (e) => { e.preventDefault(); if (!input.value.trim()) return; f.remove(); run(input.value.trim()); });
      box.append(f);
    };
    run(null);
    void title;
  }
  const aiListeners = new Set();
  hub.on('hub:ai', (msg) => aiListeners.forEach((fn) => fn(msg)));

  // ------------------------------------------------------------ target
  function setTarget(s) {
    const t = $('target');
    t.classList.toggle('err', !!s.error);
    t.textContent = s.error || (s.url ? `Inspecting: ${s.title || s.url}` : 'No page');
    t.title = s.url || '';
    $('ai-status').textContent = s.ai?.configured ? '' : 'AI not connected';
  }

  function applySnapshot(s) {
    snap = s;
    requests.clear();
    (s.requests || []).forEach((r) => requests.set(r.id, r));
    consoleItems = s.console || [];
    document.querySelectorAll('.preserve').forEach((x) => { x.checked = !!s.preserve; });
    setTarget(s);
    selectedReq = null;
    $('net-detail').hidden = true;
    renderNet();
    renderConsole(true);
  }
  hub.on('hub:tab', applySnapshot);
  hub.on('hub:pane', (name) => { if (document.querySelector(`#tabs button[data-pane="${CSS.escape(String(name))}"]`)) switchPane(name); });
  hub.on('hub:net', (list) => { list.forEach((r) => requests.set(r.id, r)); scheduleNet(); });
  hub.on('hub:console', (list) => { consoleItems.push(...list); if (consoleItems.length > 600) consoleItems = consoleItems.slice(-600); renderConsole(false, list); });

  // ----------------------------------------------------------- network
  let netQueued = false;
  let selectedReq = null;
  const scheduleNet = () => { if (!netQueued) { netQueued = true; requestAnimationFrame(() => { netQueued = false; renderNet(); }); } };
  const isXhr = (t) => t === 'XHR' || t === 'Fetch' || t === 'EventSource';
  const known = new Set(['Document', 'Script', 'Stylesheet', 'Image', 'Media', 'Font', 'WebSocket', 'XHR', 'Fetch', 'EventSource']);
  ['net-filter', 'net-type', 'net-errors'].forEach((id) => $(id).addEventListener('input', renderNet));

  function netVisible(r) {
    const f = $('net-filter').value.trim().toLowerCase();
    const t = $('net-type').value;
    if (f && !r.url.toLowerCase().includes(f)) return false;
    if (t === 'xhr' && !isXhr(r.type)) return false;
    if (t === 'other' && known.has(r.type)) return false;
    if (t && t !== 'xhr' && t !== 'other' && r.type !== t) return false;
    if ($('net-errors').checked && !(r.failed || r.status >= 400)) return false;
    return true;
  }

  function renderNet() {
    const rows = $('net-rows');
    const list = [...requests.values()].filter(netVisible);
    const frag = document.createDocumentFragment();
    let total = 0;
    let bad = 0;
    for (const r of list) {
      total += r.size || 0;
      const isBad = r.failed || r.status >= 400;
      if (isBad) bad++;
      const row = el('div', `row${isBad ? ' bad' : ''}${r.done ? '' : ' pending'}${selectedReq === r.id ? ' sel' : ''}`);
      row.dataset.id = r.id;
      row.title = r.url;
      row.innerHTML = `<span class="c-status">${r.failed ? '✕' : r.status || '…'}</span><span class="c-method">${esc(r.method)}</span>`
        + `<span class="c-name">${esc(r.name)}</span><span class="c-type">${esc(r.type)}</span>`
        + `<span class="c-size">${r.fromCache ? 'cache' : fmtBytes(r.size)}</span><span class="c-time">${r.done ? fmtMs(r.duration) : '…'}</span>`;
      frag.append(row);
    }
    const atBottom = rows.scrollTop + rows.clientHeight >= rows.scrollHeight - 30;
    rows.replaceChildren(frag);
    if (atBottom) rows.scrollTop = rows.scrollHeight;
    $('net-foot').textContent = `${list.length} / ${requests.size} requests · ${fmtBytes(total)} transferred${bad ? ` · ${bad} failed` : ''}`
      + (requests.size ? '' : ' — reload the page to capture requests');
  }

  $('net-rows').addEventListener('click', (e) => {
    const row = e.target.closest('.row');
    if (!row) return;
    selectedReq = row.dataset.id;
    renderNet();
    showReq(selectedReq);
  });
  $('net-clear').addEventListener('click', () => { requests.clear(); hub.call('net:clear'); $('net-detail').hidden = true; renderNet(); });
  $('net-reload').addEventListener('click', () => hub.call('reload'));

  const curlOf = (r) => {
    const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
    const parts = [`curl ${q(r.url)}`];
    if (r.method !== 'GET') parts.push(`-X ${r.method}`);
    for (const [k, v] of Object.entries(r.requestHeaders || {})) if (!/^:/.test(k)) parts.push(`-H ${q(`${k}: ${v}`)}`);
    if (r.postData) parts.push(`--data-raw ${q(r.postData)}`);
    return parts.join(' \\\n  ');
  };
  const fetchOf = (r) => `await fetch(${JSON.stringify(r.url)}, ${JSON.stringify({ method: r.method, headers: Object.fromEntries(Object.entries(r.requestHeaders || {}).filter(([k]) => !/^:/.test(k))), ...(r.postData ? { body: r.postData } : {}) }, null, 2)});`;

  async function showReq(id) {
    const d = $('net-detail');
    d.hidden = false;
    d.innerHTML = '<div class="pad muted">Loading…</div>';
    const r = await hub.call('net:detail', id);
    if (!r) { d.innerHTML = '<div class="pad muted">Request no longer available.</div>'; return; }
    const isBad = r.failed || r.status >= 400;
    d.innerHTML = `<div class="dhead"><div class="durl mono"><span class="pill ${isBad ? 'bad' : 'ok'}">${r.failed ? 'FAILED' : r.status}</span> ${esc(r.method)} ${esc(r.url)}</div>
      <div class="bar"><nav class="subtabs"><button data-t="headers" class="on">Headers</button><button data-t="payload">Payload</button><button data-t="response">Response</button><button data-t="timing">Timing</button></nav>
      <span class="grow"></span><button class="btn-s" data-a="curl">cURL</button><button class="btn-s" data-a="fetch">fetch</button><button class="btn-s" data-a="api">Send to API</button>
      <button class="btn-s" data-a="ai">✨ Ask AI</button><button class="btn-s" data-a="x">✕</button></div></div><div class="dbody"></div>`;
    const body = d.querySelector('.dbody');
    const kv = (h) => `<dl class="kvlist">${Object.entries(h || {}).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('') || '<dt class="muted">none</dt><dd></dd>'}</dl>`;
    const views = {
      headers: () => `<div class="section-h">General</div><dl class="kvlist"><dt>URL</dt><dd>${esc(r.url)}</dd><dt>Method</dt><dd>${esc(r.method)}</dd>`
        + `<dt>Status</dt><dd>${r.failed ? esc(r.errorText) : `${r.status} ${esc(r.statusText || '')}`}</dd>${r.remoteIP ? `<dt>Remote</dt><dd>${esc(r.remoteIP)}</dd>` : ''}`
        + `${r.protocol ? `<dt>Protocol</dt><dd>${esc(r.protocol)}</dd>` : ''}<dt>Initiator</dt><dd>${esc(r.initiator || '')}</dd></dl>`
        + `<div class="section-h">Response headers</div>${kv(r.responseHeaders)}<div class="section-h">Request headers</div>${kv(r.requestHeaders)}`,
      payload: () => {
        let qs = '';
        try { const u = new URL(r.url); if ([...u.searchParams].length) qs = `<div class="section-h">Query</div>${kv(Object.fromEntries(u.searchParams))}`; } catch { /* ignore */ }
        if (!r.postData) return qs || '<div class="pad muted">No payload.</div>';
        const j = tryJson(r.postData);
        return `${qs}<div class="section-h">Body</div>${j !== undefined ? `<div class="json">${jsonTree(j)}</div>` : `<pre class="body">${esc(r.postData)}</pre>`}`;
      },
      response: () => {
        if (r.bodyBase64) return `<img class="preview-img" src="data:${esc(r.mimeType)};base64,${r.bodyBase64}" alt="" />`;
        if (r.body == null) return `<div class="pad muted">${esc(r.bodyNote || (r.failed ? r.errorText : 'No response body.'))}</div>`;
        const j = tryJson(r.body);
        return j !== undefined ? `<div class="json">${jsonTree(j)}</div>` : `<pre class="body">${esc(r.body)}</pre>`;
      },
      timing: () => {
        const t = r.timing;
        if (!t) return `<dl class="kvlist"><dt>Total</dt><dd>${fmtMs(r.duration)}</dd></dl>`;
        const seg = (a, b) => (a >= 0 && b >= 0 ? `${(b - a).toFixed(1)} ms` : '—');
        return `<dl class="kvlist"><dt>DNS</dt><dd>${seg(t.dnsStart, t.dnsEnd)}</dd><dt>Connect</dt><dd>${seg(t.connectStart, t.connectEnd)}</dd>`
          + `<dt>TLS</dt><dd>${seg(t.sslStart, t.sslEnd)}</dd><dt>Waiting (TTFB)</dt><dd>${seg(t.sendEnd, t.receiveHeadersEnd)}</dd>`
          + `<dt>Total</dt><dd>${fmtMs(r.duration)}</dd><dt>Size</dt><dd>${fmtBytes(r.size)}</dd></dl>`;
      },
    };
    const show = (t) => { body.innerHTML = views[t](); };
    show('headers');
    d.querySelector('.subtabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { d.querySelectorAll('.subtabs button').forEach((x) => x.classList.toggle('on', x === b)); show(b.dataset.t); } });
    d.querySelector('[data-a=curl]').addEventListener('click', (e) => { copy(curlOf(r)); e.target.textContent = 'Copied'; });
    d.querySelector('[data-a=fetch]').addEventListener('click', (e) => { copy(fetchOf(r)); e.target.textContent = 'Copied'; });
    d.querySelector('[data-a=api]').addEventListener('click', () => { loadApi({ method: r.method, url: r.url, headers: Object.entries(r.requestHeaders || {}).filter(([k]) => !/^:/.test(k)), body: r.postData || '' }); switchPane('api'); });
    d.querySelector('[data-a=ai]').addEventListener('click', () => { body.innerHTML = ''; aiBox(body, { kind: 'network', id }); });
    d.querySelector('[data-a=x]').addEventListener('click', () => { d.hidden = true; selectedReq = null; renderNet(); });
  }

  function switchPane(name) { document.querySelector(`#tabs button[data-pane="${name}"]`).click(); }

  // ----------------------------------------------------------- console
  ['con-filter', 'con-level'].forEach((id) => $(id).addEventListener('input', () => renderConsole(true)));
  $('con-clear').addEventListener('click', () => { consoleItems = []; hub.call('console:clear'); renderConsole(true); });

  function consoleVisible(m) {
    const f = $('con-filter').value.trim().toLowerCase();
    const lv = $('con-level').value;
    if (f && !`${m.text} ${m.url || ''}`.toLowerCase().includes(f)) return false;
    if (lv === 'error' && m.level !== 'error') return false;
    if (lv === 'warning' && m.level !== 'warning') return false;
    if (lv === 'info' && (m.level === 'error' || m.level === 'warning')) return false;
    return true;
  }

  function msgEl(m) {
    const d = el('div', `msg ${m.level}`);
    const text = el('div', 'text', m.text.length > 3000 ? `${m.text.slice(0, 3000)}…` : m.text);
    d.append(text);
    const src = el('div', 'src');
    if (m.url) {
      const a = el('a', null, `${m.url.split('/').pop() || m.url}${m.line != null ? `:${m.line + 1}` : ''}`);
      a.href = '#';
      a.title = m.url;
      a.addEventListener('click', (e) => { e.preventDefault(); hub.call('openUrl', m.url); });
      src.append(a);
    }
    if (m.source && m.source !== 'console') src.append(el('span', null, m.source));
    if (m.level === 'error' || m.level === 'warning') {
      const b = el('button', 'explain', '✨ Explain');
      b.addEventListener('click', () => { b.remove(); aiBox(d, { kind: 'console', id: m.id }); });
      src.append(b);
    }
    d.append(src);
    if (m.stack?.length > 1) {
      const det = el('details');
      det.append(el('summary', null, 'Stack trace'));
      det.append(el('pre', 'body', m.stack.map((f) => `at ${f.fn || '(anonymous)'} (${f.url}:${f.line + 1}:${f.col + 1})`).join('\n')));
      d.append(det);
    }
    return d;
  }

  function renderConsole(full, added) {
    const list = $('con-list');
    const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 30;
    if (full) list.replaceChildren(...consoleItems.filter(consoleVisible).map(msgEl));
    else {
      list.querySelector(':scope > .pad')?.remove();
      for (const m of added || []) if (consoleVisible(m)) list.append(msgEl(m));
    }
    if (!list.children.length) list.replaceChildren(el('div', 'pad muted', 'No messages. Errors from the page appear here; use ✨ Explain to get an AI diagnosis.'));
    if (atBottom) list.scrollTop = list.scrollHeight;
    const errs = consoleItems.filter((m) => m.level === 'error').length;
    $('err-badge').hidden = !errs;
    $('err-badge').textContent = errs > 99 ? '99+' : errs;
  }

  // --------------------------------------------------------- API tester
  function kvEditor(root, rows, onChange) {
    const render = () => {
      root.replaceChildren();
      [...rows, ['', '', true]].forEach((r, i) => {
        const row = el('div', 'kvrow');
        const on = el('input');
        on.type = 'checkbox';
        on.checked = r[2] !== false;
        const k = el('input', 'field');
        k.placeholder = 'key';
        k.value = r[0];
        const v = el('input', 'field');
        v.placeholder = 'value';
        v.value = r[1];
        const rm = el('button', 'rm', '✕');
        const update = () => {
          if (i === rows.length) { if (!k.value && !v.value) return; rows.push([k.value, v.value, on.checked]); render(); root.querySelectorAll('.kvrow')[i].children[k.value ? 2 : 1].focus(); }
          else rows[i] = [k.value, v.value, on.checked];
          onChange?.();
        };
        k.addEventListener('input', update);
        v.addEventListener('input', update);
        on.addEventListener('change', update);
        rm.addEventListener('click', () => { if (i < rows.length) { rows.splice(i, 1); render(); onChange?.(); } });
        row.append(on, k, v, rm);
        root.append(row);
      });
    };
    render();
    return { render, rows };
  }

  const api = { params: [], headers: [] };
  const paramsEd = kvEditor($('api-params'), api.params, () => syncUrlFromParams());
  const headersEd = kvEditor($('api-headers'), api.headers);
  document.querySelectorAll('#api-subtabs button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('#pane-api .sub').forEach((s) => s.classList.toggle('on', s.dataset.sub === b.dataset.sub));
  }));

  function syncParamsFromUrl() {
    try {
      const u = new URL($('api-url').value);
      api.params.splice(0, api.params.length, ...[...u.searchParams].map(([k, v]) => [k, v, true]));
      paramsEd.render();
    } catch { /* partial URL */ }
  }
  function syncUrlFromParams() {
    try {
      const u = new URL($('api-url').value);
      u.search = '';
      api.params.filter((p) => p[2] !== false && p[0]).forEach(([k, v]) => u.searchParams.append(k, v));
      $('api-url').value = u.toString();
    } catch { /* ignore */ }
  }
  $('api-url').addEventListener('change', syncParamsFromUrl);
  $('api-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendApi(); });
  $('api-body-format').addEventListener('click', () => {
    const j = tryJson($('api-body').value);
    if (j !== undefined) $('api-body').value = JSON.stringify(j, null, 2);
  });

  function loadApi({ method = 'GET', url = '', headers = [], body = '' }) {
    $('api-method').value = method;
    $('api-url').value = url;
    api.headers.splice(0, api.headers.length, ...headers.map(([k, v]) => [k, v, true]));
    headersEd.render();
    syncParamsFromUrl();
    $('api-body').value = body || '';
    $('api-body-type').value = !body ? 'none' : tryJson(body) !== undefined ? 'json' : /^[\w%.+-]+=/.test(body) ? 'form' : 'text';
  }

  async function sendApi() {
    const method = $('api-method').value;
    const url = $('api-url').value.trim();
    const type = $('api-body-type').value;
    const headers = api.headers.filter((h) => h[2] !== false && h[0]).map(([k, v]) => [k, v]);
    const has = (n) => headers.some(([k]) => k.toLowerCase() === n);
    let body = type === 'none' ? undefined : $('api-body').value;
    if (type === 'json' && !has('content-type')) headers.push(['Content-Type', 'application/json']);
    if (type === 'form' && !has('content-type')) headers.push(['Content-Type', 'application/x-www-form-urlencoded']);
    const out = $('api-response');
    out.hidden = false;
    out.innerHTML = '<div class="pad muted">Sending…</div>';
    $('api-send').disabled = true;
    try {
      const r = await hub.call('api:send', { method, url, headers, body, useCookies: $('api-cookies').checked });
      renderApiResponse(r, { method, url, headers, body });
      loadHistory();
    } catch (err) {
      out.innerHTML = `<div class="pad"><span class="pill bad">Error</span> ${esc(err.message)}</div>`;
    } finally { $('api-send').disabled = false; }
  }
  $('api-send').addEventListener('click', sendApi);

  function renderApiResponse(r, req) {
    const out = $('api-response');
    if (r.error) { out.innerHTML = `<div class="pad"><span class="pill bad">Network error</span> ${esc(r.error)} <span class="muted">(${fmtMs(r.time)})</span></div>`; return; }
    const cls = r.status >= 400 ? 'bad' : r.status >= 300 ? 'warn' : 'ok';
    out.innerHTML = `<div class="bar"><span class="pill ${cls}">${r.status} ${esc(r.statusText)}</span><span class="muted small">${fmtMs(r.time)} · ${fmtBytes(r.size)}</span><span class="grow"></span>
      <nav class="subtabs"><button data-t="body" class="on">Body</button><button data-t="headers">Headers</button></nav><button class="btn-s" data-a="copy">Copy</button><button class="btn-s" data-a="ai">✨ Ask AI</button></div><div class="rbody"></div>`;
    const body = out.querySelector('.rbody');
    const views = {
      body: () => {
        if (r.bodyBase64) return `<img class="preview-img" src="data:${esc(r.contentType)};base64,${r.bodyBase64}" alt="" />`;
        if (r.body == null) return '<div class="pad muted">Binary response.</div>';
        const j = tryJson(r.body);
        return j !== undefined ? `<div class="json">${jsonTree(j)}</div>` : `<pre class="body">${esc(r.body)}</pre>`;
      },
      headers: () => `<dl class="kvlist">${r.headers.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`,
    };
    body.innerHTML = views.body();
    out.querySelector('.subtabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { out.querySelectorAll('.subtabs button').forEach((x) => x.classList.toggle('on', x === b)); body.innerHTML = views[b.dataset.t](); } });
    out.querySelector('[data-a=copy]').addEventListener('click', (e) => { copy(r.body || ''); e.target.textContent = 'Copied'; });
    out.querySelector('[data-a=ai]').addEventListener('click', () => {
      const ctx = `API request made with a REST client:\n${req.method} ${req.url}\nRequest headers:\n${req.headers.map(([k, v]) => `${k}: ${v}`).join('\n')}\n${req.body ? `Request body:\n${String(req.body).slice(0, 4000)}\n` : ''}`
        + `\nResponse: ${r.status} ${r.statusText} (${r.time} ms)\nResponse headers:\n${r.headers.map(([k, v]) => `${k}: ${v}`).join('\n')}\nResponse body (first 6000 chars):\n${(r.body || '[binary]').slice(0, 6000)}\n\nExplain this response and any problems with the request.`;
      body.innerHTML = '';
      aiBox(body, { kind: 'api', id: ctx });
    });
  }

  async function loadHistory() {
    const list = await hub.call('api:history');
    const sel = $('api-history');
    sel.replaceChildren(new Option('History…', ''), ...list.map((h, i) => new Option(`${h.method} ${h.url.replace(/^https?:\/\//, '')}`.slice(0, 80), String(i))));
    sel.onchange = () => { const h = list[Number(sel.value)]; if (h) { loadApi(h); $('api-cookies').checked = !!h.useCookies; } sel.value = ''; };
  }
  loadHistory();

  // cURL import
  function parseCurl(cmd) {
    const tokens = [];
    const re = /'((?:[^'\\]|\\.|'\\'')*)'|"((?:[^"\\]|\\.)*)"|(\S+)/g;
    const src = cmd.replace(/\\\r?\n/g, ' ');
    let m;
    while ((m = re.exec(src))) tokens.push(m[1] !== undefined ? m[1].replace(/'\\''/g, "'") : m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : m[3]);
    const out = { method: '', url: '', headers: [], body: '' };
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t === 'curl') continue;
      if (t === '-X' || t === '--request') out.method = tokens[++i];
      else if (t === '-H' || t === '--header') { const h = tokens[++i]; const c = h.indexOf(':'); if (c > 0) out.headers.push([h.slice(0, c).trim(), h.slice(c + 1).trim()]); }
      else if (/^(-d|--data|--data-raw|--data-binary|--data-urlencode)$/.test(t)) out.body = tokens[++i];
      else if (t === '-u' || t === '--user') out.headers.push(['Authorization', `Basic ${btoa(tokens[++i])}`]);
      else if (/^https?:\/\//.test(t) || (t === '--url' && (i += 1))) out.url = t === '--url' ? tokens[i] : t;
    }
    out.method = out.method || (out.body ? 'POST' : 'GET');
    return out;
  }
  function ask(title, value = '') {
    return new Promise((resolve) => {
      $('dlg-title').textContent = title;
      $('dlg-text').value = value;
      $('dlg').returnValue = '';
      $('dlg').showModal();
      $('dlg').onclose = () => resolve($('dlg').returnValue === 'ok' ? $('dlg-text').value : null);
    });
  }
  $('api-curl').addEventListener('click', async () => {
    const cmd = await ask('Paste a cURL command');
    if (cmd) loadApi(parseCurl(cmd));
  });

  // ------------------------------------------------------------- React
  let reactNodes = [];
  let reactSel = null;
  $('react-scan').addEventListener('click', async () => {
    $('react-info').textContent = 'Scanning…';
    const r = await hub.call('react:tree');
    if (r?.error) { $('react-info').textContent = r.error; return; }
    if (!r?.found) { reactNodes = []; renderReact(); $('react-info').textContent = 'No React app found on this page (or it has not rendered yet).'; return; }
    reactNodes = r.nodes;
    $('react-info').textContent = `${r.nodes.length} components${r.truncated ? ' (truncated)' : ''}${r.version ? ` · React ${r.version}` : ''} · hover to highlight, click to inspect`;
    renderReact();
  });
  $('react-filter').addEventListener('input', renderReact);
  function renderReact() {
    const f = $('react-filter').value.trim().toLowerCase();
    const frag = document.createDocumentFragment();
    for (const n of reactNodes) {
      if (f && !n.name.toLowerCase().includes(f)) continue;
      const d = el('div', `rnode${reactSel === n.id ? ' sel' : ''}`);
      d.style.paddingLeft = `${10 + (f ? 0 : Math.min(n.depth, 40) * 12)}px`;
      d.innerHTML = `&lt;${esc(n.name)}${n.key != null ? ` <span class="key">key=${esc(n.key)}</span>` : ''}&gt;`;
      d.dataset.id = n.id;
      frag.append(d);
    }
    $('react-tree').replaceChildren(frag);
  }
  $('react-tree').addEventListener('mouseover', (e) => { const n = e.target.closest('.rnode'); if (n) hub.call('react:highlight', Number(n.dataset.id)); });
  $('react-tree').addEventListener('mouseleave', () => hub.call('react:highlight', null));
  $('react-tree').addEventListener('click', async (e) => {
    const n = e.target.closest('.rnode');
    if (!n) return;
    reactSel = Number(n.dataset.id);
    renderReact();
    const r = await hub.call('react:inspect', reactSel);
    const d = $('react-detail');
    d.hidden = false;
    if (r?.error) { d.innerHTML = `<div class="pad">${esc(r.error)}</div>`; return; }
    const node = reactNodes.find((x) => x.id === reactSel);
    d.innerHTML = `<div class="dhead"><div class="bar"><strong>&lt;${esc(node?.name)}&gt;</strong>${r.source ? `<span class="muted small mono">${esc(r.source)}</span>` : ''}<span class="grow"></span><button class="btn-s" data-a="x">✕</button></div></div>`
      + `<div class="section-h">Props</div><div class="json">${jsonTree(r.props)}</div>`
      + (r.state != null ? `<div class="section-h">State</div><div class="json">${jsonTree(r.state)}</div>` : '')
      + (r.hooks?.length ? `<div class="section-h">Hooks</div><div class="json">${r.hooks.map((h) => jsonTree(h.value, `${h.index} · ${h.kind}`, false)).join('')}</div>` : '');
    d.querySelector('[data-a=x]').addEventListener('click', () => { d.hidden = true; });
  });

  // --------------------------------------------------- screenshot diff
  let cmp = null;
  $('cmp-current').addEventListener('click', async () => { $('cmp-a').value = await hub.call('activeUrl'); });
  $('cmp-swap').addEventListener('click', async () => {
    let a;
    try { a = new URL($('cmp-a').value); } catch { $('cmp-status').textContent = 'Enter URL A first.'; return; }
    const origin = await ask(`Origin for environment B (path ${a.pathname}${a.search} is kept)`, 'http://localhost:3000');
    if (!origin) return;
    try { $('cmp-b').value = new URL(a.pathname + a.search + a.hash, origin.trim()).toString(); } catch { $('cmp-status').textContent = 'That origin is not a valid URL.'; }
  });
  $('cmp-run').addEventListener('click', async () => {
    const [w, h] = $('cmp-viewport').value.split('x').map(Number);
    const opts = { width: w, height: h, fullPage: $('cmp-full').checked, delay: Number($('cmp-delay').value) };
    const a = $('cmp-a').value.trim();
    const b = $('cmp-b').value.trim();
    if (!a || !b) { $('cmp-status').textContent = 'Enter both URLs.'; return; }
    $('cmp-run').disabled = true;
    $('cmp-result').hidden = true;
    try {
      $('cmp-status').textContent = 'Capturing A…';
      const A = await hub.call('shot:capture', { ...opts, url: a });
      $('cmp-status').textContent = 'Capturing B…';
      const B = await hub.call('shot:capture', { ...opts, url: b });
      $('cmp-status').textContent = 'Comparing…';
      cmp = await diffImages(A, B);
      $('cmp-status').textContent = `${w}×${h}${opts.fullPage ? ', full page' : ''} · A ${A.width}×${A.height} · B ${B.width}×${B.height}`;
      const pct = cmp.pct;
      $('cmp-score').className = `pill ${pct < 0.1 ? 'ok' : pct < 2 ? 'warn' : 'bad'}`;
      $('cmp-score').textContent = pct === 0 ? 'Identical' : `${pct.toFixed(2)}% different`;
      $('cmp-result').hidden = false;
      showCmp(document.querySelector('#cmp-modes .on').dataset.mode);
    } catch (err) {
      $('cmp-status').textContent = `Failed: ${err.message}`;
    } finally { $('cmp-run').disabled = false; }
  });
  $('cmp-modes').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && cmp) showCmp(b.dataset.mode); });

  const loadImg = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
  async function diffImages(A, B) {
    const [ia, ib] = await Promise.all([loadImg(A.dataUrl), loadImg(B.dataUrl)]);
    let W = Math.max(ia.width, ib.width);
    let H = Math.max(ia.height, ib.height);
    const scale = Math.min(1, Math.sqrt(12e6 / (W * H)));
    W = Math.round(W * scale); H = Math.round(H * scale);
    const draw = (img) => { const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d', { willReadFrequently: true }); x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); x.drawImage(img, 0, 0, img.width * scale, img.height * scale); return x.getImageData(0, 0, W, H); };
    const da = draw(ia);
    const db = draw(ib);
    const out = new ImageData(W, H);
    let diff = 0;
    for (let i = 0; i < da.data.length; i += 4) {
      const d = Math.abs(da.data[i] - db.data[i]) + Math.abs(da.data[i + 1] - db.data[i + 1]) + Math.abs(da.data[i + 2] - db.data[i + 2]);
      if (d > 36) { diff++; out.data[i] = 255; out.data[i + 1] = 0; out.data[i + 2] = 80; out.data[i + 3] = 255; }
      else { const g = 255 - (255 - (da.data[i] * 0.3 + da.data[i + 1] * 0.59 + da.data[i + 2] * 0.11)) * 0.25; out.data[i] = out.data[i + 1] = out.data[i + 2] = g; out.data[i + 3] = 255; }
    }
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    c.getContext('2d').putImageData(out, 0, 0);
    return { A, B, diffUrl: c.toDataURL('image/png'), pct: (diff / (W * H)) * 100 };
  }
  function showCmp(mode) {
    const v = $('cmp-view');
    if (mode === 'side') v.innerHTML = `<div class="cmp-side"><figure><figcaption>A</figcaption><img src="${cmp.A.dataUrl}" alt="A"></figure><figure><figcaption>B</figcaption><img src="${cmp.B.dataUrl}" alt="B"></figure></div>`;
    if (mode === 'diff') v.innerHTML = `<figcaption class="muted small">Changed pixels in red</figcaption><img src="${cmp.diffUrl}" alt="diff"><div class="bar nopad end"><a class="btn-s" download="cove-diff.png" href="${cmp.diffUrl}">Save diff</a></div>`;
    if (mode === 'slider' || mode === 'onion') {
      v.innerHTML = `<input type="range" min="0" max="100" value="50" id="cmp-range"><div class="slider-wrap" id="cmp-wrap"><img src="${cmp.A.dataUrl}" alt="A"><div class="top" id="cmp-top"><img src="${cmp.B.dataUrl}" alt="B" id="cmp-topimg"></div></div><div class="muted small">${mode === 'slider' ? 'Left: B · Right: A' : 'Drag to fade between A and B'}</div>`;
      const top = $('cmp-top');
      const timg = $('cmp-topimg');
      const sync = () => {
        const val = Number($('cmp-range').value);
        const w = $('cmp-wrap').clientWidth;
        timg.style.width = `${w}px`;
        if (mode === 'slider') { top.style.width = `${val}%`; top.style.opacity = 1; } else { top.style.width = '100%'; top.style.opacity = val / 100; top.style.borderRight = '0'; }
      };
      $('cmp-range').addEventListener('input', sync);
      requestAnimationFrame(sync);
    }
    document.querySelectorAll('#cmp-modes button').forEach((x) => x.classList.toggle('on', x.dataset.mode === mode));
  }

  // --------------------------------------------------------- workspace
  let ws = null;
  let wsFile = null;
  let wsDirty = false;
  const collapsed = new Set();
  async function wsRefresh() { ws = await hub.call('ws:state'); renderWs(); }
  function renderWs() {
    $('ws-empty').hidden = ws?.open;
    $('ws-main').hidden = !ws?.open;
    if (!ws?.open) {
      $('ws-recent').replaceChildren(...(ws?.recent || []).map((p) => { const b = el('button', null, p); b.title = p; b.addEventListener('click', () => wsOpen(p)); return b; }));
      return;
    }
    $('ws-name').textContent = ws.name;
    $('ws-name').title = ws.root;
    $('ws-url').textContent = ws.url;
    $('ws-live').hidden = !ws.liveReload;
    const scripts = $('ws-scripts');
    scripts.replaceChildren(...Object.keys(ws.scripts).slice(0, 20).map((name) => {
      const running = ws.running.includes(name);
      const s = el('span', `script${running ? ' running' : ''}`, name);
      s.title = ws.scripts[name];
      const b = el('button', 'btn-s', running ? 'Stop' : 'Run');
      b.addEventListener('click', async () => { await hub.call(running ? 'ws:stop' : 'ws:run', name); setTimeout(wsRefresh, 300); });
      s.append(b);
      return s;
    }));
    if (!Object.keys(ws.scripts).length) scripts.replaceChildren(el('span', 'muted small', 'No package.json scripts — files are served statically with live reload.'));
    renderTree();
  }
  function renderTree() {
    const f = $('ws-filter').value.trim().toLowerCase();
    const frag = document.createDocumentFragment();
    for (const n of ws.files) {
      if (f) { if (n.dir || !n.path.toLowerCase().includes(f)) continue; }
      else if ([...collapsed].some((c) => n.path.startsWith(`${c}/`))) continue;
      const d = el('div', `wf${n.dir ? ' dir' : ''}${wsFile === n.path ? ' sel' : ''}`, `${n.dir ? (collapsed.has(n.path) ? '▸ ' : '▾ ') : ''}${f ? n.path : n.name}`);
      d.style.paddingLeft = `${6 + (f ? 0 : n.depth * 12)}px`;
      d.title = n.path;
      d.addEventListener('click', () => {
        if (n.dir) { if (collapsed.has(n.path)) collapsed.delete(n.path); else collapsed.add(n.path); renderTree(); } else openFile(n.path);
      });
      frag.append(d);
    }
    $('ws-tree').replaceChildren(frag);
  }
  $('ws-filter').addEventListener('input', renderTree);
  async function wsOpen(dir) {
    try {
      const s = await hub.call('ws:open', dir);
      if (s) { ws = s; ws.files.filter((n) => n.dir && n.depth >= 0).forEach((n) => collapsed.add(n.path)); renderWs(); }
    } catch (err) { alert(err.message); }
  }
  $('ws-open').addEventListener('click', () => wsOpen());
  $('ws-close').addEventListener('click', async () => { ws = await hub.call('ws:close'); wsFile = null; $('ws-output').textContent = ''; $('ws-urls').replaceChildren(); renderWs(); });
  $('ws-site').addEventListener('click', () => hub.call('ws:openSite'));
  $('ws-url').addEventListener('click', (e) => { e.preventDefault(); hub.call('ws:openSite'); });
  async function openFile(rel) {
    if (wsDirty && !confirm('Discard unsaved changes?')) return;
    try {
      const text = await hub.call('ws:read', rel);
      wsFile = rel;
      wsDirty = false;
      $('ws-text').value = text;
      $('ws-text').disabled = false;
      $('ws-file').textContent = rel;
      $('ws-save').disabled = true;
      renderTree();
    } catch (err) { $('ws-file').textContent = `${rel}: ${err.message}`; }
  }
  $('ws-text').addEventListener('input', () => { wsDirty = true; $('ws-save').disabled = false; $('ws-file').textContent = `${wsFile} •`; });
  $('ws-text').addEventListener('keydown', (e) => {
    if (e.key === 'Tab') { e.preventDefault(); document.execCommand('insertText', false, '  '); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveFile(); }
  });
  async function saveFile() {
    if (!wsFile) return;
    await hub.call('ws:write', wsFile, $('ws-text').value);
    wsDirty = false;
    $('ws-save').disabled = true;
    $('ws-file').textContent = wsFile;
  }
  $('ws-save').addEventListener('click', saveFile);
  $('ws-out-clear').addEventListener('click', () => { $('ws-output').textContent = ''; });
  hub.on('hub:ws', (m) => {
    const out = $('ws-output');
    if (m.type === 'output') { out.textContent += m.text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''); if (out.textContent.length > 200000) out.textContent = out.textContent.slice(-150000); out.scrollTop = out.scrollHeight; }
    if (m.type === 'exit') { out.textContent += `\n[${m.name} exited with code ${m.code}]\n`; wsRefresh(); }
    if (m.type === 'url' && !document.querySelector(`[data-devurl="${CSS.escape(m.url)}"]`)) {
      const b = el('button', 'btn-s', `Open ${m.url}`);
      b.dataset.devurl = m.url;
      b.addEventListener('click', () => hub.call('openUrl', m.url));
      $('ws-urls').append(b);
    }
    if (m.type === 'changed' && wsFile && m.file.replace(/\\/g, '/') === wsFile && !wsDirty) openFile(wsFile);
  });

  // ------------------------------------------------------------ Test Lab
  const T = { state: null, sources: null, loadingSources: false, selected: new Set(), sourcesInit: false, reg: true, unit: true, signedIn: false, genText: '', open: new Set(), details: {}, error: '', notice: '' };
  const testsPane = $('pane-tests');
  const tRoot = $('t-root');
  const testsVisible = () => testsPane.classList.contains('on');
  const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 45 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(t).toLocaleDateString(); };
  let tTimer = null;
  function testsRefresh(now) {
    clearTimeout(tTimer);
    tTimer = setTimeout(async () => {
      try { T.state = await hub.call('tests:state'); } catch (e) { T.error = e.message; }
      $('rec-badge').hidden = !(T.state && T.state.devMode && !T.state.paused);
      if (testsVisible()) renderTests();
    }, now ? 0 : 140);
  }
  hub.on('hub:tests', (m) => {
    if (T.state && T.state.origin && m.origin && m.origin !== T.state.origin) return;
    if (m.kind === 'gen-text') {
      T.genText += m.text;
      const box = $('t-gen-out');
      if (box) { box.textContent = T.genText.slice(-2600); box.scrollTop = box.scrollHeight; }
      return;
    }
    if (m.kind === 'recording' && T.sources && !T.sources.length) T.sources = null;
    if (m.kind === 'run-done') { T.notice = ''; }
    testsRefresh();
  });
  hub.on('hub:tab', () => { T.sources = null; T.sourcesInit = false; T.details = {}; T.open.clear(); testsRefresh(); });
  document.querySelector('#tabs button[data-pane="tests"]').addEventListener('click', () => testsRefresh(true));

  const stIcon = (st) => (st === 'passed' ? '✓' : st === 'failed' || st === 'error' ? '✕' : st ? '·' : '');
  const ACT = { goto: '↗', click: '◉', fill: '⌨', select: '▾', check: '☑', uncheck: '☐', press: '⏎' };

  function loadSources() {
    if (T.loadingSources) return;
    T.loadingSources = true;
    hub.call('tests:sources').then((list) => {
      T.sources = list;
      if (!T.sourcesInit && list.length) { T.sourcesInit = true; list.filter((x) => x.recommended).forEach((x) => T.selected.add(x.url)); }
    }).catch(() => { T.sources = []; }).finally(() => { T.loadingSources = false; if (testsVisible()) renderTests(); });
  }

  function renderTests() {
    const s = T.state;
    if (!s) return;
    if (!s.supported) { tRoot.innerHTML = '<div class="t-empty">Open your web app (an http:// or https:// page) in this tab to use Test Lab.</div>'; return; }
    const host = s.origin.replace(/^https?:\/\//, '');
    const P = [];
    if (T.error) P.push(`<div class="t-banner bad">${esc(T.error)}<button class="t-x" data-t="dismiss">✕</button></div>`);
    if (T.notice) P.push(`<div class="t-banner ok">${esc(T.notice)}<button class="t-x" data-t="dismiss">✕</button></div>`);

    // Dev mode
    if (!s.devMode) {
      P.push(`<div class="t-hero"><div class="t-hero-title">Test Lab</div>
        <p>Turn on <b>Dev mode</b> for <b>${esc(host)}</b>, then use your app as usual. Test Lab records what you do and how the app responds — and AI turns it into regression and unit tests you can run, compare and share.</p>
        <button class="btn" data-t="dev-on">Turn on Dev mode</button>
        <p class="t-fine">When you generate tests, the recorded steps and page text are sent to your AI model. Passwords and similar fields never leave this device.</p></div>`);
    } else {
      P.push(`<div class="t-status${s.paused ? ' paused' : ''}"><span class="t-dot"></span><b>${s.paused ? 'Paused' : 'Recording'}</b><span class="t-host">${esc(host)}</span><span class="grow"></span>
        <button class="btn-s" data-t="${s.paused ? 'resume' : 'pause'}">${s.paused ? 'Resume' : 'Pause'}</button><button class="btn-s" data-t="dev-off">Turn off</button></div>`);
    }

    // Recording
    if (s.devMode || s.stepCount) {
      const issues = s.failedSeen || s.errorsSeen ? ` · <span class="t-bad">${s.failedSeen} failed request${s.failedSeen === 1 ? '' : 's'}, ${s.errorsSeen} error${s.errorsSeen === 1 ? '' : 's'}</span>` : '';
      P.push(`<div class="t-sec"><div class="t-sec-h"><b>Recorded</b><span class="grow"></span>
        <button class="btn-s" data-t="new-flow" title="Start a new user flow">New flow</button><button class="btn-s" data-t="clear">Clear</button></div>
        <div class="t-sub muted">${s.stepCount} step${s.stepCount === 1 ? '' : 's'} · ${s.pages} page${s.pages === 1 ? '' : 's'}${issues}</div>`);
      if (!s.steps.length) P.push('<div class="t-empty small">Use your app — clicks, typing and page changes show up here.</div>');
      else {
        P.push(`<ol class="t-steps">${s.steps.slice(-14).map((st) => `${st.flowStart ? '<li class="t-flow">Flow</li>' : ''}<li><span class="t-act">${ACT[st.action] || '•'}</span><span class="t-lbl">${esc(st.label)}</span>${st.navigatedTo ? `<span class="t-nav">→ ${esc(st.navigatedTo)}</span>` : ''}${st.failed ? `<span class="t-badge bad">${st.failed} failed</span>` : ''}${st.errors ? `<span class="t-badge bad">${st.errors} error${st.errors > 1 ? 's' : ''}</span>` : ''}</li>`).join('')}</ol>`);
      }
      P.push('</div>');
    }

    // Generate
    const busy = s.busy;
    if (T.sources === null) loadSources();
    const srcList = T.sources === null ? '<div class="muted small">Looking at the app\'s scripts…</div>'
      : !T.sources.length ? '<div class="muted small">No first-party scripts seen yet. Reload the page with Dev mode on.</div>'
        : T.sources.map((x) => `<label class="t-src"><input type="checkbox" data-src="${esc(x.url)}"${T.selected.has(x.url) ? ' checked' : ''}><span class="mono t-path">${esc(x.path)}</span><span class="muted">${x.functions} fn · ${(x.size / 1024).toFixed(1)} kB</span>${x.recommended ? '<span class="t-badge">suggested</span>' : ''}</label>`).join('');
    const canGen = s.aiConfigured && !busy && ((T.reg && s.stepCount > 0) || (T.unit && T.selected.size > 0));
    P.push(`<div class="t-sec"><div class="t-sec-h"><b>Generate tests with AI</b></div>
      <label class="chk t-opt"><input type="checkbox" data-t="opt-reg"${T.reg ? ' checked' : ''}> Regression tests from the recorded flows</label>
      <label class="chk t-opt"><input type="checkbox" data-t="opt-unit"${T.unit ? ' checked' : ''}> Unit tests for the app's own code</label>
      ${T.unit ? `<div class="t-sources">${srcList}</div>` : ''}
      ${!s.aiConfigured ? '<div class="t-banner warn">Connect an AI model first (cloud or local). <a href="#" data-t="ai-settings">Open AI settings</a></div>' : ''}
      <div class="t-row"><button class="btn" data-t="generate"${canGen ? '' : ' disabled'}>✨ Generate tests</button>${s.suite ? '<span class="t-fine">Replaces the chosen kinds of tests in the suite.</span>' : ''}</div>
      ${busy === 'generate' ? `<div class="t-progress"><span class="t-spin"></span>Writing ${s.progress && s.progress.phase === 'unit' ? 'unit' : 'regression'} tests with ${esc(s.model || 'AI')}…<span class="grow"></span><button class="btn-s" data-t="cancel">Cancel</button></div><pre class="t-out" id="t-gen-out">${esc(T.genText.slice(-2600))}</pre>` : ''}
    </div>`);

    // Suite
    if (s.suite && (s.suite.regression.length || s.suite.unit.length)) {
      const st = s.lastStatuses || {};
      const unitStatus = (f) => {
        const keys = Object.keys(st).filter((k) => k.startsWith(`${f.name} › `) || k === `${f.name} (file)`);
        if (!keys.length) return '';
        return keys.some((k) => st[k] === 'failed' || st[k] === 'error') ? 'failed' : 'passed';
      };
      const row = (t, status, meta) => {
        const open = T.open.has(t.id);
        const d = T.details[t.id];
        let detail = '';
        if (open) {
          if (!d) detail = '<div class="t-detail muted">Loading…</div>';
          else if (d.kind === 'regression') detail = `<ol class="t-detail t-dsteps">${d.steps.map((x) => `<li>${esc(x.label)}</li>`).join('')}</ol>`;
          else detail = `<pre class="t-detail t-code" data-scroll-key="code-${esc(t.id)}">${esc(d.code)}</pre>`;
        }
        return `<div class="t-test${open ? ' open' : ''}" data-row="${esc(t.id)}"><span class="t-st ${esc(status)}">${stIcon(status)}</span><span class="t-name">${esc(t.name)}</span>${meta}<button class="t-x" data-t="remove" data-id="${esc(t.id)}" title="Remove from suite">✕</button></div>${detail}`;
      };
      P.push(`<div class="t-sec"><div class="t-sec-h"><b>Test suite</b><span class="muted">${s.suite.regression.length} regression · ${s.suite.unit.length} unit file${s.suite.unit.length === 1 ? '' : 's'} · ${esc(s.suite.model || '')} · ${ago(s.suite.generatedAt)}</span></div>`);
      if (s.suite.warnings.length) P.push(`<details class="t-notes"><summary>${s.suite.warnings.length} note${s.suite.warnings.length > 1 ? 's' : ''} from validating the AI output</summary><ul>${s.suite.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></details>`);
      if (s.suite.regression.length) P.push(`<div class="t-group">Regression</div>${s.suite.regression.map((t) => row(t, st[t.name] || '', `${t.type === 'exploratory' ? '<span class="t-badge">exploratory</span>' : ''}<span class="muted t-meta">${t.steps} steps</span>`)).join('')}`);
      if (s.suite.unit.length) P.push(`<div class="t-group">Unit</div>${s.suite.unit.map((f) => row(f, unitStatus(f), `<span class="muted t-meta">${f.tests} tests · ${esc(f.source.split('/').pop())}</span>`)).join('')}`);
      P.push(`<div class="t-row"><button class="btn" data-t="run"${busy ? ' disabled' : ''}>▶ Run tests</button><button class="btn-s" data-t="export"${busy ? ' disabled' : ''}>Export…</button>
        <label class="chk" title="Run regression tests with your cookies and logins instead of a clean session"><input type="checkbox" data-t="signed-in"${T.signedIn ? ' checked' : ''}> Use my signed-in session</label></div>`);
      if (busy === 'run' && s.progress) {
        const pct = s.progress.total ? Math.round((s.progress.done / s.progress.total) * 100) : 0;
        P.push(`<div class="t-progress"><span class="t-spin"></span>Running ${esc(s.progress.current || '')}<span class="grow"></span>${s.progress.done}/${s.progress.total}<button class="btn-s" data-t="cancel">Stop</button></div><div class="t-bar"><span style="width:${pct}%"></span></div>`);
      }
      P.push('</div>');
    }

    // Latest run
    if (s.lastRun) {
      const r = s.lastRun, tt = r.totals;
      P.push(`<div class="t-sec"><div class="t-sec-h"><b>Latest run</b><span class="muted">${ago(r.at)} · ${fmtMs(r.ms)}</span></div>
        <div class="t-sum"><span class="pill ok">${tt.passed} passed</span>${tt.failed + tt.errors ? `<span class="pill bad">${tt.failed + tt.errors} failed</span>` : ''}${tt.visualChanges ? `<span class="pill warn">${tt.visualChanges} visual change${tt.visualChanges > 1 ? 's' : ''}</span>` : ''}</div>
        ${r.newFailures ? `<div class="t-banner bad">${r.newFailures} new regression${r.newFailures > 1 ? 's' : ''} since the previous run</div>` : ''}
        <div class="t-row"><button class="btn" data-t="report" data-run="${esc(r.id)}">Open report</button><button class="btn-s" data-t="download" data-run="${esc(r.id)}">Download</button></div>
        ${s.runs.length > 1 ? `<div class="t-hist">${s.runs.slice(0, 8).reverse().map((x) => { const den = Math.max(1, x.totals.tests - x.totals.skipped); const p = x.totals.passed / den; return `<span class="t-h ${x.totals.failed + x.totals.errors ? 'bad' : 'ok'}" style="--h:${Math.max(0.12, p).toFixed(2)}" title="${esc(new Date(x.at).toLocaleString())}: ${Math.round(p * 100)}% passed"></span>`; }).join('')}<span class="muted small">pass rate, last ${Math.min(8, s.runs.length)} runs</span></div>` : ''}
      </div>`);
    }
    // Re-rendering replaces the DOM: keep the scroll position of open code views.
    const keep = {};
    tRoot.querySelectorAll('[data-scroll-key]').forEach((x) => { keep[x.dataset.scrollKey] = x.scrollTop; });
    tRoot.innerHTML = P.join('');
    tRoot.querySelectorAll('[data-scroll-key]').forEach((x) => { if (keep[x.dataset.scrollKey]) x.scrollTop = keep[x.dataset.scrollKey]; });
    const list = tRoot.querySelector('.t-steps');
    if (list) list.scrollTop = list.scrollHeight; // keep the latest steps in view while recording
  }

  const act = async (fn) => { T.error = ''; try { const r = await fn(); return r; } catch (e) { T.error = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); renderTests(); return null; } };
  tRoot.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.src) { if (t.checked) T.selected.add(t.dataset.src); else T.selected.delete(t.dataset.src); renderTests(); return; }
    if (t.dataset.t === 'opt-reg') T.reg = t.checked;
    if (t.dataset.t === 'opt-unit') T.unit = t.checked;
    if (t.dataset.t === 'signed-in') T.signedIn = t.checked;
    renderTests();
  });
  tRoot.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-t]');
    const rowEl = e.target.closest('[data-row]');
    if (!b && rowEl) {
      const id = rowEl.dataset.row;
      if (T.open.has(id)) T.open.delete(id); else { T.open.add(id); if (!T.details[id]) hub.call('tests:detail', id).then((d) => { T.details[id] = d; renderTests(); }); }
      renderTests();
      return;
    }
    if (!b || b.tagName === 'INPUT' || b.tagName === 'LABEL') return;
    e.preventDefault();
    switch (b.dataset.t) {
      case 'dismiss': T.error = ''; T.notice = ''; renderTests(); break;
      case 'dev-on': await act(() => hub.call('tests:devMode', true)); T.sources = null; testsRefresh(true); break;
      case 'dev-off': await act(() => hub.call('tests:devMode', false)); testsRefresh(true); break;
      case 'pause': await act(() => hub.call('tests:pause', true)); testsRefresh(true); break;
      case 'resume': await act(() => hub.call('tests:pause', false)); testsRefresh(true); break;
      case 'new-flow': await act(() => hub.call('tests:newFlow')); testsRefresh(true); break;
      case 'clear': if (confirm('Clear the recorded steps?')) { await act(() => hub.call('tests:clear')); testsRefresh(true); } break;
      case 'ai-settings': hub.call('openSettings', '#ai'); break;
      case 'generate':
        T.genText = '';
        T.details = {};
        act(() => hub.call('tests:generate', { regression: T.reg && T.state.stepCount > 0, unit: T.unit, sources: T.unit ? [...T.selected] : [] }))
          .then((r) => { if (r) T.notice = 'Tests generated. Review them below, then run the suite.'; testsRefresh(true); });
        setTimeout(() => testsRefresh(true), 60);
        break;
      case 'cancel': hub.call('tests:cancel'); break;
      case 'run':
        act(() => hub.call('tests:run', { signedIn: T.signedIn })).then(() => testsRefresh(true));
        setTimeout(() => testsRefresh(true), 60);
        break;
      case 'export': {
        const r = await act(() => hub.call('tests:export'));
        if (r) { T.notice = `Exported ${r.files.length} files to ${r.dir}`; renderTests(); }
        break;
      }
      case 'report': hub.call('tests:report', b.dataset.run); break;
      case 'download': act(() => hub.call('tests:download', b.dataset.run)); break;
      case 'remove': await act(() => hub.call('tests:remove', b.dataset.id)); testsRefresh(true); break;
      default:
    }
  });
  testsRefresh(true);

  // ------------------------------------------------------------------ SEO
  const seoRoot = $('seo-root');
  const SEO = { result: null, busy: false, error: '', showPass: false, aiOpen: false };
  const SEO_ICON = { pass: '✓', warn: '!', fail: '✕', info: 'i' };
  const seoGrade = (n) => (n >= 90 ? 'good' : n >= 60 ? 'mid' : 'low');
  function seoRender() {
    const r = SEO.result;
    const head = `<div class="seo-head"><div class="grow"><b>SEO</b><div class="muted small ellipsis">${r ? esc(r.url) : 'Check this page the way a search engine reads it.'}</div></div>
      <button class="btn" data-s="run"${SEO.busy ? ' disabled' : ''}>${SEO.busy ? 'Analysing…' : r ? 'Analyse again' : 'Analyse page'}</button></div>`;
    const err = SEO.error ? `<div class="t-banner bad">${esc(SEO.error)}</div>` : '';
    if (!r) {
      seoRoot.innerHTML = head + err + (SEO.busy ? '<div class="pad muted">Reading the rendered page, the server HTML, robots.txt, the sitemap and internal links…</div>'
        : '<div class="seo-empty"><p>Scores the page on <b>content</b>, <b>crawling &amp; indexing</b>, <b>social sharing</b>, <b>structured data</b> and <b>speed &amp; mobile</b>, with previews of how it looks in search results and when shared. Then AI suggests what to fix first.</p></div>');
      return;
    }
    const order = { fail: 0, warn: 1, info: 2, pass: 3 };
    const counts = { fail: 0, warn: 0, info: 0, pass: 0 };
    r.checks.forEach((c) => { counts[c.status]++; });
    const P = [head, err];
    P.push(`<div class="seo-top"><div class="seo-ring ${seoGrade(r.score)}" style="--p:${r.score / 100}"><span>${r.score}</span></div>
      <div class="seo-cats">${r.categories.map((c) => `<div class="seo-cat"><span class="ellipsis">${esc(c.name)}</span><span class="seo-meter"><i class="${seoGrade(c.score)}" style="width:${c.score}%"></i></span><b>${c.score}</b></div>`).join('')}</div></div>
      <div class="seo-counts"><span class="pill s-fail">${counts.fail} to fix</span><span class="pill s-warn">${counts.warn} to improve</span><span class="pill s-pass">${counts.pass} passed</span><span class="muted small">${(r.ms / 1000).toFixed(1)} s</span></div>`);
    const pv = r.preview;
    P.push(`<div class="seo-sub">Search result preview</div><div class="serp"><div class="serp-site"><span class="fav">${esc((pv.host || '?')[0].toUpperCase())}</span><div><div>${esc(pv.host)}</div><div class="muted small">${esc(`${pv.origin || `https://${pv.host}`}${pv.path === '/' ? '' : pv.path.replace(/\//g, ' › ')}`)}</div></div></div>
      <div class="serp-title">${esc(pv.title.length > 62 ? `${pv.title.slice(0, 60)}…` : pv.title)}</div><div class="serp-desc">${esc((pv.description || '').length > 158 ? `${pv.description.slice(0, 155)}…` : pv.description || '')}</div></div>`);
    P.push(`<div class="seo-sub">Link preview when shared</div><div class="og">${pv.og.image ? `<div class="og-img" style="background-image:url('${esc(pv.og.image)}')"></div>` : '<div class="og-img none">No og:image — most apps show a plain link</div>'}
      <div class="og-body"><div class="muted small">${esc(pv.og.site)}</div><div class="og-title">${esc(pv.og.title || pv.title)}</div><div class="muted small">${esc((pv.og.description || '').slice(0, 120))}</div></div></div>`);
    P.push(`<div class="seo-ai" id="seo-ai">${SEO.aiOpen ? '' : '<button class="btn" data-s="ai">✨ What should I fix first?</button>'}</div>`);
    const cats = [...new Set(r.checks.map((c) => c.catName))];
    for (const cat of cats) {
      const list = r.checks.filter((c) => c.catName === cat).sort((a, b) => order[a.status] - order[b.status]);
      const visible = list.filter((c) => SEO.showPass || c.status !== 'pass');
      const hiddenPass = list.length - visible.length;
      P.push(`<div class="seo-sub">${esc(cat)}</div>${visible.map((c) => `<details class="seo-chk ${c.status}"${c.status === 'fail' ? ' open' : ''}><summary><span class="ic">${SEO_ICON[c.status]}</span><span class="grow">${esc(c.title)}</span></summary>
        ${c.detail ? `<div class="d">${esc(c.detail)}</div>` : ''}${c.fix && c.status !== 'pass' ? `<div class="fix">${esc(c.fix)}</div>` : ''}${c.items && c.items.length ? `<ul>${c.items.map((x) => `<li class="mono">${esc(x)}</li>`).join('')}</ul>` : ''}</details>`).join('')}
        ${hiddenPass ? `<button class="seo-more" data-s="pass">${hiddenPass} passed check${hiddenPass > 1 ? 's' : ''}</button>` : ''}`);
    }
    const aiHolder = SEO.aiOpen ? $('seo-ai') : null;
    const keep = aiHolder ? [...aiHolder.childNodes] : null;
    seoRoot.innerHTML = P.join('');
    if (keep) $('seo-ai').append(...keep);
  }
  seoRoot.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-s]');
    if (!b) return;
    if (b.dataset.s === 'run') {
      SEO.busy = true; SEO.error = ''; SEO.aiOpen = false; seoRender();
      try { SEO.result = await hub.call('seo:analyze'); } catch (err) { SEO.error = String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
      SEO.busy = false; seoRender();
    } else if (b.dataset.s === 'ai') {
      SEO.aiOpen = true;
      const holder = $('seo-ai');
      holder.innerHTML = '';
      aiBox(holder, { kind: 'seo', id: 0 });
    } else if (b.dataset.s === 'pass') { SEO.showPass = true; seoRender(); }
  });
  document.querySelector('#tabs button[data-pane="seo"]').addEventListener('click', async () => {
    if (!SEO.result && !SEO.busy) { SEO.result = await hub.call('seo:last'); }
    seoRender();
  });
  hub.on('hub:tab', () => { SEO.result = null; SEO.error = ''; SEO.aiOpen = false; seoRender(); });
  seoRender();
  $('cmp-devices').addEventListener('click', () => hub.call('openDevices'));

  hub.call('snapshot').then(applySnapshot);
})();
