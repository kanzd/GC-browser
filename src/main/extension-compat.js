// Main-process half of the extension compatibility layer (see
// extension-compat-preload.js): delivers runtime.onInstalled, routes extension
// keyboard shortcuts to chrome.commands.onCommand, and implements sidePanel,
// identity.launchWebAuthFlow and tts.
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, screen } = require('electron');

const PRELOAD = path.join(__dirname, 'extension-compat-preload.js');
const isMac = process.platform === 'darwin';

let ses = null;
let deps = { uiWebContents: () => null, focusedWindow: () => null };
let installsFile = null;
let installs = {}; // extension id -> last version that received onInstalled
const panels = new Map(); // extension id -> side panel BrowserWindow
const commandMap = new Map(); // extension id -> [{ name, accel }]
const workersSeen = new WeakSet();

const extIdFromUrl = (url) => { try { const u = new URL(url); return u.protocol === 'chrome-extension:' ? u.host : null; } catch { return null; } };

function saveInstalls() {
  try { fs.writeFileSync(installsFile, JSON.stringify(installs)); } catch (err) { console.error('extension-compat:', err); }
}

// ------------------------------------------------------------- handlers

const HANDLERS = {
  // chrome.sidePanel.open → a slim window docked beside the browser window.
  'side-panel-open': async (extId, { path: panelPath } = {}) => {
    const ext = ses.extensions.getExtension(extId);
    const rel = panelPath || ext?.manifest.side_panel?.default_path;
    if (!ext || !rel) throw new Error('This extension has no side panel');
    const url = new URL(rel, `chrome-extension://${extId}/`).toString();
    let win = panels.get(extId);
    if (win && !win.isDestroyed()) {
      win.loadURL(url);
      win.show();
      win.focus();
      return;
    }
    const parent = deps.focusedWindow();
    const area = screen.getDisplayMatching(parent ? parent.getBounds() : screen.getPrimaryDisplay().workArea).workArea;
    const b = parent ? parent.getBounds() : area;
    const width = 400;
    const x = Math.min(b.x + b.width, area.x + area.width - width);
    win = new BrowserWindow({
      x, y: b.y, width, height: Math.min(b.height, area.height),
      title: ext.name, autoHideMenuBar: true, minimizable: false,
      webPreferences: { session: ses, sandbox: true, contextIsolation: true },
    });
    win.on('closed', () => panels.delete(extId));
    panels.set(extId, win);
    win.loadURL(url);
  },

  // chrome.identity.launchWebAuthFlow → sign-in window that resolves when the
  // provider redirects to https://<extension-id>.chromiumapp.org/…
  'auth-flow': (extId, { url, interactive } = {}) => new Promise((resolve, reject) => {
    if (!/^https?:\/\//i.test(url || '')) return reject(new Error('Invalid auth URL'));
    const prefix = `https://${extId}.chromiumapp.org/`;
    const win = new BrowserWindow({
      width: 520, height: 720, show: false, title: 'Sign in', autoHideMenuBar: true,
      parent: interactive ? deps.focusedWindow() || undefined : undefined,
      webPreferences: { session: ses, sandbox: true, contextIsolation: true },
    });
    let done = false;
    const finish = (err, result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!win.isDestroyed()) win.destroy();
      err ? reject(err) : resolve(result);
    };
    const check = (e, target) => {
      if (target && target.startsWith(prefix)) { e?.preventDefault?.(); finish(null, target); }
    };
    win.webContents.on('will-redirect', (e) => check(e, e.url));
    win.webContents.on('will-navigate', (e) => check(e, e.url));
    win.webContents.on('did-navigate', (_e, u) => check(null, u));
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('closed', () => finish(new Error('The user did not approve access.')));
    // Non-interactive flows may only succeed silently (e.g. already signed in).
    const timer = interactive ? null : setTimeout(() => finish(new Error('User interaction required.')), 10000);
    if (interactive) win.once('ready-to-show', () => win.show());
    win.loadURL(url).catch(() => {});
  }),

  // chrome.tts → the speech synthesis of a browser UI page.
  'tts-speak': (_extId, text, o = {}) => {
    const wc = deps.uiWebContents();
    if (!wc) throw new Error('Text-to-speech is not available right now');
    const opts = JSON.stringify({ text: String(text).slice(0, 32768), ...o });
    return wc.executeJavaScript(`new Promise((resolve) => {
      const o = ${opts};
      if (!o.enqueue) speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(o.text);
      if (o.lang) u.lang = o.lang;
      if (o.rate) u.rate = o.rate;
      if (o.pitch) u.pitch = o.pitch;
      if (o.volume !== undefined) u.volume = o.volume;
      if (o.voiceName) u.voice = speechSynthesis.getVoices().find((v) => v.name === o.voiceName) || null;
      u.onend = u.onerror = () => resolve(true);
      speechSynthesis.speak(u);
    })`);
  },
  'tts-stop': () => deps.uiWebContents()?.executeJavaScript('speechSynthesis.cancel()'),
  'tts-pause': () => deps.uiWebContents()?.executeJavaScript('speechSynthesis.pause()'),
  'tts-resume': () => deps.uiWebContents()?.executeJavaScript('speechSynthesis.resume()'),
  'tts-is-speaking': async () => !!(await deps.uiWebContents()?.executeJavaScript('speechSynthesis.speaking')),
  'tts-voices': async () => (await deps.uiWebContents()?.executeJavaScript(
    'speechSynthesis.getVoices().map((v) => ({ voiceName: v.name, lang: v.lang, remote: !v.localService, extensionId: "" }))',
  )) || [],
};

