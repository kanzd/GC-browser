// Serves convertium:// pages from src/pages and a small JSON API for them.
// API routes live under each page's own origin (/api/...), so pages call them
// same-origin. Mutating routes are POST-only and require a convertium:// Origin,
// so web content can never trigger them.
const path = require('path');
const fs = require('fs');
const { net } = require('electron');
const { pathToFileURL } = require('url');
const { SCHEME, PAGES_DIR, PAGE_HOSTS } = require('./constants');

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

async function handleApi(req, u, isPrivate, hooks) {
  const { store } = hooks;
  const route = u.pathname.replace(/^\/api\//, '');
  const q = u.searchParams;

  if (req.method === 'POST') {
    const origin = req.headers.get('origin') || '';
    if (!origin.startsWith(`${SCHEME}://`)) return json({ error: 'forbidden' }, 403);
    switch (route) {
      case 'history/clear': store.clearHistory(); return json({ ok: true });
      case 'history/delete': {
        const time = Number(q.get('time'));
        store.set('history', store.get('history').filter((h) => h.time !== time));
        return json({ ok: true });
      }
      case 'bookmarks/remove': store.removeBookmark(q.get('url')); return json({ ok: true });
      case 'settings': return json({ ok: store.setSetting(q.get('key'), q.get('value')) });
      case 'clear-data': return json({ ok: await hooks.clearData(q.get('scope') === 'all') });
      case 'default-browser': return json({ ok: hooks.makeDefault() });
      case 'extensions/remove': await hooks.removeExtension(q.get('id')); return json({ ok: true });
      case 'open': hooks.openUrl(q.get('url')); return json({ ok: true });
      case 'apps/open': return json({ ok: hooks.openApp(q.get('id')) });
      default: return json({ error: 'not found' }, 404);
    }
  }

  switch (route) {
    case 'newtab':
      return json({ brandUrl: hooks.brandUrl, engine: hooks.engine(), bookmarks: store.get('bookmarks'), apps: hooks.apps(), isPrivate });
    case 'settings':
      return json({ settings: store.settings(), engines: hooks.engines, about: hooks.about(), isPrivate });
    case 'extensions':
      return json({ extensions: hooks.listExtensions(), isPrivate, webStore: hooks.webStoreUrl });
    case 'extension-icon': {
      const file = hooks.extensionIcon(q.get('id'));
      return file ? net.fetch(pathToFileURL(file).toString()) : new Response('', { status: 404 });
    }
    case 'history': {
      const needle = (q.get('q') || '').toLowerCase();
      const all = store.get('history');
      const out = [];
      for (let i = all.length - 1; i >= 0 && out.length < 800; i--) {
        const h = all[i];
        if (!needle || h.url.toLowerCase().includes(needle) || (h.title || '').toLowerCase().includes(needle)) out.push(h);
      }
      return json(out);
    }
    default:
      return json({ error: 'not found' }, 404);
  }
}

function registerProtocol(ses, isPrivate, hooks) {
  ses.protocol.handle(SCHEME, async (req) => {
    const u = new URL(req.url);
    if (!PAGE_HOSTS.has(u.host)) return new Response('Not found', { status: 404 });
    if (u.pathname.startsWith('/api/')) return handleApi(req, u, isPrivate, hooks);
    let rel = decodeURIComponent(u.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const base = path.join(PAGES_DIR, u.host);
    const file = path.normalize(path.join(base, rel));
    if (!file.startsWith(base + path.sep) || !fs.existsSync(file)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}

module.exports = { registerProtocol };
