// Developer Hub: a dock beside the page (one per browser window) with a
// network/API inspector, console with AI explanations, API tester, React
// inspector, screenshot comparison and a local workspace.
// Nothing is attached or captured until the dock is opened.
const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, WebContentsView, ipcMain, session } = require('electron');
const ai = require('./ai');
const workspace = require('./workspace');
const testlab = require('./testlab');
const seo = require('./seo');

const MAX_REQUESTS = 600;
const MAX_CONSOLE = 600;
const WIDTHS = { narrow: 380, medium: 480, wide: 640, half: 0.5 };
const hubs = new Map(); // hub webContents id -> DevHub
let deps = { store: null, openSettings: () => {} };
let apiHistoryFile = null;

function shortUrl(u) {
  try { const x = new URL(u); return (x.pathname.split('/').filter(Boolean).pop() || x.host) + (x.search.length > 1 ? x.search : ''); } catch { return u; }
}

class DevHub {
  constructor(controller) {
    this.c = controller;
    this.open = false;
    this.widthKey = deps.store.get('devhubWidth') || 'medium';
    this.wc = null; // inspected tab webContents
    this.data = new Map(); // tab id -> { requests: Map, console: [] }
    this.preserve = false;
    this.pending = new Map();
    this.pendingConsole = [];
    this.flushTimer = null;
    this.aiRuns = new Map();

    this.view = new WebContentsView({
      webPreferences: { preload: path.join(__dirname, 'devhub-preload.js'), contextIsolation: true, sandbox: true },
    });
    this.view.setBackgroundColor('#00000000');
    hubs.set(this.view.webContents.id, this);
    this.view.webContents.loadFile(path.join(__dirname, '..', 'devhub', 'index.html'), { query: { platform: process.platform } });
    this.view.webContents.on('will-navigate', (e) => e.preventDefault());
    this.view.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) this.c.newTab(url); return { action: 'deny' }; });
  }

  get width() {
    const w = WIDTHS[this.widthKey] || WIDTHS.medium;
    const [winW] = this.c.win.getContentSize();
    return Math.round(Math.min(w < 1 ? winW * w : w, winW - 320));
  }

  send(channel, payload) {
    if (!this.view.webContents.isDestroyed()) this.view.webContents.send(channel, payload);
  }

  toggle(force) {
    this.open = force ?? !this.open;
    if (this.open) {
      this.c.win.contentView.addChildView(this.view);
      this.attach(this.c.active?.view.webContents);
      this.view.webContents.focus();
    } else {
      this.c.win.contentView.removeChildView(this.view);
      this.detach();
    }
    this.c.layout();
    this.c.sendUi('devhub:state', { open: this.open });
  }

  // Open the dock on a given pane (e.g. 'tests' from the DEV badge / site menu).
  showPane(name) {
    if (!this.open) this.toggle(true);
    const wc = this.view.webContents;
    if (wc.isLoading()) wc.once('did-finish-load', () => this.send('hub:pane', name));
    else this.send('hub:pane', name);
  }

  layout(x, y, height) {
    this.view.setBounds({ x, y, width: this.width, height });
  }

  // ------------------------------------------------------- CDP capture

  tabData(id) {
    if (!this.data.has(id)) this.data.set(id, { requests: new Map(), console: [] });
    return this.data.get(id);
  }

  async attach(wc) {
    if (!this.open || !wc || wc.isDestroyed() || this.wc === wc) {
      if (this.wc === wc) this.sendSnapshot();
      return;
    }
    this.detach();
    const dbg = wc.debugger;
    try {
      if (!dbg.isAttached()) dbg.attach('1.3');
    } catch (err) {
      this.sendSnapshot({ error: `Can't inspect this tab: ${err.message}` });
      return;
    }
    this.wc = wc;
    this.onCdp = (_e, method, params) => this.handleCdp(wc.id, method, params);
    this.onNav = (details) => {
      if (details.isMainFrame && !details.isSameDocument && !this.preserve) {
        this.data.set(wc.id, { requests: new Map(), console: [] });
        this.pending.clear(); // drop events queued from the previous page
        this.pendingConsole = [];
        this.sendSnapshot();
      }
    };
    dbg.on('message', this.onCdp);
    wc.on('did-start-navigation', this.onNav);
    try {
      await dbg.sendCommand('Network.enable', { maxPostDataSize: 65536 });
      await dbg.sendCommand('Runtime.enable');
      await dbg.sendCommand('Log.enable');
    } catch { /* page may be navigating */ }
    this.sendSnapshot();
  }

  detach() {
    const wc = this.wc;
    this.wc = null;
    if (!wc || wc.isDestroyed()) return;
    wc.debugger.removeListener('message', this.onCdp);
    wc.removeListener('did-start-navigation', this.onNav);
    try { if (wc.debugger.isAttached()) wc.debugger.detach(); } catch { /* ignore */ }
  }

  onTabChanged(wc) { if (this.open) this.attach(wc); }

  onTabClosed(id) { this.data.delete(id); }

  queue(tabId, req) {
    if (this.wc?.id !== tabId) return;
    this.pending.set(req.id, req);
    this.scheduleFlush();
  }

  scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      if (this.pending.size) this.send('hub:net', [...this.pending.values()].map(summary));
      if (this.pendingConsole.length) this.send('hub:console', this.pendingConsole);
      this.pending.clear();
      this.pendingConsole = [];
    }, 150);
  }

  handleCdp(tabId, method, p) {
    const d = this.tabData(tabId);
    const R = d.requests;
    switch (method) {
      case 'Network.requestWillBeSent': {
        const prev = R.get(p.requestId);
        if (prev && p.redirectResponse) {
          // Keep the redirect hop as its own row.
          R.delete(p.requestId);
          const hop = { ...prev, id: `${p.requestId}:${prev.hops || 0}`, status: p.redirectResponse.status, statusText: p.redirectResponse.statusText, responseHeaders: p.redirectResponse.headers, done: true };
          R.set(hop.id, hop);
          this.queue(tabId, hop);
        }
        const req = {
          id: p.requestId, url: p.request.url, method: p.request.method, type: p.type || 'Other',
          requestHeaders: p.request.headers, postData: p.request.postData, hasPostData: p.request.hasPostData,
          startTs: p.timestamp, wallTime: p.wallTime * 1000, initiator: p.initiator?.type,
          status: 0, size: 0, hops: (prev?.hops || 0) + (prev ? 1 : 0),
        };
        R.set(p.requestId, req);
        while (R.size > MAX_REQUESTS) R.delete(R.keys().next().value);
        this.queue(tabId, req);
        break;
      }
      case 'Network.requestWillBeSentExtraInfo': {
        const req = R.get(p.requestId);
        if (req) req.requestHeaders = { ...req.requestHeaders, ...p.headers };
        break;
      }
      case 'Network.responseReceived': {
        const req = R.get(p.requestId);
        if (!req) break;
        const r = p.response;
        Object.assign(req, {
          status: r.status, statusText: r.statusText, mimeType: r.mimeType, responseHeaders: r.headers,
          protocol: r.protocol, remoteIP: r.remoteIPAddress, fromCache: r.fromDiskCache || r.fromServiceWorker || r.fromPrefetchCache,
          type: p.type || req.type, timing: r.timing,
        });
        this.queue(tabId, req);
        break;
      }
      case 'Network.responseReceivedExtraInfo': {
        const req = R.get(p.requestId);
        if (req) req.responseHeaders = { ...(req.responseHeaders || {}), ...p.headers };
        break;
      }
      case 'Network.loadingFinished': {
        const req = R.get(p.requestId);
        if (!req) break;
        req.size = p.encodedDataLength;
        req.duration = Math.max(0, (p.timestamp - req.startTs) * 1000);
        req.done = true;
        this.queue(tabId, req);
        break;
      }
      case 'Network.loadingFailed': {
        const req = R.get(p.requestId);
        if (!req) break;
        Object.assign(req, { failed: true, done: true, errorText: p.blockedReason ? `Blocked: ${p.blockedReason}` : p.errorText, canceled: p.canceled, duration: Math.max(0, (p.timestamp - req.startTs) * 1000) });
        this.queue(tabId, req);
        break;
      }
      case 'Runtime.consoleAPICalled': {
        const level = { error: 'error', assert: 'error', warning: 'warning', info: 'info', debug: 'debug' }[p.type] || 'log';
        const text = (p.args || []).map(remoteText).join(' ');
        this.addConsole(tabId, { level, text, stack: p.stackTrace?.callFrames, source: 'console' });
        break;
      }
      case 'Runtime.exceptionThrown': {
        const e = p.exceptionDetails;
        this.addConsole(tabId, {
          level: 'error', text: e.exception?.description || e.text, url: e.url, line: e.lineNumber, col: e.columnNumber,
          stack: e.stackTrace?.callFrames, source: 'exception',
        });
        break;
      }
      case 'Log.entryAdded': {
        const e = p.entry;
        this.addConsole(tabId, { level: e.level === 'verbose' ? 'debug' : e.level, text: e.text, url: e.url, line: e.lineNumber, stack: e.stackTrace?.callFrames, source: e.source });
        break;
      }
      default:
    }
  }

  addConsole(tabId, entry) {
    const d = this.tabData(tabId);
    const frame = entry.stack?.[0];
    const item = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, time: Date.now(),
      url: entry.url || frame?.url, line: entry.line ?? frame?.lineNumber, col: entry.col ?? frame?.columnNumber,
      ...entry,
      stack: (entry.stack || []).slice(0, 12).map((f) => ({ fn: f.functionName, url: f.url, line: f.lineNumber, col: f.columnNumber })),
    };
    d.console.push(item);
    if (d.console.length > MAX_CONSOLE) d.console.shift();
    if (this.wc?.id === tabId) { this.pendingConsole.push(item); this.scheduleFlush(); }
  }

  // A snapshot already contains everything queued, so drop the queue.
  sendSnapshot(extra) {
    this.pending.clear();
    this.pendingConsole = [];
    this.send('hub:tab', { ...this.snapshot(), ...extra });
  }

  snapshot() {
    const wc = this.wc;
    const d = wc ? this.tabData(wc.id) : { requests: new Map(), console: [] };
    return {
      tabId: wc?.id, url: wc && !wc.isDestroyed() ? wc.getURL() : '', title: wc && !wc.isDestroyed() ? wc.getTitle() : '',
      requests: [...d.requests.values()].map(summary), console: d.console, preserve: this.preserve,
      ai: ai.publicConfig(),
    };
  }

  // ------------------------------------------------------------ calls

  async call(method, args) {
    const fn = this[`m_${method.replace(/[:.-](\w)/g, (_, c) => c.toUpperCase())}`];
    if (typeof fn !== 'function') throw new Error(`Unknown method ${method}`);
    return fn.apply(this, args);
  }

  m_snapshot() { return this.snapshot(); }
  m_close() { this.toggle(false); }
  m_setWidth(key) { if (WIDTHS[key]) { this.widthKey = key; deps.store.set('devhubWidth', key); this.c.layout(); } return this.widthKey; }
  m_getWidth() { return this.widthKey; }
  m_setPreserve(v) { this.preserve = !!v; }
  m_netClear() { if (this.wc) this.tabData(this.wc.id).requests.clear(); }
  m_consoleClear() { if (this.wc) this.tabData(this.wc.id).console = []; }
  m_reload() { this.wc?.reload(); }
  m_openUrl(url) { if (/^https?:/.test(url)) this.c.newTab(url); }
  m_openSettings(hash) { deps.openSettings(hash); }
  m_activeUrl() { return this.c.active?.view.webContents.getURL() || ''; }
  m_aiConfig() { return ai.publicConfig(); }

  async m_netDetail(id) {
    const d = this.wc ? this.tabData(this.wc.id) : null;
    const req = d?.requests.get(id);
    if (!req) return null;
    const out = { ...req };
    if (req.hasPostData && !req.postData && this.wc) {
      try { out.postData = (await this.wc.debugger.sendCommand('Network.getRequestPostData', { requestId: id })).postData; } catch { /* gone */ }
    }
    if (req.done && !req.failed && this.wc) {
      try {
        const r = await this.wc.debugger.sendCommand('Network.getResponseBody', { requestId: id });
        if (r.base64Encoded) {
          out.bodyBase64 = r.body.length < 4 * 1024 * 1024 && /^image\//.test(req.mimeType || '') ? r.body : null;
          out.bodyNote = 'Binary response';
        } else {
          out.body = r.body.length > 2 * 1024 * 1024 ? `${r.body.slice(0, 2 * 1024 * 1024)}\n… (truncated)` : r.body;
        }
      } catch { out.bodyNote = 'Response body is no longer available (reload the page to capture it).'; }
    }
    return out;
  }

  // AI: explain a console error or a network request; streams 'hub:ai' events.
  async m_aiExplain({ runId, kind, id, followUp, history = [] }) {
    const d = this.wc ? this.tabData(this.wc.id) : null;
    let context = '';
    if (kind === 'console') {
      const e = d?.console.find((x) => x.id === id);
      if (!e) throw new Error('That message is no longer available.');
      context = `Console ${e.level} on page ${this.wc.getURL()}\n\nMessage:\n${e.text}\n`;
      if (e.url) context += `\nSource: ${e.url}${e.line != null ? `:${e.line + 1}:${(e.col ?? 0) + 1}` : ''}\n`;
      if (e.stack?.length) context += `\nStack:\n${e.stack.map((f) => `  at ${f.fn || '(anonymous)'} (${f.url}:${f.line + 1}:${f.col + 1})`).join('\n')}\n`;
      const snippet = await sourceSnippet(this.wc.session, e.url, e.line, e.col);
      if (snippet) context += `\nCode around the error:\n\`\`\`\n${snippet}\n\`\`\`\n`;
    } else if (kind === 'network') {
      const r = await this.m_netDetail(id);
      if (!r) throw new Error('That request is no longer available.');
      context = `Network request from page ${this.wc.getURL()}\n\n${r.method} ${r.url}\nStatus: ${r.failed ? `FAILED (${r.errorText})` : `${r.status} ${r.statusText || ''}`}\nType: ${r.type}\n`
        + `\nRequest headers:\n${headerText(r.requestHeaders)}\n`
        + (r.postData ? `\nRequest body:\n${String(r.postData).slice(0, 4000)}\n` : '')
        + (r.responseHeaders ? `\nResponse headers:\n${headerText(r.responseHeaders)}\n` : '')
        + (r.body ? `\nResponse body (first 4000 chars):\n${r.body.slice(0, 4000)}\n` : '');
    } else if (kind === 'api') {
      context = String(id).slice(0, 12000);
    } else if (kind === 'seo') {
      if (!this.lastSeo) throw new Error('Analyse the page first.');
      context = seo.aiContext(this.lastSeo);
    }
    const system = kind === 'seo' ? seo.SYSTEM : 'You are a senior web developer helping debug a website inside a developer tool. '
      + 'Explain clearly and concisely: what the problem means, the most likely cause(s) given the evidence, and concrete steps or code to fix it. '
      + 'Use short sections and Markdown code blocks. If the evidence is insufficient, say what else to check.';
    const messages = [{ role: 'user', content: context }, ...history];
    if (followUp) messages.push({ role: 'user', content: followUp });
    const controller = new AbortController();
    this.aiRuns.set(runId, controller);
    ai.stream({ system, messages, signal: controller.signal, onText: (t) => this.send('hub:ai', { runId, chunk: t }) })
      .then(() => this.send('hub:ai', { runId, done: true }))
      .catch((err) => this.send('hub:ai', { runId, error: err.message }))
      .finally(() => this.aiRuns.delete(runId));
    return { started: true, context };
  }

  m_aiCancel(runId) { this.aiRuns.get(runId)?.abort(); }

  // API tester: send from the main process (no CORS), optionally with the browser's cookies.
  async m_apiSend({ method = 'GET', url, headers = [], body, useCookies }) {
    if (!/^https?:\/\//i.test(url || '')) throw new Error('Enter a full http(s):// URL');
    const h = {};
    for (const [k, v] of headers) if (k && k.trim()) h[k.trim()] = v;
    const started = Date.now();
    let res;
    try {
      res = await session.defaultSession.fetch(url, {
        method, headers: h, body: ['GET', 'HEAD'].includes(method) ? undefined : body, credentials: useCookies ? 'include' : 'omit', redirect: 'follow',
      });
    } catch (err) {
      return { error: err.message, time: Date.now() - started };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const time = Date.now() - started;
    const type = res.headers.get('content-type') || '';
    const text = /json|text|xml|javascript|html|csv|yaml|x-www-form-urlencoded/i.test(type) || !type ? buf.subarray(0, 5 * 1024 * 1024).toString('utf8') : null;
    const result = {
      status: res.status, statusText: res.statusText, url: res.url, time, size: buf.length, contentType: type,
      headers: [...res.headers.entries()], body: text, bodyBase64: !text && /^image\//.test(type) && buf.length < 4 * 1024 * 1024 ? buf.toString('base64') : null,
    };
    saveApiHistory({ method, url, headers, body, useCookies, status: res.status, time: Date.now() });
    return result;
  }

  m_apiHistory() { return loadApiHistory(); }

  // React component inspection (runs in the page's main world).
  async m_reactTree() {
    if (!this.wc) return { error: 'No tab' };
    return this.wc.executeJavaScript(REACT_TREE_SCRIPT, true).catch((err) => ({ error: err.message }));
  }
  async m_reactInspect(id) { return this.wc?.executeJavaScript(`(${REACT_INSPECT_FN})(${Number(id)})`, true).catch((err) => ({ error: err.message })); }
  async m_reactHighlight(id) { return this.wc?.executeJavaScript(`(${REACT_HIGHLIGHT_FN})(${id == null ? 'null' : Number(id)})`, true).catch(() => null); }

  // Screenshot comparison: capture a URL at a given viewport.
  async m_shotCapture(opts) { return captureScreenshot(opts); }

  // Local development workspace.
  async m_wsOpen(dir) { return workspace.open(this, dir); }
  async m_wsState() { return workspace.state(this); }
  async m_wsClose() { return workspace.close(this); }
  async m_wsRead(rel) { return workspace.read(this, rel); }
  async m_wsWrite(rel, text) { return workspace.write(this, rel, text); }
  async m_wsRun(name) { return workspace.run(this, name); }
  async m_wsStop(name) { return workspace.stop(this, name); }
  m_wsOpenSite() { const s = workspace.state(this); if (s?.url) this.c.newTab(s.url); }

  // Test Lab (all scoped to the site in the inspected tab).
  tabUrl() { return this.c.active?.view.webContents.getURL() || ''; }
  m_openDevices() { this.c.openDevices(this.tabUrl()); }
  async m_seoAnalyze() {
    const wc = this.c.active?.view.webContents;
    if (!wc) throw new Error('No page open.');
    this.lastSeo = await seo.analyze(wc);
    return this.lastSeo;
  }
  m_seoLast() { return this.lastSeo && this.lastSeo.url === this.tabUrl() ? this.lastSeo : null; }
  m_testsState() { return testlab.state(this.tabUrl()); }
  m_testsDevMode(on) { return testlab.setDevMode(this.tabUrl(), !!on); }
  m_testsPause(paused) { return testlab.setPaused(this.tabUrl(), !!paused); }
  m_testsNewFlow() { return testlab.newFlow(this.tabUrl()); }
  m_testsClear() { return testlab.clearRecording(this.tabUrl()); }
  m_testsSources() { return testlab.listSources(this.tabUrl()); }
  m_testsGenerate(opts) { return testlab.generate(this.tabUrl(), opts || {}); }
  m_testsCancel() { testlab.cancel(this.tabUrl()); }
  m_testsRun(opts) { return testlab.run(this.tabUrl(), opts || {}); }
  m_testsDetail(id) { return testlab.testDetail(this.tabUrl(), id); }
  m_testsRemove(id) { return testlab.removeTest(this.tabUrl(), id); }
  m_testsExport() {
    const ws = workspace.state(this);
    return testlab.exportSuite(this.tabUrl(), { dir: ws.open ? ws.root : undefined, parentWin: this.c.win });
  }
  m_testsReport(runId) { if (/^[\w-]+$/.test(String(runId))) this.c.newTab(`cove://tests/?run=${runId}`); }
  m_testsDownload(runId) { return testlab.downloadReport(runId, this.c.win); }

  dispose() {
    this.detach();
    workspace.close(this);
    for (const c of this.aiRuns.values()) c.abort();
    hubs.delete(this.view.webContents.id);
    if (!this.view.webContents.isDestroyed()) this.view.webContents.close();
  }
}

// Readable text for a console argument (CDP RemoteObject), using its preview for objects.
function remoteText(a) {
  if (a.value !== undefined) return typeof a.value === 'string' ? a.value : JSON.stringify(a.value);
  const p = a.preview;
  if (p && (p.type === 'object')) {
    const props = (p.properties || []).map((x) => `${p.subtype === 'array' ? '' : `${x.name}: `}${x.type === 'string' ? JSON.stringify(x.value) : x.value}`);
    const body = props.join(', ') + (p.overflow ? ', …' : '');
    return p.subtype === 'array' ? `[${body}]` : `${p.description && p.description !== 'Object' ? `${p.description} ` : ''}{${body}}`;
  }
  return a.description || a.unserializableValue || a.type;
}

function summary(r) {
  return {
    id: r.id, url: r.url, name: shortUrl(r.url), method: r.method, type: r.type, status: r.status, statusText: r.statusText,
    size: r.size, duration: r.duration, failed: !!r.failed, errorText: r.errorText, done: !!r.done, fromCache: !!r.fromCache,
    wallTime: r.wallTime, mimeType: r.mimeType,
  };
}

const headerText = (h = {}) => Object.entries(h).map(([k, v]) => `${k}: ${v}`).join('\n');

// A few lines of source around an error location (fetched through the page's session/cache).
async function sourceSnippet(ses, url, line, col) {
  if (!url || line == null || !/^https?:/.test(url)) return '';
  try {
    const res = await ses.fetch(url, { cache: 'force-cache' });
    if (!res.ok) return '';
    const lines = (await res.text()).split('\n');
    const l = lines[line] || '';
    if (l.length > 400) { // minified: show a window around the column
      const c = col || 0;
      return `…${l.slice(Math.max(0, c - 300), c)}⟪HERE⟫${l.slice(c, c + 300)}…`;
    }
    const from = Math.max(0, line - 8);
    return lines.slice(from, line + 6).map((t, i) => `${String(from + i + 1).padStart(5)}${from + i === line ? ' >' : '  '} ${t}`).join('\n');
  } catch { return ''; }
}

function loadApiHistory() {
  try { return JSON.parse(fs.readFileSync(apiHistoryFile, 'utf8')); } catch { return []; }
}
function saveApiHistory(entry) {
  const list = loadApiHistory().filter((x) => !(x.method === entry.method && x.url === entry.url));
  list.unshift(entry);
  try { fs.writeFileSync(apiHistoryFile, JSON.stringify(list.slice(0, 60))); } catch { /* ignore */ }
}

async function captureScreenshot({ url, width = 1280, height = 800, fullPage = true, delay = 800 }) {
  if (!/^https?:\/\/|^file:/i.test(url || '')) throw new Error('Enter a full http(s):// URL');
  width = Math.min(Math.max(Number(width) || 1280, 240), 3840);
  height = Math.min(Math.max(Number(height) || 800, 240), 4000);
  const win = new BrowserWindow({ show: false, width: 1024, height: 768, webPreferences: { offscreen: true, sandbox: true, backgroundThrottling: false } });
  try {
    await win.loadURL(url);
    const dbg = win.webContents.debugger;
    dbg.attach('1.3');
    await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    await new Promise((r) => setTimeout(r, Math.min(Math.max(Number(delay) || 0, 0), 15000)));
    let h = height;
    if (fullPage) {
      const m = await dbg.sendCommand('Page.getLayoutMetrics');
      h = Math.min(Math.ceil((m.cssContentSize || m.contentSize).height), 12000);
      await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width, height: h, deviceScaleFactor: 1, mobile: width < 600 });
      await new Promise((r) => setTimeout(r, 300));
    }
    const shot = await dbg.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: true });
    return { dataUrl: `data:image/png;base64,${shot.data}`, width, height: h, url: win.webContents.getURL(), title: win.webContents.getTitle() };
  } finally {
    win.destroy();
  }
}

