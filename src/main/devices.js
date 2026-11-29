// Devices: render one page on several device profiles at once (phone, tablet,
// laptop, desktop), check each layout for common responsive problems, and ask
// AI for fixes, improvements and design suggestions.
//
// Every device renders in its own hidden window with Chromium's device emulation:
// viewport size, pixel density, touch, mobile mode and user agent. The engine is
// always Chromium, so Safari/WebKit-specific rendering quirks are not reproduced.
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, session, nativeImage } = require('electron');
const ai = require('./ai');
const perf = require('./perf');

const CHROME = process.versions.chrome || '130.0.0.0';
const WIN_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36`;
const PROFILES = [
  {
    id: 'iphone', name: 'iPhone 16', platform: 'iOS', kind: 'phone', width: 393, height: 852, dpr: 3, mobile: true, touch: true,
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', uaPlatform: 'iPhone',
  },
  {
    id: 'android', name: 'Pixel 9', platform: 'Android', kind: 'phone', width: 412, height: 923, dpr: 2.625, mobile: true, touch: true,
    ua: `Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Mobile Safari/537.36`, uaPlatform: 'Linux armv8l',
  },
  {
    id: 'ipad', name: 'iPad Air', platform: 'iPadOS', kind: 'tablet', width: 820, height: 1180, dpr: 2, mobile: true, touch: true,
    ua: 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', uaPlatform: 'iPad',
  },
  { id: 'laptop', name: 'Windows laptop', platform: 'Windows', kind: 'laptop', width: 1366, height: 768, dpr: 1, ua: WIN_UA, uaPlatform: 'Win32' },
  {
    id: 'macbook', name: 'MacBook Air', platform: 'macOS', kind: 'laptop', width: 1470, height: 956, dpr: 2,
    ua: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36`, uaPlatform: 'MacIntel',
  },
  { id: 'desktop', name: 'Desktop 1080p', platform: 'Windows', kind: 'desktop', width: 1920, height: 1080, dpr: 1, ua: WIN_UA, uaPlatform: 'Win32' },
];
const DEFAULT_DEVICES = ['iphone', 'android', 'ipad', 'laptop', 'desktop'];
const MAX_FULL_HEIGHT = 9000; // css px captured per device
const MAX_RUNS = 12;
const concurrency = () => (perf.isEfficient() ? 1 : 3); // one device at a time on low-end machines
const WEIGHT = { error: 14, warn: 6, info: 1 };

