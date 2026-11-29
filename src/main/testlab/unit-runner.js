// Unit test runner. Model-written test code runs here, so it is contained:
//  - a fresh in-memory session (no cookies, storage or logins from your browsing)
//  - once the app page has loaded, every request to another origin is blocked
//  - no popups, no navigation away from the app's origin
// Test files are imported as ES modules at the app's origin, so they can import
// the app's modules (e.g. from a Vite dev server) and use classic-script globals.
const { BrowserWindow, session } = require('electron');
const { HARNESS, prepareForBrowser } = require('./harness');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, msg) => Promise.race([p, sleep(ms).then(() => { throw new Error(msg); })]);

async function runUnitFiles(files, { origin, pageUrl, runId, signal, onFile = () => {} }) {
  const ses = session.fromPartition(`testlab-unit-${runId}`);
  let locked = false;
  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (d, cb) => {
    let o = null;
    try { o = new URL(d.url).origin; } catch { /* data:, blob: */ }
    if (!/^(https?|wss?):/.test(d.url) || o === origin) return cb({});
    if (!locked && d.method === 'GET' && ['script', 'stylesheet', 'font', 'image', 'media'].includes(d.resourceType)) return cb({});
    cb({ cancel: true });
  });
  const win = new BrowserWindow({
    show: false, width: 1024, height: 768,
    webPreferences: { offscreen: true, session: ses, sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.setAudioMuted(true);
  wc.on('will-navigate', (e, url) => { try { if (new URL(url).origin !== origin) e.preventDefault(); } catch { e.preventDefault(); } });
  const out = [];
  try {
    await win.loadURL('about:blank');
    wc.debugger.attach('1.3');
    await wc.debugger.sendCommand('Page.enable');
    await wc.debugger.sendCommand('Page.setBypassCSP', { enabled: true }); // allow blob: test modules on CSP-protected apps
    try { await withTimeout(wc.loadURL(pageUrl || `${origin}/`), 20000, 'timeout'); } catch { /* a broken page still gives us the origin */ }
    await sleep(800);
    locked = true;

    for (const file of files) {
      const started = Date.now();
      const res = { id: file.id, name: file.name, source: file.source, status: 'passed', results: [] };
      if (signal?.aborted) { res.status = 'cancelled'; out.push(res); continue; }
      try {
        const { code, bare } = prepareForBrowser(file.code, { origin, sourceUrl: file.sourceUrl });
        if (bare.length) throw new Error(`Imports ${bare.map((b) => `"${b}"`).join(', ')} can't load in the browser runner. Export the tests and run them with Vitest instead.`);
        await wc.executeJavaScript(HARNESS);
        await wc.executeJavaScript('window.__cvUnit.reset(); true');
        const r = await withTimeout(wc.executeJavaScript(`(async () => {
          const url = URL.createObjectURL(new Blob([${JSON.stringify(code)}], { type: 'text/javascript' }));
          try { await import(url); } catch (e) { return { loadError: (e && e.message) || String(e) }; } finally { URL.revokeObjectURL(url); }
          return { results: await window.__cvUnit.run() };
        })()`), 60000, 'The test file took longer than 60 s');
        if (r.loadError) throw new Error(`Couldn't load the test file: ${r.loadError}`);
        res.results = r.results;
        if (!res.results.length) throw new Error('The file defines no tests');
        if (res.results.some((t) => t.status === 'failed')) res.status = 'failed';
      } catch (e) {
        res.status = 'error';
        res.error = e.message.slice(0, 600);
      }
      res.ms = Date.now() - started;
      out.push(res);
      onFile(res);
    }
  } finally {
    if (!win.isDestroyed()) win.destroy();
    ses.webRequest.onBeforeRequest(null);
    ses.clearStorageData().catch(() => {});
  }
  return out;
}

module.exports = { runUnitFiles };