// ----------------------------------------------------- React inspector

const REACT_TREE_SCRIPT = `(() => {
  const nameOf = (f) => {
    const t = f.type;
    if (!t) return null;
    if (typeof t === 'string') return null;
    if (f.tag === 11) return (t.displayName || (t.render && (t.render.displayName || t.render.name)) || 'ForwardRef') + ' [forwardRef]';
    if (f.tag === 14 || f.tag === 15) return ((t.type && (t.type.displayName || t.type.name)) || t.displayName || t.name || 'Anonymous') + ' [memo]';
    if (f.tag === 10) return ((t._context && t._context.displayName) || 'Context') + '.Provider';
    if (f.tag === 9) return 'Context.Consumer';
    return t.displayName || t.name || null;
  };
  const roots = [];
  const all = document.querySelectorAll('*');
  for (let i = 0; i < all.length && roots.length < 20; i++) {
    const el = all[i];
    const k = Object.keys(el).find((x) => x.startsWith('__reactContainer$'));
    if (k && el[k]) roots.push(el[k].stateNode && el[k].stateNode.current ? el[k].stateNode.current : el[k]);
    else if (el._reactRootContainer) {
      const r = el._reactRootContainer._internalRoot || el._reactRootContainer;
      if (r && r.current) roots.push(r.current);
    }
  }
  if (!roots.length) return { found: false };
  const nodes = []; window.__cvReact = [];
  const walk = (f, depth) => {
    while (f && nodes.length < 4000) {
      const name = nameOf(f);
      let d = depth;
      if (name) {
        const id = window.__cvReact.push(f) - 1;
        nodes.push({ id, name, depth, key: f.key });
        d = depth + 1;
      }
      if (f.child) walk(f.child, d);
      f = f.sibling;
    }
  };
  roots.forEach((r) => walk(r.child, 0));
  const version = (window.React && window.React.version) || null;
  return { found: true, nodes, truncated: nodes.length >= 4000, version, roots: roots.length };
})()`;