const runs = new Map(); // id -> run (in memory while the app runs)
const reviews = new Map(); // id -> AbortController
const root = () => path.join(app.getPath('userData'), 'devices');
const newId = () => `${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 6)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------ in-page checks
// Runs in an isolated world after the page settles. Returns plain JSON.
const CHECKS = (deviceWidth) => `(() => {
  const DEVICE_W = ${deviceWidth};
  const vw = innerWidth, vh = innerHeight, de = document.documentElement, body = document.body || de;
  const out = { vw, vh, title: document.title, scrollWidth: Math.max(de.scrollWidth, body.scrollWidth), docHeight: Math.max(de.scrollHeight, body.scrollHeight) };
  const cs = (el) => getComputedStyle(el);
  const visible = (el) => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; const s = cs(el); return s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.05; };
  const rectOf = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) }; };
  const sel = (el) => {
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && parts.length < 3; n = n.parentElement) {
      if (n.id && /^[A-Za-z][\\w-]*$/.test(n.id)) { parts.unshift('#' + n.id); break; }
      let p = n.tagName.toLowerCase();
      const cls = [...n.classList].filter((c) => /^[A-Za-z][\\w-]{1,30}$/.test(c)).slice(0, 2);
      if (cls.length) p += '.' + cls.join('.');
      parts.unshift(p);
      if (n === body) break;
    }
    return parts.join(' > ');
  };
  const snippet = (el) => (el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('alt') || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
  out.viewportMeta = (document.querySelector('meta[name="viewport"]') || {}).content || null;

  // Content wider than the screen. Mobile browsers then zoom the whole page out
  // (the layout viewport grows past the device width) or it scrolls sideways.
  // Content pushed past the left edge can't be reached at all.
  out.overflow = [];
  const limit = Math.min(vw, DEVICE_W);
  if (out.scrollWidth > limit + 1 || vw > DEVICE_W + 1) {
    const offenders = [];
    for (const el of body.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      const right = r.right + scrollX, left = r.left + scrollX;
      if ((right <= limit + 1 && left >= -1) || r.width < 1 || !visible(el) || cs(el).position === 'fixed') continue;
      let clipped = false;
      for (let p = el.parentElement; p && p !== body && p !== de; p = p.parentElement) {
        if (cs(p).position === 'fixed') { clipped = true; break; } // sized to the viewport, not a cause
        const pr = p.getBoundingClientRect();
        if (cs(p).overflowX !== 'visible' && pr.right + scrollX <= limit + 1 && pr.left + scrollX >= -1) { clipped = true; break; }
      }
      if (!clipped) offenders.push(el);
      if (offenders.length > 400) break;
    }
    const outer = offenders.filter((el) => !offenders.some((o) => o !== el && o.contains(el)));
    out.overflow = outer.slice(0, 6).map((el) => { const r = el.getBoundingClientRect(); return { selector: sel(el), text: snippet(el), rect: rectOf(el), right: Math.round(r.right + scrollX), left: Math.round(r.left + scrollX) }; });
  }

  // Text: size, contrast, clipping.
  const parse = (c) => { const m = /rgba?\\(([^)]+)\\)/.exec(c || ''); if (!m) return null; const p = m[1].split(/[\\s,\\/]+/).filter(Boolean).map(parseFloat); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const bgOf = (el) => {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const s = cs(n);
      if (s.backgroundImage && s.backgroundImage !== 'none') return null; // image or gradient: can't judge
      const c = parse(s.backgroundColor);
      if (c && c.a > 0.95) return c;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  };
  const small = [], lowContrast = [], clipped = [];
  let textBlocks = 0;
  const seen = new Set();
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t && textBlocks < 1500; t = walker.nextNode()) {
    if (!t.nodeValue.trim()) continue;
    const el = t.parentElement;
    if (!el || seen.has(el) || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|OPTION)$/.test(el.tagName) || !visible(el)) continue;
    seen.add(el); textBlocks++;
    const s = cs(el);
    const size = parseFloat(s.fontSize);
    if (size < 12) small.push({ selector: sel(el), text: snippet(el), size, rect: rectOf(el) });
    const fg = parse(s.color), bg = bgOf(el);
    if (fg && bg) {
      const a = fg.a == null ? 1 : fg.a;
      const mix = { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a) };
      const l1 = lum(mix), l2 = lum(bg);
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      const large = size >= 24 || (size >= 18.66 && (parseInt(s.fontWeight, 10) || 400) >= 700);
      if (ratio < (large ? 3 : 4.5)) lowContrast.push({ selector: sel(el), text: snippet(el), ratio: Math.round(ratio * 100) / 100, need: large ? 3 : 4.5, rect: rectOf(el) });
    }
    if (s.overflowX !== 'visible' && s.textOverflow !== 'ellipsis' && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0) clipped.push({ selector: sel(el), text: snippet(el), rect: rectOf(el) });
  }
  out.textBlocks = textBlocks;
  out.smallText = small.slice(0, 40); out.smallTextCount = small.length;
  out.lowContrast = lowContrast.slice(0, 40); out.lowContrastCount = lowContrast.length;
  out.clipped = clipped.slice(0, 12);

  // Touch targets.
  const targets = [...body.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=tab], [role=checkbox], [onclick]')].filter(visible);
  const tiny = [], belowComfort = [];
  for (const el of targets) {
    const r = el.getBoundingClientRect();
    // Links inside running text are exempt (WCAG 2.2 "inline" exception).
    if (el.tagName === 'A' && el.parentElement && /^(P|LI|SPAN|TD|LABEL|SMALL|EM|STRONG)$/.test(el.parentElement.tagName)
      && [...el.parentElement.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim())) continue;
    if (r.width < 24 || r.height < 24) tiny.push({ selector: sel(el), text: snippet(el), w: Math.round(r.width), h: Math.round(r.height), rect: rectOf(el) });
    else if (r.width < 44 || r.height < 44) belowComfort.push(el);
  }
  out.targets = targets.length;
  out.tinyTargets = tiny.slice(0, 40); out.tinyTargetCount = tiny.length;
  out.comfortTargetCount = belowComfort.length;

  // Fixed or sticky bars covering the screen.
  let covered = 0; const bars = [];
  for (const el of body.querySelectorAll('*')) {
    const p = cs(el).position;
    if (p !== 'fixed' && p !== 'sticky') continue;
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    const w = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)), h = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
    if (w * h > 0) { covered += w * h; bars.push({ selector: sel(el), text: snippet(el), rect: rectOf(el), pct: Math.round((w * h * 100) / (vw * vh)) }); }
    if (bars.length > 20) break;
  }
  out.fixedCoverage = Math.min(100, Math.round((covered * 100) / (vw * vh)));
  out.fixedBars = bars.slice(0, 6);

  // Images.
  const imgs = [...document.images];
  out.brokenImages = imgs.filter((i) => i.complete && i.currentSrc && i.naturalWidth === 0).slice(0, 10).map((i) => ({ selector: sel(i), src: i.currentSrc.slice(0, 200), rect: rectOf(i) }));
  out.oversizedImages = imgs.filter((i) => visible(i) && i.naturalWidth > 800 && i.naturalWidth > i.getBoundingClientRect().width * devicePixelRatio * 2)
    .slice(0, 10).map((i) => ({ selector: sel(i), src: i.currentSrc.slice(0, 200), natural: i.naturalWidth, shown: Math.round(i.getBoundingClientRect().width), rect: rectOf(i) }));

  return new Promise((resolve) => {
    let cls = 0, lcp = null;
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch (e) { /* unsupported */ }
    try { new PerformanceObserver((l) => { const es = l.getEntries(); if (es.length) lcp = es[es.length - 1].startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch (e) { /* unsupported */ }
    setTimeout(() => { out.cls = Math.round(cls * 1000) / 1000; out.lcp = lcp == null ? null : Math.round(lcp); resolve(out); }, 80);
  });
})()`;

// Turn raw measurements into issues with a severity and a plain-language explanation.
function issuesFor(p, m, consoleErrors) {
  const list = [];
  const add = (severity, code, title, detail, items = []) => list.push({ severity, code, title, detail, items });
  if (p.mobile && !m.viewportMeta) add('error', 'viewport', 'No viewport meta tag', 'Phones lay the page out at 980px and shrink it, so text is tiny. Add <meta name="viewport" content="width=device-width, initial-scale=1">.');
  const wide = Math.max(m.scrollWidth, m.vw);
  if (wide > p.width + 1 && (!p.mobile || m.viewportMeta)) {
    const zoomed = p.mobile && m.vw > p.width + 1;
    add('error', 'overflow', zoomed ? 'Content is wider than the screen' : 'The page scrolls sideways',
      zoomed ? `The page is ${wide}px wide on a ${p.width}px screen, so the browser zooms out and everything shows at ${Math.round((p.width / wide) * 100)}% size.`
        : `Content is ${wide}px wide on a ${p.width}px screen.`,
      m.overflow.map((o) => ({ selector: o.selector, text: o.text, rect: o.rect, note: o.left < -1 ? `starts at ${o.left}px — cut off` : `ends at ${o.right}px` })));
  }
  if (m.brokenImages.length) add('error', 'broken-images', `${m.brokenImages.length} image${m.brokenImages.length > 1 ? 's' : ''} failed to load`, '', m.brokenImages.map((i) => ({ selector: i.selector, text: i.src, rect: i.rect })));
  if (consoleErrors.length) add('error', 'console', `${consoleErrors.length} JavaScript error${consoleErrors.length > 1 ? 's' : ''}`, consoleErrors[0], consoleErrors.slice(0, 5).map((e) => ({ text: e })));
  if (p.touch && m.tinyTargetCount) {
    add('warn', 'tap-targets', `${m.tinyTargetCount} tap target${m.tinyTargetCount > 1 ? 's are' : ' is'} smaller than 24×24 px`, 'Below the WCAG 2.2 minimum; easy to miss with a finger. Aim for 44×44 px.',
      m.tinyTargets.map((t) => ({ selector: t.selector, text: t.text, rect: t.rect, note: `${t.w}×${t.h}` })));
  }
  if (m.lowContrastCount) {
    add('warn', 'contrast', `${m.lowContrastCount} text element${m.lowContrastCount > 1 ? 's have' : ' has'} low contrast`, 'Below the WCAG AA ratio (4.5:1, or 3:1 for large text).',
      m.lowContrast.map((t) => ({ selector: t.selector, text: t.text, rect: t.rect, note: `${t.ratio}:1, needs ${t.need}:1` })));
  }
  if (p.mobile && m.smallTextCount && m.smallTextCount / Math.max(1, m.textBlocks) > 0.05) {
    add('warn', 'small-text', `${m.smallTextCount} text element${m.smallTextCount > 1 ? 's are' : ' is'} smaller than 12px`, 'Hard to read on a phone without zooming.', m.smallText.map((t) => ({ selector: t.selector, text: t.text, rect: t.rect, note: `${t.size}px` })));
  }
  if (m.clipped.length) add('warn', 'clipped', `${m.clipped.length} element${m.clipped.length > 1 ? 's cut' : ' cuts'} off text`, 'The text is wider than its box and is hidden without an ellipsis.', m.clipped.map((t) => ({ selector: t.selector, text: t.text, rect: t.rect })));
  if (p.kind === 'phone' && m.fixedCoverage > 25) add('warn', 'fixed', `Fixed bars cover ${m.fixedCoverage}% of the screen`, 'Sticky headers and banners leave little room for content on a phone.', m.fixedBars.map((b) => ({ selector: b.selector, text: b.text, rect: b.rect, note: `${b.pct}%` })));
  if (m.cls > 0.25) add('error', 'cls', `Layout shifts a lot while loading (CLS ${m.cls})`, 'Reserve space for images, ads and late content (width/height or aspect-ratio).');
  else if (m.cls > 0.1) add('warn', 'cls', `Layout shifts while loading (CLS ${m.cls})`, 'Reserve space for images and late content.');
  if (m.lcp != null && m.lcp > 4000) add('warn', 'lcp', `Main content appears late (LCP ${(m.lcp / 1000).toFixed(1)} s)`, 'Measured in this browser on this machine, without network throttling.');
  if (m.oversizedImages.length) add('info', 'image-size', `${m.oversizedImages.length} image${m.oversizedImages.length > 1 ? 's are' : ' is'} much larger than shown`, 'Serve a smaller size (srcset) to save data on this screen.', m.oversizedImages.map((i) => ({ selector: i.selector, text: i.src, rect: i.rect, note: `${i.natural}px for ${i.shown}px` })));
  if (p.touch && m.comfortTargetCount > 4) add('info', 'comfort-targets', `${m.comfortTargetCount} tap targets are under 44×44 px`, 'Usable, but smaller than Apple and Google recommend.');
  return list;
}
const scoreOf = (issues) => Math.max(0, 100 - issues.reduce((s, i) => s + WEIGHT[i.severity], 0));

// ------------------------------------------------------------------ capture

async function captureDevice(run, d, { ses }) {
  const p = PROFILES.find((x) => x.id === d.id);
  d.status = 'loading';
  const win = new BrowserWindow({
    show: false, width: p.width, height: p.height, useContentSize: true,
    webPreferences: { offscreen: true, session: ses, sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const wc = win.webContents;
  wc.setAudioMuted(true);
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  const consoleErrors = [];
  let inflight = 0, lastNet = Date.now();
  try {
    await win.loadURL('about:blank');
    wc.debugger.attach('1.3');
    const cdp = (m, prm) => wc.debugger.sendCommand(m, prm);
    wc.debugger.on('message', (_e, method, prm) => {
      if (method === 'Network.requestWillBeSent') { inflight++; lastNet = Date.now(); }
      else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') { inflight = Math.max(0, inflight - 1); lastNet = Date.now(); }
      else if (method === 'Runtime.exceptionThrown') consoleErrors.push((prm.exceptionDetails.exception?.description || prm.exceptionDetails.text || 'Uncaught error').split('\n')[0].slice(0, 240));
      else if (method === 'Runtime.consoleAPICalled' && prm.type === 'error') consoleErrors.push((prm.args || []).map((a) => (a.value !== undefined ? String(a.value) : a.description || '')).join(' ').split('\n')[0].slice(0, 240));
    });
    await cdp('Network.enable');
    await cdp('Runtime.enable');
    await cdp('Emulation.setDeviceMetricsOverride', { width: p.width, height: p.height, deviceScaleFactor: p.dpr, mobile: !!p.mobile, screenWidth: p.width, screenHeight: p.height });
    await cdp('Emulation.setUserAgentOverride', { userAgent: p.ua, platform: p.uaPlatform });
    await cdp('Emulation.setTouchEmulationEnabled', p.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    const started = Date.now();
    try {
      await Promise.race([wc.loadURL(run.url), sleep(20000).then(() => { throw new Error('timeout'); })]);
    } catch (e) {
      if (!/ERR_ABORTED/.test(e.message) && e.message !== 'timeout') throw new Error(`Couldn't load the page: ${e.message.replace(/^.*?(ERR_\w+).*$/, '$1')}`);
    }
    // Let the network and late rendering settle.
    const end = Date.now() + 8000;
    while (Date.now() < end && (inflight > 0 || Date.now() - lastNet < 500)) await sleep(100);
    await sleep(350);
    d.loadMs = Date.now() - started;
    const m = await wc.executeJavaScriptInIsolatedWorld(1772, [{ code: CHECKS(p.width) }]);
    d.title = m.title;
    d.layoutWidth = m.vw; // 980 on phones when the page has no viewport meta tag
    d.metrics = { cls: m.cls, lcp: m.lcp, scrollWidth: m.scrollWidth, docHeight: m.docHeight, viewportMeta: m.viewportMeta, targets: m.targets, textBlocks: m.textBlocks, consoleErrors: consoleErrors.length };
    d.issues = issuesFor(p, m, consoleErrors);
    d.score = scoreOf(d.issues);
    // One full-page capture (at most 2x pixel density, to keep files small).
    const height = Math.min(Math.max(m.docHeight, p.height), MAX_FULL_HEIGHT);
    const scale = Math.min(1, 2 / p.dpr);
    const width = Math.min(m.scrollWidth, Math.max(m.vw, p.width) * 2);
    const shot = await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 84, captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale } });
    fs.writeFileSync(path.join(run.dir, `${p.id}.jpg`), Buffer.from(shot.data, 'base64'));
    d.shot = `${p.id}.jpg`;
    d.shotWidth = width; // css px covered by the image
    d.shotHeight = height;
    d.status = 'done';
  } catch (e) {
    d.status = 'error';
    d.error = e.message;
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

async function start(url, { devices = DEFAULT_DEVICES, signedIn = true, isPrivate = false } = {}) {
  if (!/^https?:\/\//i.test(url || '')) throw new Error('Open an http:// or https:// page first.');
  const ids = devices.filter((id) => PROFILES.some((p) => p.id === id));
  if (!ids.length) throw new Error('Choose at least one device.');
  const id = newId();
  const dir = path.join(root(), id);
  fs.mkdirSync(dir, { recursive: true });
  const run = {
    id, url, at: Date.now(), dir, status: 'running',
    devices: ids.map((d) => { const p = PROFILES.find((x) => x.id === d); return { id: p.id, name: p.name, platform: p.platform, kind: p.kind, width: p.width, height: p.height, dpr: p.dpr, touch: !!p.touch, status: 'pending' }; }),
    review: null,
  };
  runs.set(id, run);
  const ses = isPrivate || !signedIn ? session.fromPartition(`devices-${id}`) : session.defaultSession;
  (async () => {
    const queue = [...run.devices];
    await Promise.all(Array.from({ length: Math.min(concurrency(), queue.length) }, async () => {
      while (queue.length) await captureDevice(run, queue.shift(), { ses });
    }));
    run.status = 'done';
    run.ms = Date.now() - run.at;
    if (ses !== session.defaultSession) ses.clearStorageData().catch(() => {});
    persist(run);
    prune();
  })();
  return publicRun(run);
}

function persist(run) {
  try { fs.writeFileSync(path.join(run.dir, 'run.json'), JSON.stringify(publicRun(run))); } catch { /* best effort */ }
}
function prune() {
  try {
    const all = fs.readdirSync(root()).filter((n) => /^[\w-]+$/.test(n)).sort();
    for (const old of all.slice(0, Math.max(0, all.length - MAX_RUNS))) { fs.rmSync(path.join(root(), old), { recursive: true, force: true }); runs.delete(old); }
  } catch { /* ignore */ }
}
function publicRun(run) {
  const { dir, ...rest } = run;
  return JSON.parse(JSON.stringify(rest));
}
function get(id) {
  if (!/^[\w-]+$/.test(String(id))) return null;
  const r = runs.get(id);
  if (r) return publicRun(r);
  try { return JSON.parse(fs.readFileSync(path.join(root(), id, 'run.json'), 'utf8')); } catch { return null; }
}
function file(id, f) {
  if (!/^[\w-]+$/.test(String(id)) || !/^[\w.-]+\.(jpg|png)$/.test(String(f))) return null;
  const p = path.join(root(), id, f);
  return fs.existsSync(p) ? p : null;
}

// --------------------------------------------------------------- AI review

const REVIEW_SYSTEM = `You are a senior product designer and front-end engineer reviewing how one web page renders on several devices.
You get automated layout findings per device and, when available, screenshots of the top of the page on a phone, a tablet and a desktop.
Write a concise review in Markdown with exactly these sections:
## Fixes
Things that are broken (layout overflow, unreadable or clipped text, tiny tap targets, errors). Name the device(s) and the element, and give a short CSS or HTML fix in a code block where it helps.
## Improvements
Responsive and usability improvements: navigation, layout at each breakpoint, forms, content priority on small screens.
## Design suggestions
Visual hierarchy, spacing, typography, color and contrast, consistency across screen sizes.
Rules: at most 4 bullets per section, most important first. Be specific to this page; don't give generic advice. Base claims on the findings and screenshots; if something can't be judged, don't invent it.`;

async function review(id, onText, { signal } = {}) {
  const run = runs.get(id);
  if (!run || run.status !== 'done') throw new Error('Run the device check first.');
  const done = run.devices.filter((d) => d.status === 'done');
  const findings = done.map((d) => ({
    device: `${d.name} (${d.platform}, ${d.width}×${d.height}${d.touch ? ', touch' : ''})`,
    score: d.score,
    pageWidth: d.metrics.scrollWidth,
    issues: d.issues.map((i) => ({ severity: i.severity, title: i.title, detail: i.detail || undefined, examples: i.items.slice(0, 4).map((x) => [x.selector, x.text, x.note].filter(Boolean).join(' · ')) })),
  }));
  const text = `Page: ${run.url}\nTitle: ${done[0]?.title || ''}\n\nAutomated findings per device:\n${JSON.stringify(findings, null, 1)}`;
  // Screenshots of the first screen on one phone, one tablet and one desktop-class device.
  const images = [];
  for (const kind of ['phone', 'tablet', 'desktop', 'laptop']) {
    if (images.length >= 3) break;
    const d = done.find((x) => x.kind === kind);
    if (!d || images.some((i) => i.kind === kind) || (kind === 'laptop' && images.some((i) => i.kind === 'desktop'))) continue;
    try {
      const img = nativeImage.createFromPath(path.join(run.dir, d.shot));
      const size = img.getSize();
      const pxPerCss = size.width / d.shotWidth;
      const lw = d.layoutWidth || d.width;
      const firstScreen = Math.round(d.height * (lw / d.width) * pxPerCss); // the visible first screen, in image pixels
      const top = img.crop({ x: 0, y: 0, width: Math.min(size.width, Math.round(lw * pxPerCss)), height: Math.min(size.height, firstScreen) });
      const small = top.getSize().height > 1100 ? top.resize({ height: 1100 }) : top;
      images.push({ kind, label: `${d.name} — first screen`, data: small.toJPEG(72).toString('base64') });
    } catch { /* skip */ }
  }
  const content = [{ type: 'text', text }];
  for (const i of images) content.push({ type: 'text', text: i.label }, { type: 'image', mime: 'image/jpeg', data: i.data });
  run.review = { status: 'running', text: '', model: ai.publicConfig().model || ai.publicConfig().defaultModel, images: images.length };
  const push = (t) => { run.review.text += t; onText?.(t); };
  try {
    try {
      await ai.stream({ system: REVIEW_SYSTEM, messages: [{ role: 'user', content: images.length ? content : text }], onText: push, signal, maxTokens: 2500 });
    } catch (e) {
      // Models without image input: retry with the findings only.
      if (!images.length || signal?.aborted || run.review.text) throw e;
      run.review.images = 0;
      run.review.note = 'This model could not take screenshots, so the review is based on the measurements only.';
      await ai.stream({ system: REVIEW_SYSTEM, messages: [{ role: 'user', content: text }], onText: push, signal, maxTokens: 2500 });
    }
    run.review.status = 'done';
  } catch (e) {
    run.review.status = 'error';
    run.review.error = e.message;
  }
  persist(run);
  return run.review;
}

function startReview(id) {
  const run = runs.get(id);
  if (!run) throw new Error('Run not found.');
  if (!ai.isConfigured()) throw new Error('Connect an AI model in Settings → AI assistant first.');
  if (run.review?.status === 'running') return publicRun(run);
  const ctrl = new AbortController();
  reviews.set(id, ctrl);
  review(id, null, { signal: ctrl.signal }).finally(() => reviews.delete(id));
  return publicRun(run);
}

module.exports = {
  PROFILES: PROFILES.map(({ ua, uaPlatform, ...p }) => p),
  DEFAULT_DEVICES,
  start, get, file, startReview,
  cancelReview: (id) => reviews.get(id)?.abort(),
  abortAll: () => { for (const c of reviews.values()) c.abort(); },
};
