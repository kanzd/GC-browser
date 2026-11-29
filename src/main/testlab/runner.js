// Regression runner: executes declarative test steps in a hidden window with
// real mouse/keyboard input, waits for the network to settle between steps,
// polls assertions, and records responses, console errors and screenshots.
// No model-written code runs here: only the fixed step vocabulary below.
const { BrowserWindow, session, nativeImage } = require('electron');
const { RESOLVER, describeTarget } = require('./selectors');

const WORLD = 1771; // isolated world for the resolver
const VIEW = { width: 1280, height: 800 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isMac = process.platform === 'darwin';
class StepError extends Error {}

const NOISE = /favicon\.ico|\/__webpack_hmr|\/@vite\/client|hot-update|sockjs-node/i;

function urlMatches(actual, pattern, origin) {
  let u;
  try { u = new URL(actual); } catch { return false; }
  if (/^https?:\/\//.test(pattern)) return actual === pattern || actual.startsWith(pattern.replace(/\*.*$/, ''));
  const path = u.origin === origin ? u.pathname + u.search : actual;
  if (pattern.includes('*')) {
    const re = new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
    return re.test(path) || re.test(u.pathname);
  }
  return path === pattern || u.pathname === pattern || u.pathname === pattern.replace(/\/$/, '') || path.startsWith(`${pattern}?`);
}
const statusMatches = (status, want) => (want === undefined ? status < 400
  : typeof want === 'string' ? String(status)[0] === want[0] : status === want);

function stepLabel(s) {
  switch (s.action) {
    case 'goto': return `Open ${s.url}`;
    case 'click': return `Click ${describeTarget(s.target)}`;
    case 'fill': return `Type ${/\{\{secret:/.test(s.value) ? '••••••' : `"${s.value}"`} into ${describeTarget(s.target)}`;
    case 'select': return `Choose "${s.value}" in ${describeTarget(s.target)}`;
    case 'check': return `Check ${describeTarget(s.target)}`;
    case 'uncheck': return `Uncheck ${describeTarget(s.target)}`;
    case 'press': return `Press ${s.key}`;
    case 'wait': return `Wait ${s.ms} ms`;
    case 'expectText': return `Expect text "${s.text}"`;
    case 'expectNotText': return `Expect no text "${s.text}"`;
    case 'expectVisible': return `Expect ${describeTarget(s.target)} visible`;
    case 'expectHidden': return `Expect ${describeTarget(s.target)} hidden`;
    case 'expectUrl': return `Expect URL ${s.url}`;
    case 'expectTitle': return `Expect title "${s.text}"`;
    case 'expectCount': return `Expect ${s.count} × ${describeTarget(s.target)}`;
    case 'expectResponse': return `Expect ${s.method || 'any'} ${s.url} → ${s.status ?? '2xx/3xx'}`;
    case 'expectNoConsoleErrors': return 'Expect no console errors';
    case 'expectNoFailedRequests': return 'Expect no failed requests';
    default: return s.action;
  }
}

// Pixel comparison against a baseline screenshot. Both images come from the same
// renderer, so identical pages compare exactly; a pixel counts as changed when its
// RGB channels differ by more than 20 in total (enough to catch a white card on a
// near-white page), and a screen counts as changed at 0.1% of its pixels.
const PIXEL_THRESHOLD = 20;
const CHANGED_PCT = 0.1;
function visualDiff(baselinePng, current) {
  const base = nativeImage.createFromBuffer(baselinePng);
  const size = base.getSize();
  let cur = current;
  const cs = cur.getSize();
  if (cs.width !== size.width || cs.height !== size.height) cur = cur.resize({ width: size.width, height: size.height });
  const a = base.toBitmap(), b = cur.toBitmap();
  const out = Buffer.alloc(a.length);
  let diff = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    if (d > PIXEL_THRESHOLD) { diff++; out[i] = 50; out[i + 1] = 40; out[i + 2] = 235; out[i + 3] = 255; } else {
      const g = Math.round(255 - (255 - (b[i] * 0.11 + b[i + 1] * 0.59 + b[i + 2] * 0.3)) * 0.25);
      out[i] = out[i + 1] = out[i + 2] = g; out[i + 3] = 255;
    }
  }
  const pct = (diff / (a.length / 4)) * 100;
  const img = nativeImage.createFromBitmap(out, size).resize({ width: 960 });
  return { pct: Math.round(pct * 100) / 100, diffJpeg: img.toJPEG(80) };
}

async function runRegressionTest(test, opts) {
  const { origin, ses, secrets = {}, onStep = () => {}, signal, baselinePng } = opts;
  const started = Date.now();
  const win = new BrowserWindow({
    show: false, ...VIEW, useContentSize: true,
    webPreferences: { offscreen: true, session: ses || session.defaultSession, sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.setAudioMuted(true);
  const responses = [], failedRequests = [], consoleErrors = [];
  const inflight = new Map();
  let lastNet = Date.now();
  const result = { id: test.id, name: test.name, description: test.description, type: test.type, status: 'passed', steps: [], consoleErrors, failedRequests };

  try {
    await win.loadURL('about:blank');
    wc.debugger.attach('1.3');
    const cdp = (m, p) => wc.debugger.sendCommand(m, p);
    wc.debugger.on('message', (_e, method, p) => {
      if (method === 'Network.requestWillBeSent') { inflight.set(p.requestId, { url: p.request.url, method: p.request.method, type: p.type }); lastNet = Date.now(); }
      else if (method === 'Network.responseReceived') { const r = inflight.get(p.requestId); if (r) r.status = p.response.status; }
      else if (method === 'Network.loadingFinished') {
        const r = inflight.get(p.requestId); inflight.delete(p.requestId); lastNet = Date.now();
        if (r && !r.url.startsWith('data:')) {
          responses.push({ method: r.method, url: r.url, status: r.status || 0, type: r.type });
          if ((r.status || 0) >= 500 && !NOISE.test(r.url)) failedRequests.push({ method: r.method, url: r.url, status: r.status });
        }
      } else if (method === 'Network.loadingFailed') {
        const r = inflight.get(p.requestId); inflight.delete(p.requestId); lastNet = Date.now();
        if (r && !p.canceled && !NOISE.test(r.url) && p.errorText !== 'net::ERR_ABORTED') failedRequests.push({ method: r.method, url: r.url, status: 0, error: p.blockedReason ? `blocked: ${p.blockedReason}` : p.errorText });
      } else if (method === 'Runtime.exceptionThrown') {
        consoleErrors.push((p.exceptionDetails.exception?.description || p.exceptionDetails.text || 'Uncaught error').split('\n')[0].slice(0, 300));
      } else if (method === 'Runtime.consoleAPICalled' && (p.type === 'error' || p.type === 'assert')) {
        consoleErrors.push((p.args || []).map((a) => (a.value !== undefined ? String(a.value) : a.description || a.type)).join(' ').split('\n')[0].slice(0, 300));
      } else if (method === 'Log.entryAdded' && p.entry.level === 'error' && p.entry.source !== 'network' && !NOISE.test(p.entry.url || '')) {
        consoleErrors.push(String(p.entry.text).split('\n')[0].slice(0, 300));
      }
    });
    await cdp('Network.enable');
    await cdp('Runtime.enable');
    await cdp('Log.enable');
    wc.focus();

    const ev = async (code, timeout = 4000) => Promise.race([
      wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]),
      sleep(timeout).then(() => { throw new StepError('The page stopped responding'); }),
    ]);
    const settle = async (max = 4000) => {
      const end = Date.now() + max;
      await sleep(120);
      while (Date.now() < end) {
        if (inflight.size === 0 && Date.now() - lastNet > 300 && !wc.isLoading()) return;
        await sleep(80);
      }
    };
    const poll = async (fn, timeout = 5000) => {
      const end = Date.now() + timeout;
      let last;
      do {
        try { last = await fn(); } catch (e) { if (!(e instanceof StepError)) last = undefined; else throw e; }
        if (last) return last;
        await sleep(150);
      } while (Date.now() < end);
      return last;
    };
    const find = async (target, timeout = 5000) => {
      let info = null;
      await poll(async () => { await ev(RESOLVER); info = await ev(`window.__cvFind(${JSON.stringify(target)})`); return info && info.ok && !info.disabled; }, timeout);
      if (!info || !info.ok) throw new StepError(`Couldn't find ${describeTarget(target)}`);
      if (info.disabled) throw new StepError(`${describeTarget(target)} is disabled`);
      return info;
    };
    const click = (x, y) => {
      const p = { x: Math.round(x), y: Math.round(y) };
      wc.sendInputEvent({ type: 'mouseMove', ...p });
      wc.sendInputEvent({ type: 'mouseDown', ...p, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', ...p, button: 'left', clickCount: 1 });
    };
    const key = (k) => {
      wc.sendInputEvent({ type: 'keyDown', keyCode: k });
      if (k === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
      wc.sendInputEvent({ type: 'keyUp', keyCode: k });
    };
    const fillSecret = (v) => String(v).replace(/\{\{secret:([\w.-]+)\}\}/g, (m, name) => {
      if (secrets[name] === undefined) throw new StepError(`The secret "${name}" isn't available on this computer — record that field again`);
      return secrets[name];
    });
    const pageText = async () => String(await ev('window.__cvText ? window.__cvText() : document.body.innerText') || '').replace(/\s+/g, ' ').toLowerCase();
    const norm = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();

    for (let i = 0; i < test.steps.length; i++) {
      const s = test.steps[i];
      const stepStart = Date.now();
      const record = { action: s.action, label: stepLabel(s), status: 'passed' };
      result.steps.push(record);
      if (signal?.aborted) { record.status = 'skipped'; continue; }
      if (result.status === 'failed') { record.status = 'skipped'; continue; }
      try {
        switch (s.action) {
          case 'goto': {
            const url = new URL(s.url, origin).href;
            try { await wc.loadURL(url); } catch (e) {
              if (!/ERR_ABORTED/.test(e.message)) throw new StepError(`Couldn't load ${s.url}: ${e.message.replace(/^.*?(ERR_\w+).*$/, '$1')}`);
            }
            await settle(6000);
            break;
          }
          case 'click': { const r = await find(s.target); click(r.x, r.y); await settle(); break; }
          case 'fill': {
            const r = await find(s.target);
            click(r.x, r.y);
            await sleep(60);
            const selected = await ev('(() => { const el = window.__cvEl; el.focus(); try { el.select(); return true; } catch { return false; } })()');
            if (!selected) { wc.sendInputEvent({ type: 'keyDown', keyCode: 'A', modifiers: [isMac ? 'meta' : 'control'] }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'A', modifiers: [isMac ? 'meta' : 'control'] }); }
            const value = fillSecret(s.value ?? '');
            if (value) await wc.insertText(value); else key('Backspace');
            await settle(2000);
            break;
          }
          case 'select': {
            await find(s.target);
            const ok = await ev(`(() => { const el = window.__cvEl; if (!el.options) return false; const want = ${JSON.stringify(norm(s.value))};
              const opt = [...el.options].find((o) => o.textContent.replace(/\\s+/g, ' ').trim().toLowerCase() === want || o.value.toLowerCase() === want);
              if (!opt) return false; el.value = opt.value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            if (!ok) throw new StepError(`Option "${s.value}" isn't in ${describeTarget(s.target)}`);
            await settle();
            break;
          }
          case 'check': case 'uncheck': {
            const r = await find(s.target);
            if (r.checked !== (s.action === 'check')) { click(r.x, r.y); await settle(); }
            break;
          }
          case 'press': key(s.key); await settle(); break;
          case 'wait': await sleep(s.ms); break;
          case 'expectText': {
            const want = norm(s.text);
            if (!(await poll(async () => (await pageText()).includes(want)))) throw new StepError(`Text "${s.text}" didn't appear`);
            break;
          }
          case 'expectNotText': {
            const want = norm(s.text);
            if (!(await poll(async () => !(await pageText()).includes(want), 3000))) throw new StepError(`Text "${s.text}" is still visible`);
            break;
          }
          case 'expectVisible': await find(s.target); break;
          case 'expectHidden': {
            await ev(RESOLVER);
            if (!(await poll(async () => (await ev(`window.__cvCount(${JSON.stringify(s.target)})`)) === 0, 3000))) throw new StepError(`${describeTarget(s.target)} is still visible`);
            break;
          }
          case 'expectUrl': {
            if (!(await poll(async () => urlMatches(wc.getURL(), s.url, origin), 4000))) throw new StepError(`URL is ${wc.getURL().replace(origin, '')}, expected ${s.url}`);
            break;
          }
          case 'expectTitle': {
            if (!(await poll(async () => norm(wc.getTitle()).includes(norm(s.text)), 3000))) throw new StepError(`Title is "${wc.getTitle()}", expected "${s.text}"`);
            break;
          }
          case 'expectCount': {
            await ev(RESOLVER);
            let n = 0;
            if (!(await poll(async () => { n = await ev(`window.__cvCount(${JSON.stringify(s.target)})`); return n === s.count; }, 4000))) throw new StepError(`Found ${n} × ${describeTarget(s.target)}, expected ${s.count}`);
            break;
          }
          case 'expectResponse': {
            const match = () => responses.some((r) => (!s.method || r.method === s.method) && urlMatches(r.url, s.url, origin) && statusMatches(r.status, s.status));
            if (!(await poll(async () => match(), 4000))) {
              const seen = responses.filter((r) => urlMatches(r.url, s.url, origin));
              throw new StepError(seen.length ? `${s.url} returned ${seen.map((r) => `${r.method} ${r.status}`).join(', ')}` : `No request to ${s.url} was made`);
            }
            break;
          }
          case 'expectNoConsoleErrors':
            await settle();
            if (consoleErrors.length) throw new StepError(`${consoleErrors.length} console error${consoleErrors.length > 1 ? 's' : ''}: ${consoleErrors[0]}`);
            break;
          case 'expectNoFailedRequests':
            await settle();
            if (failedRequests.length) {
              const f = failedRequests[0];
              throw new StepError(`${failedRequests.length} failed request${failedRequests.length > 1 ? 's' : ''}: ${f.method} ${f.url.replace(origin, '')} → ${f.status || f.error}`);
            }
            break;
          default:
            throw new StepError(`Unsupported step "${s.action}"`);
        }
      } catch (e) {
        record.status = 'failed';
        record.message = e instanceof StepError ? e.message : `Runner error: ${e.message}`;
        result.status = 'failed';
        result.failure = { step: i, label: record.label, message: record.message };
      }
      record.ms = Date.now() - stepStart;
      onStep({ index: i, status: record.status });
    }
    if (signal?.aborted && result.status !== 'failed') result.status = 'cancelled';

    // Final (or failure) screenshot, and visual comparison for passing tests.
    await sleep(150);
    const img = await wc.capturePage();
    if (!img.isEmpty()) {
      result.shotJpeg = img.resize({ width: 960 }).toJPEG(80);
      if (result.status === 'passed') {
        result.shotPng = img.toPNG();
        if (baselinePng) {
          const v = visualDiff(baselinePng, img);
          result.visual = { pct: v.pct, changed: v.pct >= CHANGED_PCT };
          if (result.visual.changed) result.diffJpeg = v.diffJpeg;
        }
      }
    }
  } catch (e) {
    result.status = 'failed';
    result.failure = { step: null, label: 'Runner', message: `Runner error: ${e.message}` };
  } finally {
    result.ms = Date.now() - started;
    result.requests = responses.length;
    if (!win.isDestroyed()) win.destroy();
  }
  return result;
}

module.exports = { runRegressionTest, stepLabel, urlMatches };