const REACT_INSPECT_FN = function (id) {
  const f = (window.__cvReact || [])[id];
  if (!f) return { error: 'Component not found — rescan the page.' };
  const seen = new WeakSet();
  const ser = (v, depth) => {
    if (v === null || v === undefined || typeof v === 'number' || typeof v === 'boolean') return v;
    if (typeof v === 'string') return v.length > 300 ? `${v.slice(0, 300)}…` : v;
    if (typeof v === 'function') return `ƒ ${v.name || 'anonymous'}()`;
    if (typeof v === 'symbol') return v.toString();
    if (typeof v === 'bigint') return `${v}n`;
    if (v instanceof Element) return `<${v.tagName.toLowerCase()}${v.id ? `#${v.id}` : ''}>`;
    if (v && v.$$typeof) return `<${(v.type && (v.type.displayName || v.type.name || v.type)) || 'Element'} />`;
    if (seen.has(v)) return '[Circular]';
    if (depth > 3) return Array.isArray(v) ? `Array(${v.length})` : '{…}';
    seen.add(v);
    if (Array.isArray(v)) return v.slice(0, 50).map((x) => ser(x, depth + 1));
    const o = {};
    Object.keys(v).slice(0, 60).forEach((k) => { try { o[k] = ser(v[k], depth + 1); } catch { o[k] = '[unreadable]'; } });
    return o;
  };
  const props = ser(f.memoizedProps, 0);
  let state = null;
  const hooks = [];
  if (f.tag === 1 && f.stateNode) state = ser(f.stateNode.state, 0);
  else {
    let h = f.memoizedState, i = 0;
    while (h && i < 40) {
      const ms = h.memoizedState;
      const isEffect = ms && typeof ms === 'object' && 'create' in ms && 'deps' in ms;
      if (!isEffect) hooks.push({ index: i, kind: h.queue ? 'state' : 'memo/ref', value: ser(ms, 0) });
      h = h.next; i++;
    }
  }
  let src = null;
  if (f._debugSource) src = `${f._debugSource.fileName}:${f._debugSource.lineNumber}`;
  return { props, state, hooks, source: src, key: f.key };
}.toString();