// --------------------------------------------------------- IPC plumbing

function registerFrameHandlers() {
  for (const [name, fn] of Object.entries(HANDLERS)) {
    ipcMain.handle(`cv-compat:${name}`, (event, ...args) => {
      const extId = extIdFromUrl(event.senderFrame?.url || '');
      if (!extId) throw new Error('Not an extension page');
      return fn(extId, ...args);
    });
  }
}

function registerWorkerHandlers(worker) {
  if (workersSeen.has(worker)) return;
  workersSeen.add(worker);
  const extId = extIdFromUrl(worker.scope);
  for (const [name, fn] of Object.entries(HANDLERS)) {
    worker.ipc.handle(`cv-compat:${name}`, (_event, ...args) => fn(extId, ...args));
  }
}

// Fire chrome.runtime.onInstalled once per new install / version update.
function deliverInstalled(worker) {
  const extId = extIdFromUrl(worker.scope);
  const ext = extId && ses.extensions.getExtension(extId);
  if (!ext || installs[extId] === ext.version) return;
  const previous = installs[extId];
  const details = previous ? { reason: 'update', previousVersion: previous } : { reason: 'install' };
  try {
    worker.send('cv-compat:installed', details);
    installs[extId] = ext.version;
    saveInstalls();
  } catch (err) {
    console.error('extension-compat: onInstalled delivery failed', err);
  }
}

// ------------------------------------------------------------- commands

function parseAccelerator(str) {
  if (!str) return null;
  const parts = str.split('+').map((p) => p.trim());
  const key = parts.pop();
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  let code = null;
  if (/^[A-Z]$/i.test(key)) code = `Key${key.toUpperCase()}`;
  else if (/^[0-9]$/.test(key)) code = `Digit${key}`;
  else code = {
    Comma: 'Comma', Period: 'Period', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
    Space: 'Space', Insert: 'Insert', Delete: 'Delete', Up: 'ArrowUp', Down: 'ArrowDown', Left: 'ArrowLeft', Right: 'ArrowRight',
  }[key] || null;
  if (!code) return null;
  return {
    code,
    ctrl: mods.has('ctrl') || mods.has('command'),
    macCtrl: mods.has('macctrl'),
    alt: mods.has('alt'),
    shift: mods.has('shift'),
  };
}

function indexCommands(ext) {
  const list = [];
  for (const [name, c] of Object.entries(ext.manifest.commands || {})) {
    if (name.startsWith('_execute')) continue;
    const sk = c.suggested_key || {};
    const accel = parseAccelerator((isMac ? sk.mac : process.platform === 'linux' ? sk.linux : process.platform === 'win32' ? sk.windows : null) || sk.default);
    if (accel) list.push({ name, accel });
  }
  if (list.length) commandMap.set(ext.id, list);
  else commandMap.delete(ext.id);
}

