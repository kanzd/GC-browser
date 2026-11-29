/* Devices page: renders one URL on several devices and shows layout issues. */
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const params = new URLSearchParams(location.search);
  const ICON = {
    phone: '<svg viewBox="0 0 16 16"><rect x="4.5" y="1.5" width="7" height="13" rx="1.6"/><path d="M7 12.5h2"/></svg>',
    tablet: '<svg viewBox="0 0 16 16"><rect x="2.5" y="1.5" width="11" height="13" rx="1.6"/><path d="M7 12.5h2"/></svg>',
    laptop: '<svg viewBox="0 0 16 16"><rect x="3" y="3" width="10" height="7" rx="1"/><path d="M1.5 12.5h13"/></svg>',
    desktop: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="8.5" rx="1"/><path d="M6 14.5h4M8 11v3.5"/></svg>',
  };
  let profiles = [];
  let selected = new Set();
  let run = null;
  let poll = null;
  let showMarks = localStorage.getItem('devices.marks') !== '0';
  let large = localStorage.getItem('devices.large') === '1';
  const hot = { code: null };

  // ----------------------------------------------------------- markdown (safe)
  function md(src) {
    const blocks = [];
    let s = String(src).replace(/```[\w-]*\n?([\s\S]*?)(```|$)/g, (_, c) => { blocks.push(c); return `\u0000${blocks.length - 1}\u0000`; });
    s = esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/^#{1,4} (.+)$/gm, '<h2>$1</h2>')
      .replace(/^(?:[-*] .+\n?)+/gm, (m) => `<ul>${m.trim().split('\n').map((l) => `<li>${l.replace(/^[-*] /, '')}</li>`).join('')}</ul>`)
      .split(/\n{2,}/).map((p) => (/^<(ul|h2)>|^\u0000/.test(p.trim()) ? p : `<p>${p.replace(/\n/g, '<br>')}</p>`)).join('');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<pre><code>${esc(blocks[Number(i)])}</code></pre>`);
  }

  // ------------------------------------------------------------------ setup
  async function init() {
    const r = await fetch('/api/devices-profiles').then((x) => x.json());
    profiles = r.profiles;
    const saved = (localStorage.getItem('devices.selected') || '').split(',').filter((id) => profiles.some((p) => p.id === id));
    selected = new Set(saved.length ? saved : r.defaults);
    renderChips();
    $('url').value = params.get('url') || '';
    $('signed').checked = localStorage.getItem('devices.signed') !== '0';
    document.body.classList.toggle('hide-marks', !showMarks);
    $('marks').setAttribute('aria-pressed', String(showMarks));
    const runId = params.get('run');
    if (runId) load(runId);
    else if ($('url').value) start();
  }

  function renderChips() {
    $('chips').innerHTML = profiles.map((p) => `<button type="button" class="chip${selected.has(p.id) ? ' on' : ''}" data-id="${p.id}" title="${esc(`${p.name} · ${p.platform} · ${p.width}×${p.height} @${p.dpr}x`)}">${ICON[p.kind] || ''}${esc(p.name)}</button>`).join('');
  }
  $('chips').addEventListener('click', (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    if (selected.has(b.dataset.id)) { if (selected.size > 1) selected.delete(b.dataset.id); } else selected.add(b.dataset.id);
    localStorage.setItem('devices.selected', [...selected].join(','));
    renderChips();
  });
  $('signed').addEventListener('change', (e) => localStorage.setItem('devices.signed', e.target.checked ? '1' : '0'));
  $('marks').addEventListener('click', () => {
    showMarks = !showMarks;
    localStorage.setItem('devices.marks', showMarks ? '1' : '0');
    document.body.classList.toggle('hide-marks', !showMarks);
    $('marks').setAttribute('aria-pressed', String(showMarks));
  });
  $('size').setAttribute('aria-pressed', String(large));
  $('size').addEventListener('click', () => {
    large = !large;
    localStorage.setItem('devices.large', large ? '1' : '0');
    $('size').setAttribute('aria-pressed', String(large));
    layout();
  });
  $('side-toggle').addEventListener('click', () => {
    const on = $('layout').classList.toggle('no-side');
    $('side-toggle').setAttribute('aria-pressed', String(!on));
    layout();
  });
  document.querySelector('.tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
    $('tab-issues').hidden = b.dataset.tab !== 'issues';
    $('tab-review').hidden = b.dataset.tab !== 'review';
  });
  $('go').addEventListener('submit', (e) => { e.preventDefault(); start(); });

  function normalize(v) {
    v = v.trim();
    if (!v) return '';
    if (!/^https?:\/\//i.test(v)) v = (/^(localhost|127\.|\[::1\])/.test(v) ? 'http://' : 'https://') + v;
    return v;
  }

  async function start() {
    const url = normalize($('url').value);
    if (!url) { $('url').focus(); return; }
    $('url').value = url;
    $('run').disabled = true;
    const qs = new URLSearchParams({ url, devices: [...selected].join(','), signed: $('signed').checked ? '1' : '0' });
    const res = await fetch(`/api/devices-run?${qs}`, { method: 'POST' }).then((x) => x.json()).catch((err) => ({ error: err.message }));
    $('run').disabled = false;
    if (res.error) { $('stage').innerHTML = `<div class="empty"><p class="big">Couldn't start</p><p class="muted">${esc(res.error)}</p></div>`; return; }
    history.replaceState(null, '', `?${new URLSearchParams({ url, run: res.id })}`);
    run = null;
    apply(res);
    watch(res.id);
  }

  async function load(id) {
    const r = await fetch(`/api/devices-run?id=${encodeURIComponent(id)}`).then((x) => x.json()).catch(() => null);
    if (!r || r.error) return;
    $('url').value = r.url;
    apply(r);
    if (r.status !== 'done' || r.review?.status === 'running') watch(id);
  }

  function watch(id) {
    clearInterval(poll);
    poll = setInterval(async () => {
      const r = await fetch(`/api/devices-run?id=${encodeURIComponent(id)}`).then((x) => x.json()).catch(() => null);
      if (!r || r.error) return;
      apply(r);
      if (r.status === 'done' && r.review?.status !== 'running') clearInterval(poll);
    }, 450);
  }

  // ----------------------------------------------------------------- render
  let built = '';
  function apply(r) {
    const prev = run;
    run = r;
    const key = `${r.id}:${r.devices.map((d) => d.id).join(',')}`;
    if (built !== key) { buildStage(); built = key; }
    for (const d of r.devices) {
      const before = prev && prev.id === r.id ? prev.devices.find((x) => x.id === d.id) : null;
      if (!before || before.status !== d.status) fillDevice(d);
    }
    renderIssues();
    renderReview();
  }

  function buildStage() {
    $('stage').innerHTML = `<div class="row" id="row">${run.devices.map((d) => `
      <div class="device" data-id="${d.id}">
        <div class="dev-head"><b>${esc(d.name)}</b><span class="muted">${esc(d.platform)} · ${d.width}×${d.height}</span><span class="score" hidden></span></div>
        <div class="frame ${d.kind}"><div class="screen"><div class="page"></div><div class="loading"><div><div class="spin"></div>Loading…</div></div></div></div>
        ${d.kind === 'laptop' || d.kind === 'desktop' ? '<div class="base"></div>' : ''}
      </div>`).join('')}</div>`;
    layout();
    document.querySelectorAll('.screen').forEach((s) => s.addEventListener('scroll', onScroll, { passive: true }));
  }

  function fillDevice(d) {
    const box = document.querySelector(`.device[data-id="${d.id}"]`);
    if (!box) return;
    const screen = box.querySelector('.screen');
    const loading = screen.querySelector('.loading');
    const score = box.querySelector('.score');
    if (d.status === 'error') {
      loading.className = 'loading err';
      loading.innerHTML = `<div>Couldn't render on this device.<br>${esc(d.error || '')}</div>`;
      return;
    }
    if (d.status !== 'done') return;
    loading.remove();
    score.hidden = false;
    score.textContent = d.score;
    score.className = `score ${d.score >= 85 ? 'good' : d.score >= 60 ? 'mid' : 'low'}`;
    score.title = `Layout score on this device: ${d.score}/100`;
    const page = screen.querySelector('.page');
    page.innerHTML = `<img alt="" src="/api/devices-file?id=${encodeURIComponent(run.id)}&f=${encodeURIComponent(d.shot)}">`;
    const marks = [];
    for (const issue of d.issues) {
      for (const it of issue.items || []) {
        if (!it.rect || it.rect.w < 1) continue;
        marks.push(`<div class="mark ${issue.severity}" data-code="${esc(issue.code)}" data-x="${it.rect.x}" data-y="${it.rect.y}" data-w="${it.rect.w}" data-h="${it.rect.h}" title="${esc(issue.title)}"></div>`);
      }
    }
    page.insertAdjacentHTML('beforeend', marks.join(''));
    if (d.metrics && d.metrics.scrollWidth > d.width + 1) screen.insertAdjacentHTML('beforeend', '<div class="overflow-edge" title="Content continues past the right edge"></div>');
    sizeDevice(box, d);
  }

  // Fit all devices on screen: one common screen height, rows wrap.
  function layout() {
    if (!run) return;
    const stage = $('stage');
    const W = stage.clientWidth - 52, H = stage.clientHeight - 48;
    const items = run.devices.map((d) => ({ d, a: d.width / d.height }));
    const extra = (d, h) => ({ phone: [h * 0.032, h * 0.032], tablet: [h * 0.044, h * 0.044], laptop: [h * 0.07, h * 0.08 + h * 0.04], desktop: [h * 0.05, h * 0.05 + h * 0.12] }[d.kind] || [0, 0]);
    const fits = (h) => {
      let rowW = 0, rows = 1, rowH = 0, total = 0;
      for (const { d, a } of items) {
        const [ex, ey] = extra(d, h);
        const w = a * h + ex + (d.kind === 'laptop' ? h * 0.16 : 0);
        const ht = h + ey + 30;
        if (rowW && rowW + 34 + w > W) { rows++; total += rowH + 30; rowW = 0; rowH = 0; }
        rowW += (rowW ? 34 : 0) + w;
        rowH = Math.max(rowH, ht);
        if (w > W) return false;
      }
      return total + rowH <= H;
    };
    let lo = 120, hi = Math.max(140, H);
    for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; }
    // "Large": every device as tall as the stage allows, in one row that scrolls sideways.
    const h = Math.floor(large ? Math.max(260, H - 110) : Math.max(160, Math.min(lo, 900)));
    const row = $('row');
    if (row) row.classList.toggle('one-row', large);
    for (const box of document.querySelectorAll('.device')) {
      const d = run.devices.find((x) => x.id === box.dataset.id);
      box.style.setProperty('--h', `${h}px`);
      box.querySelector('.frame').style.setProperty('--h', `${h}px`);
      const screen = box.querySelector('.screen');
      screen.style.height = `${h}px`;
      screen.style.width = `${Math.round((d.width / d.height) * h)}px`;
      if (d.status === 'done') sizeDevice(box, d);
    }
  }
  function sizeDevice(box, d) {
    const screen = box.querySelector('.screen');
    const sw = parseFloat(screen.style.width);
    const layoutWidth = Math.max(d.width, d.layoutWidth || 0);
    const s = sw / (d.layoutWidth || d.width);
    const img = screen.querySelector('.page img');
    if (img) img.style.width = `${(d.shotWidth || layoutWidth) * s}px`;
    screen.querySelectorAll('.mark').forEach((m) => {
      m.style.left = `${m.dataset.x * s - 2}px`; m.style.top = `${m.dataset.y * s - 2}px`;
      m.style.width = `${m.dataset.w * s + 4}px`; m.style.height = `${m.dataset.h * s + 4}px`;
    });
  }
  addEventListener('resize', () => { clearTimeout(layout.t); layout.t = setTimeout(layout, 80); });

  // Scroll all screens together (by position within each page).
  let syncing = false;
  function onScroll(e) {
    if (syncing) return;
    const src = e.currentTarget;
    const max = src.scrollHeight - src.clientHeight;
    const f = max > 0 ? src.scrollTop / max : 0;
    syncing = true;
    document.querySelectorAll('.screen').forEach((s) => { if (s !== src) s.scrollTop = f * (s.scrollHeight - s.clientHeight); });
    requestAnimationFrame(() => { syncing = false; });
  }

  // ----------------------------------------------------------------- issues
  function renderIssues() {
    const done = run.devices.filter((d) => d.status === 'done');
    const groups = new Map();
    for (const d of done) {
      for (const i of d.issues) {
        if (!groups.has(i.code)) groups.set(i.code, { code: i.code, severity: i.severity, title: i.title, detail: i.detail, devices: [], items: [] });
        const g = groups.get(i.code);
        g.devices.push(d.name);
        if (i.severity === 'error') g.severity = 'error';
        if ((i.items || []).length > g.items.length) { g.items = i.items; g.title = i.title; g.detail = i.detail; }
      }
    }
    const order = { error: 0, warn: 1, info: 2 };
    const list = [...groups.values()].sort((a, b) => order[a.severity] - order[b.severity] || b.devices.length - a.devices.length);
    const errors = list.filter((g) => g.severity === 'error').length;
    $('issue-count').textContent = list.length || '';
    const pending = run.devices.filter((d) => d.status === 'pending' || d.status === 'loading').length;
    const avg = done.length ? Math.round(done.reduce((s, d) => s + d.score, 0) / done.length) : 0;
    const openSet = new Set([...document.querySelectorAll('.issue.open')].map((x) => x.dataset.code));
    $('tab-issues').innerHTML = `
      <div class="summary"><div><b>${done.length ? avg : '–'}</b><span>Average score</span></div><div><b>${errors}</b><span>Broken</span></div><div><b>${list.length - errors}</b><span>To improve</span></div></div>
      ${pending ? `<p class="muted pad">Rendering ${pending} more device${pending > 1 ? 's' : ''}…</p>` : ''}
      ${!pending && !list.length ? '<p class="pad">No layout issues found on these devices. 🎉</p>' : ''}
      ${list.map((g) => `<div class="issue${openSet.has(g.code) ? ' open' : ''}" data-code="${esc(g.code)}"><button type="button"><span class="sev ${g.severity}"></span><div><div class="t">${esc(g.title)}</div>${g.detail ? `<div class="d">${esc(g.detail)}</div>` : ''}<div class="devs">${g.devices.map((n) => `<span>${esc(n)}</span>`).join('')}</div></div></button>
        ${g.items.length ? `<ul class="items">${g.items.slice(0, 8).map((it) => `<li>${it.selector ? `<code>${esc(it.selector)}</code> ` : ''}${esc(it.text || '')}${it.note ? ` <span class="muted">· ${esc(it.note)}</span>` : ''}</li>`).join('')}</ul>` : ''}</div>`).join('')}`;
  }
  $('tab-issues').addEventListener('click', (e) => {
    const card = e.target.closest('.issue');
    if (!card || !e.target.closest('button')) return;
    card.classList.toggle('open');
    focusIssue(card.dataset.code);
  });
  $('tab-issues').addEventListener('mouseover', (e) => { const c = e.target.closest('.issue'); if (c && c.dataset.code !== hot.code) highlight(c.dataset.code); });
  $('tab-issues').addEventListener('mouseleave', () => highlight(null));
  function highlight(code) {
    hot.code = code;
    document.querySelectorAll('.mark').forEach((m) => m.classList.toggle('hot', !!code && m.dataset.code === code));
  }
  function focusIssue(code) {
    highlight(code);
    document.querySelectorAll('.screen').forEach((s) => {
      const m = s.querySelector(`.mark[data-code="${CSS.escape(code)}"]`);
      if (m) { syncing = true; s.scrollTo({ top: Math.max(0, parseFloat(m.style.top) - s.clientHeight / 3), behavior: 'smooth' }); setTimeout(() => { syncing = false; }, 600); }
    });
  }

  // ----------------------------------------------------------------- review
  function renderReview() {
    const box = $('tab-review');
    const r = run.review;
    if (!r) {
      const ready = run.status === 'done';
      box.innerHTML = `<div class="review-cta"><p>AI looks at the screenshots and the measurements from every device, then suggests <b>fixes</b>, <b>improvements</b> and <b>design</b> changes.</p>
        <button class="btn" id="review-go"${ready ? '' : ' disabled'}>✨ Review the design</button>${ready ? '' : '<p class="muted" style="margin-top:10px">Available when all devices have rendered.</p>'}</div>`;
      const b = $('review-go');
      if (b) b.addEventListener('click', startReview);
      return;
    }
    const head = `<p class="note">${r.status === 'running' ? 'Reviewing' : 'Reviewed'} with ${esc(r.model || 'AI')}${r.images ? ` · ${r.images} screenshot${r.images > 1 ? 's' : ''}` : ''}${r.note ? ` · ${esc(r.note)}` : ''}</p>`;
    if (r.status === 'error') { box.innerHTML = `<div class="review">${head}<p style="color:var(--danger)">${esc(r.error)}</p><button class="btn secondary" id="review-go">Try again</button></div>`; $('review-go').addEventListener('click', startReview); return; }
    box.innerHTML = `<div class="review${r.status === 'running' ? ' cursor' : ''}">${head}${md(r.text || '')}</div>${r.status === 'done' ? '<div class="review-cta"><button class="btn secondary" id="review-go">Review again</button></div>' : ''}`;
    const again = $('review-go');
    if (again) again.addEventListener('click', startReview);
  }
  async function startReview() {
    const r = await fetch(`/api/devices-review?id=${encodeURIComponent(run.id)}`, { method: 'POST' }).then((x) => x.json()).catch((err) => ({ error: err.message }));
    if (r.error) { $('tab-review').innerHTML = `<div class="review-cta"><p style="color:var(--danger)">${esc(r.error)}</p><button class="btn secondary" id="review-settings">Open AI settings</button></div>`; $('review-settings').addEventListener('click', () => fetch('/api/open-settings?hash=ai', { method: 'POST' })); return; }
    apply(r);
    watch(run.id);
  }

  init();
})();
