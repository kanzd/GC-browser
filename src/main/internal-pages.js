// Serves cove:// pages from src/pages and a small JSON API for them.
// API routes live under each page's own origin (/api/...), so pages call them
// same-origin. Mutating routes are POST-only and require a per-run secret token:
// it is written into our pages' HTML (a <meta> tag other sites can't read) and
// sent back as the x-cv-token header, which cross-site requests can't set.
// (Chromium sends no Origin header for same-origin custom-scheme requests.)
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { net } = require('electron');
const { pathToFileURL } = require('url');
const { SCHEME, PAGES_DIR, PAGE_HOSTS } = require('./constants');

const TOKEN = crypto.randomBytes(24).toString('hex');
const HEAD_INJECT = `<meta name="cv-token" content="${TOKEN}"><script src="/__cv/api.js"></script>`;
// Adds the token header to our pages' own API POSTs.
const API_JS = `(() => {
  const token = document.querySelector('meta[name="cv-token"]')?.content;
  if (!token) return;
  const orig = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (url.origin === location.origin && url.pathname.startsWith('/api/') && (init.method || 'GET').toUpperCase() !== 'GET') {
      init = { ...init, headers: { ...(init.headers || {}), 'x-cv-token': token } };
    }
    return orig(input, init);
  };
})();`;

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
    if (req.headers.get('x-cv-token') !== TOKEN) return json({ error: 'forbidden' }, 403);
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
      case 'devices-run':
        try { return json(await hooks.devices.start(q.get('url'), { devices: String(q.get('devices') || '').split(',').filter(Boolean), signedIn: q.get('signed') !== '0', isPrivate })); } catch (err) { return json({ error: err.message }); }
      case 'devices-review':
        try { return json(hooks.devices.review(q.get('id'))); } catch (err) { return json({ error: err.message }); }
      case 'devices-review-cancel': hooks.devices.cancelReview(q.get('id')); return json({ ok: true });
      case 'open-settings': hooks.openSettings(q.get('hash')); return json({ ok: true });
      case 'test-baseline': return json({ ok: hooks.testlab.acceptBaseline(q.get('run'), q.get('test')) }, 200);
      case 'test-download':
        try { return json({ ok: true, path: await hooks.testlab.downloadReport(q.get('id')) }); } catch (err) { return json({ ok: false, error: err.message }); }
      case 'relaunch': hooks.relaunch(); return json({ ok: true });
      case 'site-compat': hooks.setSiteCompat(q.get('host'), q.get('id')); return json(hooks.siteCompat());
      case 'cert-allow': hooks.allowCertificate(q.get('url')); return json({ ok: true });
      case 'extensions/install-file':
      case 'extensions/load-unpacked':
        try {
          const r = route.endsWith('install-file') ? await hooks.installExtensionFile() : await hooks.loadUnpackedExtension();
          return json({ ok: true, installed: r });
        } catch (err) { return json({ ok: false, error: err.message }); }
      case 'ai-config': {
        let body = {};
        try { body = JSON.parse(await req.text()); } catch { /* empty */ }
        return json(hooks.ai.setConfig(body));
      }
      case 'ai-test':
        try { return json(await hooks.ai.test()); } catch (err) { return json({ ok: false, error: err.message }); }
      case 'ai-models':
        try { return json({ ok: true, models: await hooks.ai.listModels() }); } catch (err) { return json({ ok: false, error: err.message }); }
      default: return json({ error: 'not found' }, 404);
    }
  }

  switch (route) {
    case 'newtab':
      return json({ brandUrl: hooks.brandUrl, engine: hooks.engine(), bookmarks: store.get('bookmarks'), apps: hooks.apps(), isPrivate });
    case 'settings':
      return json({
        settings: store.settings(), engines: hooks.engines, about: hooks.about(), isPrivate,
        performance: hooks.performance(), compat: hooks.siteCompat(), ai: hooks.ai.publicConfig(),
      });
    case 'extensions':
      return json({ extensions: hooks.listExtensions(), isPrivate, webStore: hooks.webStoreUrl });
    case 'devices-profiles': return json(hooks.devices.profiles());
    case 'devices-run': { const r = hooks.devices.get(q.get('id')); return r ? json(r) : json({ error: 'not found' }, 404); }
    case 'devices-file': {
      const file = hooks.devices.file(q.get('id'), q.get('f'));
      return file ? net.fetch(pathToFileURL(file).toString()) : new Response('', { status: 404 });
    }
    case 'test-run': {
      const r = hooks.testlab.readRun(q.get('id'));
      return r ? json(r) : json({ error: 'not found' }, 404);
    }
    case 'test-file': {
      const file = hooks.testlab.runFile(q.get('run'), q.get('f'));
      return file ? net.fetch(pathToFileURL(file).toString()) : new Response('', { status: 404 });
    }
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
    if (u.pathname === '/__cv/api.js') return new Response(API_JS, { headers: { 'content-type': 'text/javascript', 'cache-control': 'no-store' } });
    let rel = decodeURIComponent(u.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const base = path.join(PAGES_DIR, u.host);
    const file = path.normalize(path.join(base, rel));
    if (!file.startsWith(base + path.sep) || !fs.existsSync(file)) return new Response('Not found', { status: 404 });
    if (file.endsWith('.html')) {
      const html = fs.readFileSync(file, 'utf8').replace(/<head>/i, `<head>${HEAD_INJECT}`);
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
    }
    return net.fetch(pathToFileURL(file).toString());
  });
}

module.exports = { registerProtocol };