function matches(accel, input) {
  const primary = isMac ? input.meta : input.control;
  if (input.code !== accel.code) return false;
  if (accel.ctrl !== !!primary) return false;
  if (isMac && accel.macCtrl !== !!input.control) return false;
  return accel.alt === !!input.alt && accel.shift === !!input.shift;
}

// Called for key presses in tabs; returns true when an extension command ran.
function handleInput(input, tabWebContents) {
  if (input.type !== 'keyDown' || !ses) return false;
  for (const [extId, list] of commandMap) {
    const cmd = list.find((c) => matches(c.accel, input));
    if (!cmd) continue;
    const tab = tabWebContents && !tabWebContents.isDestroyed()
      ? { id: tabWebContents.id, url: tabWebContents.getURL(), title: tabWebContents.getTitle(), active: true, highlighted: true, index: 0, pinned: false, incognito: false }
      : undefined;
    ses.serviceWorkers.startWorkerForScope(`chrome-extension://${extId}/`)
      .then((worker) => {
        registerWorkerHandlers(worker);
        // electron-chrome-extensions replaces chrome.commands with its own object whose
        // onCommand listens on "crx-commands.onCommand"; our fallback event listens on
        // "cv-compat:command". Only one of them has listeners, so send to both.
        worker.send('crx-commands.onCommand', cmd.name, tab);
        worker.send('cv-compat:command', cmd.name, tab);
      })
      .catch((err) => console.error('extension-compat: command delivery failed', err));
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- setup

// Must run BEFORE electron-chrome-extensions is created, so this preload runs
// first and can still add APIs before that library freezes `chrome`.
function setupExtensionCompat(session, d) {
  ses = session;
  deps = { ...deps, ...d };
  installsFile = path.join(app.getPath('userData'), 'extension-installs.json');
  try { installs = JSON.parse(fs.readFileSync(installsFile, 'utf8')); } catch { installs = {}; }

  // electron-chrome-web-store asks to start each MV3 worker right after loading
  // the extension, before Chromium has registered it, so the call fails
  // ("Failed to start worker for extension …") and the worker only starts later
  // on demand. Retry briefly while registration completes.
  const sw = ses.serviceWorkers;
  const startWorker = sw.startWorkerForScope.bind(sw);
  sw.startWorkerForScope = async (scope) => {
    const normalized = /^chrome-extension:\/\/[a-p]{32}$/.test(scope) ? `${scope}/` : scope;
    for (let attempt = 0; ; attempt++) {
      try { return await startWorker(normalized); } catch (err) {
        if (!normalized.startsWith('chrome-extension://') || attempt >= 10) throw err;
        await new Promise((r) => setTimeout(r, 300));
      }
    }
  };

  ses.registerPreloadScript({ id: 'convertium-compat-sw', type: 'service-worker', filePath: PRELOAD });
  ses.registerPreloadScript({ id: 'convertium-compat-frame', type: 'frame', filePath: PRELOAD });
  registerFrameHandlers();

  ses.serviceWorkers.on('running-status-changed', ({ runningStatus, versionId }) => {
    const worker = ses.serviceWorkers.getWorkerFromVersionID(versionId);
    if (!worker || !worker.scope?.startsWith('chrome-extension://')) return;
    if (runningStatus === 'starting') registerWorkerHandlers(worker);
    if (runningStatus === 'running') { registerWorkerHandlers(worker); deliverInstalled(worker); }
  });

  const exts = ses.extensions || ses;
  exts.on('extension-ready', (_e, ext) => indexCommands(ext));
  exts.on('extension-unloaded', (_e, ext) => commandMap.delete(ext.id));
  for (const ext of exts.getAllExtensions()) indexCommands(ext);
}

module.exports = {
  setupExtensionCompat,
  handleInput,
  // Forget an uninstalled extension so a reinstall gets reason: 'install'.
  forget(extId) {
    if (extId in installs) { delete installs[extId]; saveInstalls(); }
  },
  hasSidePanel: (ext) => !!ext.manifest?.side_panel?.default_path,
  openSidePanel: (extId) => HANDLERS['side-panel-open'](extId, {}),
};