const REACT_HIGHLIGHT_FN = function (id) {
  let box = document.getElementById('__cv_react_hl');
  if (id === null) { if (box) box.remove(); return true; }
  let f = (window.__cvReact || [])[id];
  while (f && !(f.stateNode instanceof Element)) f = f.child;
  if (!f) return false;
  const r = f.stateNode.getBoundingClientRect();
  if (!box) {
    box = document.createElement('div');
    box.id = '__cv_react_hl';
    box.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;background:rgba(97,218,251,.25);outline:2px solid #61dafb;border-radius:2px;transition:all .08s';
    document.documentElement.appendChild(box);
  }
  Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  f.stateNode.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return true;
}.toString();

// ------------------------------------------------------------- IPC

// Test Lab updates go to every open Developer Hub; each one filters by its site.
testlab.events.on('update', (payload) => { for (const hub of hubs.values()) hub.send('hub:tests', payload); });

ipcMain.handle('devhub:call', (event, method, ...args) => {
  const hub = hubs.get(event.sender.id);
  if (!hub) throw new Error('Not a Developer Hub');
  return hub.call(String(method), args);
});

module.exports = {
  init(d) {
    deps = { ...deps, ...d };
    apiHistoryFile = path.join(app.getPath('userData'), 'api-history.json');
    workspace.init(d.store);
  },
  create: (controller) => new DevHub(controller),
};
