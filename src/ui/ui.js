// Browser chrome: renders tabs/toolbar from main-process state and forwards
// user actions over the whitelisted `cv` bridge (see main/preload.js).
(() => {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const platform = params.get('platform') || 'linux';
  document.body.classList.add(platform);
  const isPrivate = params.get('private') === '1';
  if (isPrivate) {
    document.body.classList.add('private');
    $('private-badge').hidden = false;
  }

  const els = {
    tabs: $('tabs'), address: $('address'), omnibox: $('omnibox'), siteIcon: $('site-icon'), devBadge: $('dev-badge'), urlDisplay: $('url-display'),
    back: $('back'), forward: $('forward'), reload: $('reload'), star: $('star'), zoom: $('zoom-badge'),
    findbar: $('findbar'), findBox: document.querySelector('.find-box'), findInput: $('find-input'), findCount: $('find-count'),
    dlRing: $('dl-ring'), downloads: $('downloads'), crash: $('crash'), bookmarksBar: $('bookmarks-bar'),
    actions: $('actions'),
  };

  let state = { tabs: [], activeId: null };
  let editing = false; // user is typing in the omnibox: don't clobber it
  const tabEls = new Map();

  const ICON = {
    x: '<svg viewBox="0 0 20 20"><path d="m6 6 8 8M14 6l-8 8"/></svg>',
    audio: '<svg viewBox="0 0 20 20"><path d="M3.5 8h3l4-3.5v11l-4-3.5h-3z"/><path d="M13.5 7.5a3.5 3.5 0 0 1 0 5M15.5 5.5a6.4 6.4 0 0 1 0 9"/></svg>',
    muted: '<svg viewBox="0 0 20 20"><path d="M3.5 8h3l4-3.5v11l-4-3.5h-3z"/><path d="m13.5 8 4 4M17.5 8l-4 4"/></svg>',
    globe: '<svg class="globe" viewBox="0 0 20 20"><circle cx="10" cy="10" r="6.8"/><path d="M3.2 10h13.6M10 3.2c-2.3 2.4-2.3 11.2 0 13.6M10 3.2c2.3 2.4 2.3 11.2 0 13.6"/></svg>',
    brand: '<svg viewBox="0 0 20 20" style="color:var(--accent)"><path d="M14.84 12.16A5.3 5.3 0 1 1 12.32 5.24" stroke-width="2.4" stroke-linecap="butt"/><circle cx="14.98" cy="8.19" r="1.25" fill="currentColor" stroke="none"/></svg>',
  };

  // ---------------------------------------------------------------- tabs
  function tabEl(t) {
    let el = tabEls.get(t.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'tab';
      el.setAttribute('role', 'tab');
      el.draggable = true;
      el.innerHTML = `<span class="tab-bg"></span><span class="favicon"></span><span class="title"></span><span class="audio" title="Mute or unmute"></span><button class="close" title="Close tab" aria-label="Close tab">${ICON.x}</button><span class="sep"></span>`;
      el.dataset.id = t.id;
      el.addEventListener('mousedown', (e) => {
        if (e.button === 0 && !e.target.closest('.close, .audio')) cv.send('tab:activate', t.id);
      });
      el.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); cv.send('tab:close', t.id); } });
      el.addEventListener('contextmenu', (e) => { e.preventDefault(); cv.send('tab:menu', t.id); });
      el.querySelector('.close').addEventListener('click', (e) => { e.stopPropagation(); cv.send('tab:close', t.id); });
      el.querySelector('.audio').addEventListener('click', (e) => { e.stopPropagation(); cv.send('tab:menu', t.id); });
      wireDrag(el);
      tabEls.set(t.id, el);
    }
    el.classList.toggle('active', t.id === state.activeId);
    el.classList.toggle('sleeping', !!t.sleeping);
    el.setAttribute('aria-selected', String(t.id === state.activeId));
    el.title = (t.url ? `${t.title}\n${t.url}` : t.title) + (t.sleeping ? '\n(sleeping — saving memory)' : '');

    const title = el.querySelector('.title');
    if (title.textContent !== t.title) title.textContent = t.title;

    const fav = el.querySelector('.favicon');
    const favKey = t.loading ? 'loading' : t.favicon || (t.internal ? 'brand' : 'globe');
    if (fav.dataset.key !== favKey) {
      fav.dataset.key = favKey;
      fav.textContent = '';
      if (t.loading) fav.innerHTML = '<span class="spinner"></span>';
      else if (t.favicon) {
        const img = new Image();
        img.src = t.favicon;
        img.onerror = () => { fav.innerHTML = ICON.globe; };
        fav.appendChild(img);
      } else fav.innerHTML = t.internal ? ICON.brand : ICON.globe;
    }

    const audio = el.querySelector('.audio');
    const audioKey = t.muted ? 'muted' : t.audible ? 'on' : '';
    if (audio.dataset.key !== audioKey) {
      audio.dataset.key = audioKey;
      audio.innerHTML = t.muted ? ICON.muted : t.audible ? ICON.audio : '';
      audio.style.display = audioKey ? '' : 'none';
    }
    return el;
  }

  function renderTabs() {
    const seen = new Set();
    state.tabs.forEach((t, i) => {
      const el = tabEl(t);
      seen.add(t.id);
      if (els.tabs.children[i] !== el) els.tabs.insertBefore(el, els.tabs.children[i] || null);
    });
    for (const [id, el] of tabEls) {
      if (!seen.has(id)) { el.remove(); tabEls.delete(id); }
    }
    fitTabs();
  }

  function fitTabs() {
    const strip = $('tabstrip');
    const reserved = 130 + (platform === 'darwin' ? 82 : 0) + (platform === 'win32' ? 146 : 0) + (isPrivate ? 90 : 0);
    const per = (strip.clientWidth - reserved) / Math.max(1, state.tabs.length);
    for (const el of tabEls.values()) el.classList.toggle('narrow', per < 80);
  }
  window.addEventListener('resize', fitTabs);

  // drag to reorder
  let dragId = null;
  function wireDrag(el) {
    el.addEventListener('dragstart', (e) => {
      dragId = Number(el.dataset.id);
      el.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
    });
    el.addEventListener('dragend', () => {
      dragId = null;
      el.classList.remove('dragging');
      clearDrop();
    });
    el.addEventListener('dragover', (e) => {
      if (dragId === null) return;
      e.preventDefault();
      clearDrop();
      const r = el.getBoundingClientRect();
      el.classList.add(e.clientX < r.left + r.width / 2 ? 'drop-before' : 'drop-after');
    });
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      if (dragId === null) return;
      const r = el.getBoundingClientRect();
      const ids = state.tabs.map((t) => t.id).filter((id) => id !== dragId);
      let to = ids.indexOf(Number(el.dataset.id));
      if (e.clientX >= r.left + r.width / 2) to += 1;
      cv.send('tab:move', dragId, to);
      clearDrop();
    });
  }
  function clearDrop() {
    for (const el of tabEls.values()) el.classList.remove('drop-before', 'drop-after');
  }

  // ------------------------------------------------------------- toolbar
  // Shows the address with the site's host emphasised, like most browsers.
  function renderUrlDisplay(url) {
    els.urlDisplay.textContent = '';
    let u;
    try { u = new URL(url); } catch { /* not a URL */ }
    if (!u || !/^https?:$/.test(u.protocol)) {
      els.omnibox.classList.remove('pretty');
      return;
    }
    const prefix = u.protocol === 'http:' ? 'http://' : '';
    const rest = url.slice(url.indexOf(u.host) + u.host.length);
    const host = document.createElement('span');
    host.className = 'host';
    host.textContent = u.host;
    els.urlDisplay.append(prefix, host, rest === '/' ? '' : rest);
    els.omnibox.classList.add('pretty');
  }

  function renderToolbar() {
    const t = state.tabs.find((x) => x.id === state.activeId);
    if (!t) return;
    els.back.disabled = !t.canGoBack;
    els.forward.disabled = !t.canGoForward;
    els.reload.classList.toggle('loading', t.loading);
    els.reload.title = t.loading ? 'Stop loading' : 'Reload';
    els.star.classList.toggle('on', t.bookmarked);
    els.star.title = t.bookmarked ? 'Remove bookmark' : 'Bookmark this page';
    els.star.hidden = !t.url || t.internal;
    els.zoom.hidden = t.zoom === 100;
    els.zoom.textContent = `${t.zoom}%`;
    els.crash.hidden = !t.crashed;
    els.devBadge.hidden = !t.devMode;
    if (els.actions && !isPrivate) els.actions.setAttribute('tab', String(t.id));

    let kind = 'search';
    if (t.internal && t.url) kind = 'internal';
    else if (t.secure) kind = 'secure';
    else if (t.url && /^http:/.test(t.url)) kind = 'insecure';
    els.siteIcon.dataset.kind = kind;
    els.siteIcon.title = { secure: 'Connection is secure', insecure: 'Connection is not secure', internal: 'Cove page', search: '' }[kind];

    if (!editing && els.address.value !== t.url) els.address.value = t.url;
    if (!editing) renderUrlDisplay(t.url);
  }

  cv.on('tabs:state', (s) => {
    const switched = s.activeId !== state.activeId;
    state = s;
    if (switched) editing = false;
    renderTabs();
    renderToolbar();
  });

  els.address.addEventListener('focus', () => requestAnimationFrame(() => els.address.select()));
  els.address.addEventListener('input', () => { editing = true; });
  els.address.addEventListener('blur', () => { editing = false; renderToolbar(); });
  els.address.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      editing = false;
      renderToolbar();
      els.address.select();
    }
  });
  els.omnibox.addEventListener('submit', (e) => {
    e.preventDefault();
    const value = els.address.value.trim();
    if (!value) return;
    editing = false;
    cv.send('nav:go', value);
    els.address.blur();
  });

  $('new-tab').addEventListener('click', () => cv.send('tab:new'));
  $('tabstrip').addEventListener('dblclick', (e) => { if (e.target.id === 'tabs') cv.send('tab:new'); });
  els.back.addEventListener('click', () => cv.send('nav:back'));
  els.forward.addEventListener('click', () => cv.send('nav:forward'));
  els.reload.addEventListener('click', (e) => {
    cv.send(els.reload.classList.contains('loading') ? 'nav:stop' : 'nav:reload', e.shiftKey);
  });
  $('home').addEventListener('click', () => cv.send('nav:home'));
  els.star.addEventListener('click', () => cv.send('bookmark:toggle'));
  $('menu').addEventListener('click', () => cv.send('menu:main'));
  $('extensions').addEventListener('click', () => cv.send('menu:extensions'));
  $('devhub').addEventListener('click', () => cv.send('devhub:toggle'));
  els.devBadge.addEventListener('mousedown', (e) => e.preventDefault());
  els.devBadge.addEventListener('click', () => cv.send('devhub:tests'));
  els.siteIcon.addEventListener('mousedown', (e) => { e.preventDefault(); cv.send('site:menu'); });
  cv.on('devhub:state', ({ open }) => $('devhub').classList.toggle('on', open));
  cv.on('ui:prefs', (p) => document.body.classList.toggle('reduce-motion', !!p.reduceMotion));
  els.downloads.addEventListener('click', () => { els.downloads.classList.remove('done'); cv.send('menu:downloads'); });
  $('crash-reload').addEventListener('click', () => cv.send('nav:reload'));

  cv.on('ui:focus-address', () => {
    els.address.focus();
    els.address.select();
  });
  cv.on('ui:fullscreen', (on) => document.body.classList.toggle('fullscreen', on));

  // ------------------------------------------------------- bookmarks bar
  const COLORS = ['#e8590c', '#2563eb', '#059669', '#7c3aed', '#dc2626', '#d97706', '#0891b2', '#db2777'];
  cv.on('bookmarks:state', ({ bookmarks, show }) => {
    const bar = els.bookmarksBar;
    bar.textContent = '';
    bar.hidden = !show || !bookmarks.length;
    for (const b of bookmarks) {
      const btn = document.createElement('button');
      btn.className = 'bm';
      btn.title = `${b.title}\n${b.url}`;
      let host = '';
      try { host = new URL(b.url).hostname.replace(/^www\./, ''); } catch { /* ignore */ }
      const letter = document.createElement('span');
      letter.className = 'letter';
      letter.textContent = (b.title || host || '?').trim().charAt(0).toUpperCase();
      letter.style.background = COLORS[[...host].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
      if (b.favicon) {
        const img = new Image();
        img.src = b.favicon;
        img.onerror = () => img.replaceWith(letter);
        btn.append(img);
      } else btn.append(letter);
      const t = document.createElement('span');
      t.className = 't';
      t.textContent = b.title || host;
      btn.append(t);
      btn.addEventListener('click', (e) => cv.send('bookmark:open', b.url, e.ctrlKey || e.metaKey));
      btn.addEventListener('auxclick', (e) => { if (e.button === 1) cv.send('bookmark:open', b.url, true); });
      btn.addEventListener('contextmenu', (e) => { e.preventDefault(); cv.send('bookmark:menu', b.url); });
      bar.append(btn);
    }
  });

  // ----------------------------------------------------------- downloads
  let knownDone = new Set();
  let firstDownloads = true;
  cv.on('downloads:state', (list) => {
    const active = list.filter((d) => d.state === 'progressing' || d.state === 'paused');
    if (active.length) {
      const rec = active.reduce((s, d) => s + d.received, 0);
      const tot = active.reduce((s, d) => s + (d.total || 0), 0);
      els.dlRing.hidden = false;
      els.dlRing.style.setProperty('--p', tot > 0 ? Math.min(1, rec / tot) : 0.15);
    } else {
      els.dlRing.hidden = true;
    }
    const done = list.filter((d) => d.state === 'completed').map((d) => d.id);
    if (!firstDownloads && done.some((id) => !knownDone.has(id))) els.downloads.classList.add('done');
    knownDone = new Set(done);
    firstDownloads = false;
  });

  // ---------------------------------------------------------- find in page
  function openFind() {
    els.findbar.hidden = false;
    els.findInput.focus();
    els.findInput.select();
    if (els.findInput.value) cv.send('find:query', els.findInput.value, { findNext: false });
  }
  function closeFind() {
    els.findbar.hidden = true;
    els.findCount.textContent = '';
    els.findBox.classList.remove('none');
    cv.send('find:stop');
  }
  cv.on('find:open', openFind);
  cv.on('find:result', (r) => {
    els.findCount.textContent = els.findInput.value ? `${r.activeMatchOrdinal || 0} of ${r.matches || 0}` : '';
    els.findBox.classList.toggle('none', !!els.findInput.value && r.matches === 0);
  });
  els.findInput.addEventListener('input', () => cv.send('find:query', els.findInput.value, { findNext: false }));
  els.findInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') cv.send('find:query', els.findInput.value, { forward: !e.shiftKey, findNext: true });
    else if (e.key === 'Escape') closeFind();
  });
  $('find-next').addEventListener('click', () => cv.send('find:query', els.findInput.value, { forward: true, findNext: true }));
  $('find-prev').addEventListener('click', () => cv.send('find:query', els.findInput.value, { forward: false, findNext: true }));
  $('find-close').addEventListener('click', closeFind);

  // Tell main how tall the chrome is so it can place the page below it.
  const chrome = $('chrome');
  const reportHeight = () => {
    const h = chrome.getBoundingClientRect().height;
    document.body.style.setProperty('--chrome-h', `${h}px`);
    cv.send('ui:chrome-height', h);
  };
  new ResizeObserver(reportHeight).observe(chrome);
  reportHeight();
  cv.send('ui:ready');
})();
