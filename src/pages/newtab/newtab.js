(async () => {
  const $ = (id) => document.getElementById(id);
  const COLORS = ['#e8590c', '#2563eb', '#059669', '#7c3aed', '#dc2626', '#d97706', '#0891b2', '#db2777'];
  const X = '<svg class="i" viewBox="0 0 20 20"><path d="m6 6 8 8M14 6l-8 8"/></svg>';

  let cfg = { engine: { name: 'Google', url: 'https://www.google.com/search?q=%s' }, bookmarks: [], apps: [] };
  try { cfg = await (await fetch('/api/newtab')).json(); } catch { /* offline fallback */ }

  if (cfg.isPrivate) {
    document.body.classList.add('private');
    $('private-note').hidden = false;
    $('apps-sub').textContent = 'Tools open in a new private tab';
  }

  // ------------------------------------------------------------- search
  const q = $('q');
  q.placeholder = `Search with ${cfg.engine.name} or enter an address`;
  $('engine').textContent = cfg.engine.name;
  $('search').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = q.value.trim();
    if (!text) return;
    const looksUrl = /^https?:\/\//i.test(text) || (!/\s/.test(text) && /^[^\s/]+\.[a-z]{2,63}([/:?#].*)?$/i.test(text));
    location.href = looksUrl ? (/^https?:/i.test(text) ? text : `https://${text}`) : cfg.engine.url.replace('%s', encodeURIComponent(text));
  });

  // --------------------------------------------------------------- apps
  const appsRoot = $('apps');
  for (const app of cfg.apps) {
    const a = document.createElement('a');
    a.className = 'app';
    a.href = app.url;
    a.target = '_blank'; // opens in a new tab next to this one
    a.dataset.category = app.category;
    a.title = `${app.name}\n${app.description}`;
    const tile = document.createElement('span');
    tile.className = 'tile';
    tile.style.background = `linear-gradient(135deg, ${app.color[0]}, ${app.color[1]})`;
    tile.innerHTML = `<svg class="i" viewBox="0 0 20 20">${app.icon}</svg>`; // trusted: from our own app catalogue
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = app.name;
    a.append(tile, name);
    appsRoot.append(a);
  }

  const cats = ['All', ...new Set(cfg.apps.map((a) => a.category))];
  for (const cat of cats) {
    const b = document.createElement('button');
    b.textContent = cat;
    b.className = cat === 'All' ? 'on' : '';
    b.addEventListener('click', () => {
      $('filters').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      appsRoot.querySelectorAll('.app').forEach((el) => el.classList.toggle('hidden', cat !== 'All' && el.dataset.category !== cat));
    });
    $('filters').append(b);
  }

  // ---------------------------------------------------------- bookmarks
  const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
  const color = (s) => COLORS[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
  const letterIcon = (label, host) => {
    const l = document.createElement('span');
    l.className = 'letter';
    l.style.background = color(host);
    l.textContent = (label || host).trim().charAt(0).toUpperCase() || '•';
    return l;
  };

  function renderBookmarks() {
    const list = cfg.bookmarks.slice(-16).reverse();
    $('bookmarks-section').hidden = !list.length;
    const root = $('tiles');
    root.textContent = '';
    for (const b of list) {
      const a = document.createElement('a');
      a.className = 'tile-bm';
      a.href = b.url;
      a.title = `${b.title}\n${b.url}`;
      const host = hostOf(b.url);
      const ic = document.createElement('span');
      ic.className = 'ic';
      if (b.favicon) {
        const img = new Image();
        img.src = b.favicon;
        img.alt = '';
        img.onerror = () => img.replaceWith(letterIcon(b.title, host));
        ic.append(img);
      } else ic.append(letterIcon(b.title, host));
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = b.title || host;
      const rm = document.createElement('button');
      rm.className = 'rm';
      rm.title = 'Remove bookmark';
      rm.innerHTML = X;
      rm.addEventListener('click', async (e) => {
        e.preventDefault();
        await fetch(`/api/bookmarks/remove?url=${encodeURIComponent(b.url)}`, { method: 'POST' });
        cfg.bookmarks = cfg.bookmarks.filter((x) => x.url !== b.url);
        renderBookmarks();
      });
      a.append(ic, name, rm);
      root.append(a);
    }
  }
  renderBookmarks();
})();
