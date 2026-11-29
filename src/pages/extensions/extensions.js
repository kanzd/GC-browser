(() => {
  const list = document.getElementById('list');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const PUZZLE = '<svg class="i" viewBox="0 0 20 20"><path d="M8 3.5h1.2a1.6 1.6 0 0 1 3.2 0h2.1v3.3a1.6 1.6 0 0 1 0 3.2v3.5h-3.3a1.6 1.6 0 0 0-3.2 0H4.5V10a1.6 1.6 0 0 0 0-3.2V3.5z"/></svg>';

  async function load() {
    const { extensions, isPrivate, webStore } = await (await fetch('/api/extensions')).json();
    document.getElementById('store').href = webStore;
    if (isPrivate) document.body.classList.add('private');
    list.textContent = '';
    if (!extensions.length) {
      const empty = el('div', 'empty');
      empty.style.gridColumn = '1 / -1';
      empty.innerHTML = PUZZLE;
      empty.append(el('div', null, isPrivate ? 'Extensions are turned off in private windows.' : 'No extensions installed yet.'));
      list.append(empty);
      return;
    }
    for (const x of extensions) {
      const card = el('div', 'card ext');
      const top = el('div', 'top');
      const img = new Image();
      img.alt = '';
      img.src = `/api/extension-icon?id=${encodeURIComponent(x.id)}`;
      img.onerror = () => { const ph = el('div', 'ph'); ph.innerHTML = PUZZLE; img.replaceWith(ph); };
      const info = el('div');
      const h = el('h3', null, x.name);
      if (x.manifestVersion === 2) h.append(el('span', 'mv', 'MV2'));
      if (x.local) h.append(el('span', 'mv', 'local'));
      info.append(h, el('span', 'ver', `Version ${x.version}`), el('p', null, x.description));
      top.append(img, info);
      const actions = el('div', 'actions');
      actions.append(el('span', 'id', x.id));
      if (x.optionsUrl) {
        const opt = el('button', 'btn secondary', 'Options');
        opt.addEventListener('click', () => fetch(`/api/open?url=${encodeURIComponent(x.optionsUrl)}`, { method: 'POST' }));
        actions.append(opt);
      }
      const rm = el('button', 'btn danger', 'Remove');
      rm.addEventListener('click', async () => {
        if (!confirm(`Remove "${x.name}"?`)) return;
        await fetch(`/api/extensions/remove?id=${encodeURIComponent(x.id)}`, { method: 'POST' });
        load();
      });
      actions.append(rm);
      card.append(top, actions);
      list.append(card);
    }
  }
  const msg = document.getElementById('install-msg');
  for (const [btn, route] of [['install-file', 'install-file'], ['load-unpacked', 'load-unpacked']]) {
    document.getElementById(btn).addEventListener('click', async () => {
      const r = await (await fetch(`/api/extensions/${route}`, { method: 'POST' })).json();
      if (!r.ok) { msg.hidden = false; msg.textContent = r.error; msg.style.color = 'var(--danger)'; return; }
      if (r.installed) { msg.hidden = false; msg.style.color = ''; msg.textContent = `Installed ${r.installed.name} ${r.installed.version} (Manifest V${r.installed.manifestVersion}).`; }
      load();
    });
  }
  load();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
})();
