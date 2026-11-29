(() => {
  const list = document.getElementById('list');
  const q = document.getElementById('q');
  const COLORS = ['#e8590c', '#2563eb', '#059669', '#7c3aed', '#dc2626', '#d97706', '#0891b2', '#db2777'];
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  function dayLabel(d) {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const that = new Date(d); that.setHours(0, 0, 0, 0);
    const diff = Math.round((today - that) / 86400000);
    const full = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    return diff === 0 ? `Today — ${full}` : diff === 1 ? `Yesterday — ${full}` : full;
  }

  async function load() {
    const items = await (await fetch(`/api/history?q=${encodeURIComponent(q.value)}`)).json();
    list.textContent = '';
    if (!items.length) {
      const p = el('div', 'empty');
      p.innerHTML = '<svg class="i" viewBox="0 0 20 20"><circle cx="10" cy="10" r="6.8"/><path d="M10 6.2V10l2.6 1.6"/></svg>';
      p.append(el('div', null, q.value ? 'No pages match your search.' : 'Pages you visit will appear here.'));
      list.append(p);
      return;
    }
    let day = null;
    let group = null;
    for (const h of items) {
      const d = new Date(h.time);
      const label = dayLabel(d);
      if (label !== day) {
        day = label;
        group = el('div', 'card group');
        list.append(el('div', 'section-title', label), group);
      }
      const row = el('div', 'row');
      const hs = host(h.url);
      const fav = el('span', 'fav', (h.title || hs || '?').trim().charAt(0).toUpperCase());
      fav.style.background = COLORS[[...hs].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
      const a = el('a');
      a.href = h.url;
      a.title = h.url;
      a.append(el('span', 't', h.title || h.url), el('span', 'h', hs));
      const del = el('button', 'icon-btn');
      del.title = 'Remove from history';
      del.innerHTML = '<svg class="i" viewBox="0 0 20 20"><path d="m6 6 8 8M14 6l-8 8"/></svg>';
      del.addEventListener('click', async () => {
        await fetch(`/api/history/delete?time=${h.time}`, { method: 'POST' });
        row.remove();
      });
      row.append(el('span', 'time', d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })), fav, a, del);
      group.append(row);
    }
  }

  let timer;
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 150); });
  document.getElementById('clear').addEventListener('click', async () => {
    if (!confirm('Clear all browsing history?')) return;
    await fetch('/api/history/clear', { method: 'POST' });
    load();
  });
  load();
})();
