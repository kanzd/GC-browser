// Cove — a Chromium-based desktop browser by GetConvertor.
// Main process: windows, tabs (WebContentsView), DRM, extensions, downloads,
// permissions, menus, session restore and keyboard shortcuts.

const electron = require('electron');
const {
  app, BrowserWindow, WebContentsView, ipcMain, Menu, protocol, session,
  shell, dialog, clipboard, nativeTheme,
} = electron;
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { Store } = require('./store');
const { registerProtocol } = require('./internal-pages');
const { setupExtensions, openSidePanel } = require('./extensions');
const extensionCompat = require('./extension-compat');
const { APPS, getApp } = require('./apps');
const appWindows = require('./app-window');
const perf = require('./perf');
const legacy = require('./legacy');
const ai = require('./ai');
const devhub = require('./devhub');
const workspace = require('./workspace');
const localExt = require('./local-extensions');
const testlab = require('./testlab');
const devices = require('./devices');
const permissions = require('./permissions');
const screenShare = require('./screen-share');
const httpAuth = require('./http-auth');
const { trackSiteIdentity, confirmLeave } = require('./page-guards');
const C = require('./constants');

const {
  APP_NAME, BRAND_URL, SCHEME, NEWTAB_URL, HISTORY_URL, SETTINGS_URL, EXTENSIONS_URL, DEVICES_URL,
  WEB_STORE_URL, ICON, SEARCH_ENGINES, CHROME_COLORS, SLEEP_URL, isMac, isWin,
} = C;

// castLabs "Electron for Content Security" exposes `components` (Widevine CDM).
// Standard Electron does not, in which case DRM is simply unavailable.
const components = electron.components;

app.setName(APP_NAME);
// Optional separate profile directory (testing, multiple profiles).
const PROFILE_DIR = process.env.COVE_PROFILE || process.env.CONVERTIUM_PROFILE;
if (PROFILE_DIR) app.setPath('userData', path.resolve(PROFILE_DIR));
else migrateLegacyProfile();
// Low-end device tuning (Chromium switches must be set before 'ready').
perf.applyStartupFlags(app);
protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// Present a plain Chrome user agent: many sites refuse "Electron" UAs. Google's
// sign-in pages get Cove's real one instead (NATIVE_UA, see legacy.js).
const NATIVE_UA = app.userAgentFallback;
app.userAgentFallback = app.userAgentFallback
  .replace(/\sElectron\/\S+/i, '')
  .replace(/\s(cove|convertium)\/\S+/i, '');

// Web APIs Electron exposes but can't complete, because they need Chrome's own
// windows: FedCM ("Sign in with Google" one-tap) and the Payment Request sheet.
// Requests would hang or fail; without them, sites fall back the way they do in
// other browsers (Google's sign-in pop-up, the site's own card form).
app.commandLine.appendSwitch('disable-blink-features', 'FedCm');
// (Merged with any earlier --disable-features: the last one given wins.)
app.commandLine.appendSwitch('disable-features', [app.commandLine.getSwitchValue('disable-features'), 'WebPayments'].filter(Boolean).join(','));

// The browser used to be called Convertium: move that profile to the new location once.
function migrateLegacyProfile() {
  try {
    const target = app.getPath('userData');
    const legacy = path.join(app.getPath('appData'), C.LEGACY.name);
    if (!fs.existsSync(target) && fs.existsSync(legacy)) fs.renameSync(legacy, target);
  } catch { /* keep going with a fresh profile */ }
}

let store;
let ext = null; // extension support, set up once the app is ready
const controllers = new Map(); // BrowserWindow.id -> BrowserWin
let lastFocused = null;
let privateSeq = 0;

// ---------------------------------------------------------------- helpers

const engine = () => SEARCH_ENGINES[store.get('searchEngine')] || SEARCH_ENGINES.google;
const searchUrl = (q) => engine().url.replace('%s', encodeURIComponent(q));

// Turn whatever the user typed into a URL to load.
function toUrl(input) {
  const text = String(input || '').trim();
  if (!text) return NEWTAB_URL;
  if (/^convertium:/i.test(text)) return text.replace(/^convertium:/i, `${SCHEME}:`); // old internal addresses
  if (new RegExp(`^(https?|file|${SCHEME}|view-source|data|about|chrome-extension):`, 'i').test(text)) return text;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?(\/.*)?$/i.test(text)) return `http://${text}`;
  if (!/\s/.test(text) && /^[^\s/]+\.[a-z]{2,63}(:\d+)?([/?#].*)?$/i.test(text)) return `https://${text}`;
  if (/^[a-z]:\\|^\//i.test(text) && fs.existsSync(text)) return pathToFileURL(text).toString();
  return searchUrl(text);
}

function displayUrl(url) {
  if (!url || url.startsWith(NEWTAB_URL) || url.startsWith(SLEEP_URL)) return '';
  if (url.startsWith(`${SCHEME}://error/`)) {
    try { return new URL(url).searchParams.get('url') || url; } catch { return url; }
  }
  return url;
}

function uniquePath(dir, name) {
  const ext2 = path.extname(name);
  const base = path.basename(name, ext2) || 'download';
  let candidate = path.join(dir, base + ext2);
  for (let i = 1; fs.existsSync(candidate); i++) candidate = path.join(dir, `${base} (${i})${ext2}`);
  return candidate;
}

const hostOf = (url) => { try { return new URL(url).host || url; } catch { return url; } };

function controllerFor(webContents) {
  const win = BrowserWindow.fromWebContents(webContents);
  return win ? controllers.get(win.id) : null;
}

function currentController({ normalOnly = false } = {}) {
  const ok = (c) => c && !c.destroyed && (!normalOnly || !c.isPrivate);
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && ok(controllers.get(focused.id))) return controllers.get(focused.id);
  if (ok(lastFocused)) return lastFocused;
  return [...controllers.values()].find(ok) || null;
}

function openUrlSomewhere(url) {
  const c = currentController();
  if (c) {
    c.newTab(url);
    c.win.show();
    c.win.focus();
  } else {
    new BrowserWin({ urls: [url] });
  }
}

// Open one of our own pages, reusing a tab that already shows it.
function openInternal(url) {
  const c = currentController();
  if (!c) return new BrowserWin({ urls: [url] });
  const base = url.split('#')[0];
  for (const id of c.order) {
    const wc = c.tabs.get(id).view.webContents;
    if (wc.getURL().startsWith(base)) {
      if (wc.getURL() !== url) wc.loadURL(url);
      c.activate(id);
      return c;
    }
  }
  c.newTab(url);
  return c;
}

function themeColors(isPrivate) {
  if (isPrivate) return CHROME_COLORS.private;
  return nativeTheme.shouldUseDarkColors ? CHROME_COLORS.dark : CHROME_COLORS.light;
}

// ------------------------------------------------------------------- DRM

function widevineStatus() {
  if (!components) return { available: false, text: 'Not included in this build' };
  try {
    const status = components.status();
    const wv = Object.values(status).find((c) => /widevine/i.test(c.title || ''));
    if (wv?.version && wv.version !== '0.0.0.0') return { available: true, text: `Widevine ${wv.version}` };
    return { available: false, text: wv ? `Installing (${wv.status})` : 'Pending' };
  } catch {
    return { available: false, text: 'Unknown' };
  }
}

// ------------------------------------------------------------ downloads

const downloads = [];
let downloadSeq = 0;

function downloadsSnapshot() {
  return downloads.slice(0, 30).map(({ item, ...d }) => d);
}

function broadcastDownloads() {
  const snap = downloadsSnapshot();
  let received = 0;
  let total = 0;
  for (const d of downloads) {
    if (d.state === 'progressing') { received += d.received; total += d.total; }
  }
  const progress = total > 0 ? received / total : -1;
  for (const c of controllers.values()) {
    c.sendUi('downloads:state', snap);
    c.win.setProgressBar(progress);
  }
}

const pageHooks = {
  get store() { return store; },
  brandUrl: BRAND_URL,
  webStoreUrl: WEB_STORE_URL,
  engines: Object.fromEntries(Object.entries(SEARCH_ENGINES).map(([k, v]) => [k, v.name])),
  engine: () => engine(),
  about: () => ({
    version: app.getVersion(),
    chromium: process.versions.chrome,
    electron: process.versions.electron,
    drm: widevineStatus(),
    platform: `${process.platform} ${process.arch}`,
  }),
  apps: () => APPS.map(({ id, name, description, url, color, icon, category }) => ({ id, name, description, url, color, icon, category })),
  openApp: (id) => { const a = getApp(id); if (a) openUrlSomewhere(a.url); return !!a; },
  listExtensions: () => (ext ? ext.list() : []),
  extensionIcon: (id) => (ext ? ext.icon(id) : null),
  removeExtension: async (id) => { if (ext) await ext.remove(id); },
  clearData: (all) => clearBrowsingData(all),
  makeDefault: () => makeDefault(),
  openUrl: (url) => { if (url && /^(https?|chrome-extension):/.test(url)) openUrlSomewhere(url); },
  performance: () => ({ ...perf.deviceInfo(), efficient: perf.isEfficient(), sleepAfter: perf.sleepAfterMinutes(store.get('sleepAfter')) }),
  relaunch: () => { saveSession(); store.flush(); app.relaunch(); app.quit(); },
  ai,
  siteCompat: () => ({ sites: store.get('siteCompat') || {}, profiles: Object.fromEntries(Object.entries(legacy.PROFILES).map(([k, v]) => [k, v.name])) }),
  setSiteCompat: (host, id) => legacy.setSiteProfile(String(host || '').toLowerCase(), id),
  allowCertificate: (url) => legacy.allowCertificate(legacy.hostOf(url)),
  testlab: {
    readRun: (id) => testlab.readRun(id),
    runFile: (id, f) => testlab.runFile(id, f),
    acceptBaseline: (run, test) => testlab.acceptBaseline(run, test),
    downloadReport: (id) => testlab.downloadReport(id, BrowserWindow.getFocusedWindow()),
  },
  devices: {
    profiles: () => ({ profiles: devices.PROFILES, defaults: devices.DEFAULT_DEVICES }),
    start: (url, opts) => devices.start(url, opts),
    get: (id) => devices.get(id),
    file: (id, f) => devices.file(id, f),
    review: (id) => devices.startReview(id),
    cancelReview: (id) => devices.cancelReview(id),
  },
  openSettings: (hash) => openInternal(`${SETTINGS_URL}${/^#?\w+$/.test(hash || '') ? `#${String(hash).replace(/^#/, '')}` : ''}`),
  installExtensionFile: () => localExt.installFromFile(session.defaultSession, BrowserWindow.getFocusedWindow()),
  loadUnpackedExtension: () => localExt.loadUnpacked(session.defaultSession, BrowserWindow.getFocusedWindow()),
};

// The browser window a page belongs to: a tab's window, or a pop-up itself.
function windowFor(wc) {
  if (!wc || wc.isDestroyed()) return null;
  const c = controllerFor(wc);
  if (c && !c.win.isDestroyed()) return c.win;
  const w = BrowserWindow.fromWebContents(wc);
  return w && !w.isDestroyed() ? w : null;
}

function setupSession(ses, isPrivate) {
  registerProtocol(ses, isPrivate, pageHooks);
  legacy.attachSession(ses);
  if (!isPrivate) testlab.attachSession(ses); // Dev-mode recorder (idle unless a site is in Dev mode)
  permissions.attach(ses, { persist: !isPrivate, windowFor, displayCapture: (wc, details) => screenShare.consent(wc, details, windowFor) });
  screenShare.attach(ses, { windowFor });

  ses.on('will-download', (_e, item) => {
    const savePath = uniquePath(app.getPath('downloads'), item.getFilename());
    item.setSavePath(savePath);
    const d = {
      id: ++downloadSeq, filename: path.basename(savePath), path: savePath, url: item.getURL(),
      received: 0, total: item.getTotalBytes(), state: 'progressing', item,
    };
    downloads.unshift(d);
    item.on('updated', (_ev, state) => {
      d.received = item.getReceivedBytes();
      d.total = item.getTotalBytes();
      d.state = state === 'interrupted' ? 'interrupted' : item.isPaused() ? 'paused' : 'progressing';
      broadcastDownloads();
    });
    item.once('done', (_ev, state) => {
      d.state = state; // completed | cancelled | interrupted
      d.received = item.getReceivedBytes();
      d.item = null;
      broadcastDownloads();
      if (state === 'completed' && isMac) app.dock?.downloadFinished(savePath);
    });
    broadcastDownloads();
  });
}

// ------------------------------------------------------- session restore

let sessionTimer = null;
function saveSessionSoon() {
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(saveSession, 1000);
}
function saveSession() {
  clearTimeout(sessionTimer);
  if (!store) return;
  const wins = [...controllers.values()]
    .filter((c) => !c.isPrivate && !c.destroyed && !c.closing)
    .map((c) => c.order.map((id) => c.tabUrl(c.tabs.get(id))).filter((u) => u && !u.startsWith(`${SCHEME}://error`)))
    .filter((urls) => urls.length);
  // Closing the last window keeps the previous snapshot so it can be restored.
  if (wins.length) store.set('session', wins);
}

// ------------------------------------------------------------- windows

class BrowserWin {
  constructor({ urls, isPrivate = false } = {}) {
    this.isPrivate = isPrivate;
    this.destroyed = false;
    this.closing = false;
    if (isPrivate) {
      this.session = session.fromPartition(`incognito-${++privateSeq}`); // no "persist:" => in-memory only
      setupSession(this.session, true);
    } else {
      this.session = session.defaultSession;
    }
    this.tabs = new Map();
    this.order = [];
    this.activeId = null;
    this.chromeHeight = 88;
    this.htmlFullscreen = false;
    this.closedTabs = [];
    this.uiReady = false;
    this.pendingUrls = urls?.length ? urls : [store.get('homepage') || NEWTAB_URL];

    const colors = themeColors(isPrivate);
    const chromeOpts = isMac
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 13 } }
      : isWin
        ? { titleBarStyle: 'hidden', titleBarOverlay: { color: colors.bg, symbolColor: colors.symbol, height: 40 } }
        : {};

    this.win = new BrowserWindow({
      width: 1320,
      height: 860,
      minWidth: 520,
      minHeight: 360,
      title: APP_NAME,
      backgroundColor: colors.bg,
      autoHideMenuBar: true,
      show: false,
      icon: fs.existsSync(ICON) ? ICON : undefined,
      ...chromeOpts,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        // The browser UI is our own local page. Its preload needs Node's
        // require() for the extension toolbar, so it isn't sandboxed; web
        // content in tabs always is.
        sandbox: false,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    controllers.set(this.win.id, this);
    lastFocused = this;

    this.win.loadFile(path.join(__dirname, '..', 'ui', 'index.html'), {
      query: { platform: process.platform, private: isPrivate ? '1' : '0' },
    });
    this.win.once('ready-to-show', () => this.win.show());

    attachShortcuts(this.win.webContents);
    if (process.env.COVE_DEBUG || process.env.CONVERTIUM_DEBUG) {
      this.win.webContents.on('console-message', (e) => console.log('[ui]', e.level, e.message));
    }
    this.win.webContents.on('will-navigate', (e) => e.preventDefault()); // UI never navigates
    this.win.on('resize', () => this.layout());
    this.win.on('focus', () => { lastFocused = this; });
    this.win.on('enter-full-screen', () => { this.sendUi('ui:fullscreen', true); this.layout(); });
    this.win.on('leave-full-screen', () => { this.sendUi('ui:fullscreen', false); this.layout(); });
    this.win.on('close', () => {
      if (this.isPrivate) return;
      const othersOpen = [...controllers.values()].some((c) => c !== this && !c.isPrivate && !c.closing);
      if (othersOpen) this.closing = true;
      saveSession();
    });
    this.win.on('closed', () => this.dispose());
  }

  dispose() {
    this.destroyed = true;
    controllers.delete(this.win.id);
    this.devhub?.dispose();
    this.devhub = null;
    for (const tab of this.tabs.values()) {
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    }
    this.tabs.clear();
    if (lastFocused === this) lastFocused = null;
  }

  onUiReady() {
    if (this.uiReady) return;
    this.uiReady = true;
    // Only the first tab loads now; the rest load when first opened (saves memory on restore).
    this.pendingUrls.forEach((u, i) => this.newTab(u, { active: i === 0, lazy: i > 0 }));
    this.sendUi('ui:prefs', uiPrefs());
    this.sendUi('downloads:state', downloadsSnapshot());
    this.sendBookmarks();
  }

  sendUi(channel, ...args) {
    if (!this.destroyed && !this.win.webContents.isDestroyed()) this.win.webContents.send(channel, ...args);
  }

  sendBookmarks() {
    this.sendUi('bookmarks:state', { bookmarks: store.get('bookmarks'), show: store.get('showBookmarksBar') });
  }

  applyTheme() {
    if (this.destroyed) return;
    const colors = themeColors(this.isPrivate);
    this.win.setBackgroundColor(colors.bg);
    if (isWin) this.win.setTitleBarOverlay({ color: colors.bg, symbolColor: colors.symbol, height: 40 });
  }

  get active() {
    return this.tabs.get(this.activeId) || null;
  }

  // Real URL of a tab, even if it is asleep or hasn't loaded yet.
  tabUrl(tab) {
    return tab.sleeping?.url || tab.pendingUrl || tab.view.webContents.getURL() || tab.url;
  }

  newTab(url = NEWTAB_URL, { active = true, index, lazy = false, adopt = null } = {}) {
    // `adopt`: the options Chromium created for a page opened with window.open(); the
    // new tab hosts that page so it keeps its link (window.opener) to the page that opened it.
    const view = adopt ? new WebContentsView(adopt) : new WebContentsView({
      webPreferences: {
        session: this.session,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: true,
      },
    });
    view.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#1b1c20' : '#ffffff');
    const wc = view.webContents;
    const tab = { id: wc.id, view, title: 'New Tab', url, favicon: null, loading: true, audible: false, crashed: false, lastActive: Date.now() };
    this.tabs.set(tab.id, tab);
    const at = index ?? (this.active ? this.order.indexOf(this.activeId) + 1 : this.order.length);
    this.order.splice(Math.min(at, this.order.length), 0, tab.id);
    this.wireTab(tab);
    if (!this.isPrivate && ext) {
      // addTab can call back into selectTab; tab activation is decided below.
      this.suppressSelect = true;
      try { ext.extensions.addTab(wc, this.win); } finally { this.suppressSelect = false; }
    }
    if (lazy && !(active || !this.activeId)) {
      tab.pendingUrl = toUrl(url);
      tab.loading = false;
      tab.title = displayUrl(tab.pendingUrl) ? hostOf(tab.pendingUrl) : 'New Tab';
    } else if (!adopt) {
      wc.loadURL(toUrl(url));
    }
    if (active || !this.activeId) this.activate(tab.id);
    else this.sendState();
    return tab;
  }

  // Sleeping tabs: navigate a background tab to a tiny internal page so its
  // renderer process (and memory) is released; restore on activation.
  sleepTab(tab) {
    if (!tab || tab.id === this.activeId || tab.sleeping || tab.pendingUrl || tab.audible || tab.loading) return false;
    const wc = tab.view.webContents;
    const url = wc.getURL();
    if (!/^(https?|file):/.test(url) || (this.devhub?.open && this.devhub.wc === wc)) return false;
    tab.sleeping = { url, title: tab.title, favicon: tab.favicon };
    wc.loadURL(SLEEP_URL);
    this.sendState();
    return true;
  }

  wakeTab(tab) {
    const wc = tab.view.webContents;
    if (tab.pendingUrl) {
      const u = tab.pendingUrl;
      tab.pendingUrl = null;
      wc.loadURL(u);
      return;
    }
    if (!tab.sleeping) return;
    const { url } = tab.sleeping;
    tab.sleeping = null;
    const nh = wc.navigationHistory;
    const i = nh.getActiveIndex();
    if (i > 0 && nh.getEntryAtIndex(i - 1)?.url === url) { tab.dropSleepEntry = true; nh.goBack(); } else wc.loadURL(url);
  }

  wireTab(tab) {
    const wc = tab.view.webContents;
    attachShortcuts(wc);

    wc.on('page-title-updated', (_e, title) => {
      if (tab.sleeping) return;
      tab.title = title;
      if (!this.isPrivate) store.updateHistoryTitle(wc.getURL(), title);
      this.sendState();
    });
    wc.on('page-favicon-updated', (_e, favicons) => { if (tab.sleeping) return; tab.favicon = favicons[0] || null; this.sendState(); });
    wc.on('did-start-loading', () => {
      tab.loading = true;
      if (tab.crashed) { tab.crashed = false; this.layout(); }
      this.sendState();
    });
    wc.on('did-stop-loading', () => { tab.loading = false; tab.url = wc.getURL(); this.sendState(); });
    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      if (!details.url.startsWith(SLEEP_URL)) tab.favicon = null;
    });
    trackSiteIdentity(wc, legacy.userAgentFor);
    confirmLeave(wc, windowFor);
    const onNav = (url) => {
      if (url.startsWith(SLEEP_URL)) return;
      tab.url = url;
      if (!this.isPrivate) { store.addHistory(url, wc.getTitle()); saveSessionSoon(); }
      this.sendState();
    };
    wc.on('did-navigate', (_e, url) => onNav(url));
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => { if (isMainFrame) { onNav(url); testlab.onInPageNav(wc, url); } });
    wc.on('console-message', (...args) => testlab.onConsole(wc, ...args));
    wc.on('audio-state-changed', (e) => { tab.audible = e.audible; this.sendState(); });

    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      // -3 = aborted (user stopped / navigated away). Ignore.
      if (!isMainFrame || code === -3 || url.startsWith(`${SCHEME}://error`)) return;
      tab.failedUrl = url;
      wc.loadURL(`${SCHEME}://error/?${new URLSearchParams({ url, code: String(code), desc })}`);
    });
    wc.on('did-finish-load', () => {
      if (tab.dropSleepEntry) {
        // Woken from sleep: remove the sleeping page from forward history.
        tab.dropSleepEntry = false;
        const nh = wc.navigationHistory;
        try { const i = nh.getActiveIndex(); if (nh.getEntryAtIndex(i + 1)?.url.startsWith(SLEEP_URL)) nh.removeEntryAtIndex(i + 1); } catch { /* ignore */ }
      }
      // Drop the blank failed entry so "Back" from an error page works naturally.
      if (!wc.getURL().startsWith(`${SCHEME}://error`) || !tab.failedUrl) return;
      const nh = wc.navigationHistory;
      try {
        const idx = nh.getActiveIndex();
        if (idx > 0 && nh.getEntryAtIndex(idx - 1)?.url === tab.failedUrl) nh.removeEntryAtIndex(idx - 1);
      } catch { /* harmless */ }
      tab.failedUrl = null;
    });
    wc.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return;
      tab.crashed = true;
      tab.loading = false;
      tab.title = 'Page crashed';
      this.layout();
      this.sendState();
    });

    // Pages opened with window.open() keep their link to the opener (window.opener /
    // postMessage), which sign-in flows ("Sign in with Google", Microsoft, Apple, GitHub)
    // and payment pop-ups depend on. A request for a sized window becomes a pop-up
    // window, like in Chrome; everything else opens as a tab.
    wc.setWindowOpenHandler(({ url, disposition }) => {
      if (disposition === 'new-window') {
        return {
          action: 'allow',
          createWindow: (options) => createPopup(options, {
            minWidth: 320, minHeight: 240, backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1c20' : '#ffffff',
          }),
        };
      }
      if (disposition === 'foreground-tab' || disposition === 'background-tab' || disposition === 'default') {
        return {
          action: 'allow',
          createWindow: (options) => this.newTab(url, { active: disposition !== 'background-tab', adopt: options }).view.webContents,
        };
      }
      return { action: 'deny' };
    });

    wc.on('enter-html-full-screen', () => {
      this.htmlFullscreen = true;
      this.wasFullScreen = this.win.isFullScreen();
      if (!this.wasFullScreen) this.win.setFullScreen(true);
      this.layout();
    });
    wc.on('leave-html-full-screen', () => {
      this.htmlFullscreen = false;
      if (!this.wasFullScreen) this.win.setFullScreen(false);
      this.layout();
    });

    wc.on('found-in-page', (_e, result) => this.sendUi('find:result', result));
    wc.on('zoom-changed', (_e, dir) => {
      const lvl = wc.getZoomLevel() + (dir === 'in' ? 0.5 : -0.5);
      wc.setZoomLevel(Math.max(-8, Math.min(9, lvl)));
      this.sendState();
    });
    wc.on('context-menu', (_e, params) => this.pageContextMenu(tab, params));
  }

  activate(id) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const prev = this.active;
    if (prev && prev.id !== id) {
      prev.view.webContents.stopFindInPage('clearSelection');
      this.win.contentView.removeChildView(prev.view);
    }
    if (prev) prev.lastActive = Date.now();
    this.activeId = id;
    tab.lastActive = Date.now();
    this.win.contentView.addChildView(tab.view);
    this.layout();
    if (tab.sleeping || tab.pendingUrl) this.wakeTab(tab);
    this.devhub?.onTabChanged(tab.view.webContents);
    if (!this.isPrivate && ext) ext.extensions.selectTab(tab.view.webContents);
    if (!displayUrl(tab.url)) this.sendUi('ui:focus-address');
    else tab.view.webContents.focus();
    this.sendState();
  }

  closeTab(id) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const idx = this.order.indexOf(id);
    const url = this.tabUrl(tab);
    this.devhub?.onTabClosed(id);
    if (url && !url.startsWith(NEWTAB_URL)) {
      this.closedTabs.push({ url, index: idx });
      if (this.closedTabs.length > 25) this.closedTabs.shift();
    }
    this.order.splice(idx, 1);
    this.tabs.delete(id);
    if (this.activeId === id) {
      this.win.contentView.removeChildView(tab.view);
      this.activeId = null;
    }
    tab.view.webContents.close();
    if (this.order.length === 0) {
      this.win.close();
      return;
    }
    if (this.activeId === null) this.activate(this.order[Math.min(idx, this.order.length - 1)]);
    else this.sendState();
    if (!this.isPrivate) saveSessionSoon();
  }

  reopenClosedTab() {
    const last = this.closedTabs.pop();
    if (last) this.newTab(last.url, { index: last.index });
  }

  moveTab(id, toIndex) {
    const from = this.order.indexOf(id);
    if (from < 0) return;
    this.order.splice(from, 1);
    this.order.splice(Math.max(0, Math.min(toIndex, this.order.length)), 0, id);
    this.sendState();
    if (!this.isPrivate) saveSessionSoon();
  }

  cycleTab(delta) {
    if (this.order.length < 2) return;
    const i = this.order.indexOf(this.activeId);
    this.activate(this.order[(i + delta + this.order.length) % this.order.length]);
  }

  selectTabNumber(n) {
    const id = n === 9 ? this.order[this.order.length - 1] : this.order[n - 1];
    if (id) this.activate(id);
  }

  layout() {
    const tab = this.active;
    if (!tab || this.destroyed) return;
    const [width, height] = this.win.getContentSize();
    tab.view.setVisible(!tab.crashed);
    if (this.htmlFullscreen) { tab.view.setBounds({ x: 0, y: 0, width, height }); return; }
    const dock = this.devhub?.open ? this.devhub.width : 0;
    const h = Math.max(0, height - this.chromeHeight);
    tab.view.setBounds({ x: 0, y: this.chromeHeight, width: width - dock, height: h });
    if (dock) this.devhub.layout(width - dock, this.chromeHeight, h);
  }

  toggleDevHub(force) {
    if (!this.devhub) this.devhub = devhub.create(this);
    this.devhub.toggle(force);
  }

  showTests() {
    if (!this.devhub) this.devhub = devhub.create(this);
    this.devhub.showPane('tests');
  }

  // Devices view for the current page (or an empty one for internal pages).
  openDevices(url) {
    const u = url || (this.active ? this.tabUrl(this.active) : '');
    this.newTab(/^https?:/.test(u) ? `${DEVICES_URL}?url=${encodeURIComponent(u)}` : DEVICES_URL);
  }

  navigate(input) {
    const tab = this.active;
    if (!tab) return;
    tab.view.webContents.loadURL(toUrl(input));
    tab.view.webContents.focus();
  }

  sendState() {
    if (this.destroyed) return;
    const tabs = this.order.map((id) => {
      const t = this.tabs.get(id);
      const wc = t.view.webContents;
      const url = t.sleeping?.url || t.pendingUrl || t.url || wc.getURL();
      return {
        id,
        sleeping: !!(t.sleeping || t.pendingUrl),
        title: t.sleeping?.title || t.title || displayUrl(url) || 'New Tab',
        url: displayUrl(url),
        internal: url.startsWith(`${SCHEME}://`) && !url.startsWith(`${SCHEME}://error`),
        secure: url.startsWith('https://'),
        favicon: t.sleeping ? t.sleeping.favicon : t.favicon,
        loading: t.loading && !t.sleeping,
        crashed: t.crashed,
        audible: t.audible,
        muted: wc.isAudioMuted(),
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
        bookmarked: store.isBookmarked(url),
        devMode: !this.isPrivate && testlab.isDevUrl(url),
        zoom: Math.round(wc.getZoomFactor() * 100),
      };
    });
    this.sendUi('tabs:state', { tabs, activeId: this.activeId, isPrivate: this.isPrivate });
    const t = this.active;
    this.win.setTitle(t ? `${t.title || 'New Tab'} — ${APP_NAME}${this.isPrivate ? ' (Private)' : ''}` : APP_NAME);
  }

  zoom(dir) {
    const wc = this.active?.view.webContents;
    if (!wc) return;
    if (dir === 0) wc.setZoomLevel(0);
    else wc.setZoomLevel(Math.max(-8, Math.min(9, wc.getZoomLevel() + dir * 0.5)));
    this.sendState();
  }

  popup(template) {
    Menu.buildFromTemplate(template).popup({ window: this.win });
  }

  tabContextMenu(id) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const wc = tab.view.webContents;
    const idx = this.order.indexOf(id);
    this.popup([
      { label: 'New Tab to the Right', click: () => this.newTab(NEWTAB_URL, { index: idx + 1 }) },
      { type: 'separator' },
      { label: 'Reload', click: () => (tab.sleeping || tab.pendingUrl ? this.wakeTab(tab) : wc.reload()) },
      { label: 'Duplicate', click: () => this.newTab(this.tabUrl(tab), { index: idx + 1 }) },
      { label: 'Put Tab to Sleep', enabled: id !== this.activeId && !tab.sleeping && !tab.pendingUrl, click: () => this.sleepTab(tab) },
      { label: wc.isAudioMuted() ? 'Unmute Site' : 'Mute Site', click: () => { wc.setAudioMuted(!wc.isAudioMuted()); this.sendState(); } },
      { label: 'Copy Link', click: () => clipboard.writeText(wc.getURL()) },
      { type: 'separator' },
      { label: 'Close', click: () => this.closeTab(id) },
      { label: 'Close Other Tabs', enabled: this.order.length > 1, click: () => this.order.filter((x) => x !== id).forEach((x) => this.closeTab(x)) },
      { label: 'Close Tabs to the Right', enabled: idx < this.order.length - 1, click: () => this.order.slice(idx + 1).forEach((x) => this.closeTab(x)) },
    ]);
  }

  pageContextMenu(tab, p) {
    const wc = tab.view.webContents;
    const items = [];
    const sep = () => { if (items.length && items[items.length - 1].type !== 'separator') items.push({ type: 'separator' }); };

    if (p.misspelledWord) {
      for (const s of p.dictionarySuggestions.slice(0, 5)) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
      items.push({ label: 'Add to Dictionary', click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) });
      sep();
    }
    if (p.linkURL) {
      items.push(
        { label: 'Open Link in New Tab', click: () => this.newTab(p.linkURL, { active: false, index: this.order.indexOf(tab.id) + 1 }) },
        { label: 'Open Link in New Window', click: () => new BrowserWin({ urls: [p.linkURL], isPrivate: this.isPrivate }) },
        { label: 'Open Link in Private Window', click: () => new BrowserWin({ urls: [p.linkURL], isPrivate: true }) },
        { type: 'separator' },
        { label: 'Save Link As…', click: () => wc.downloadURL(p.linkURL) },
        { label: 'Copy Link Address', click: () => clipboard.writeText(p.linkURL) },
      );
      sep();
    }
    if (p.mediaType === 'image' && p.srcURL) {
      items.push(
        { label: 'Open Image in New Tab', click: () => this.newTab(p.srcURL, { active: false }) },
        { label: 'Save Image As…', click: () => wc.downloadURL(p.srcURL) },
        { label: 'Copy Image', click: () => wc.copyImageAt(p.x, p.y) },
        { label: 'Copy Image Address', click: () => clipboard.writeText(p.srcURL) },
      );
      sep();
    }
    if ((p.mediaType === 'video' || p.mediaType === 'audio') && p.srcURL && !p.srcURL.startsWith('blob:')) {
      items.push(
        { label: 'Open in New Tab', click: () => this.newTab(p.srcURL, { active: false }) },
        { label: 'Save As…', click: () => wc.downloadURL(p.srcURL) },
      );
      sep();
    }
    if (p.isEditable) {
      const f = p.editFlags;
      items.push(
        { role: 'undo', enabled: f.canUndo },
        { role: 'redo', enabled: f.canRedo },
        { type: 'separator' },
        { role: 'cut', enabled: f.canCut },
        { role: 'copy', enabled: f.canCopy },
        { role: 'paste', enabled: f.canPaste },
        { role: 'pasteAndMatchStyle', label: 'Paste as Plain Text', enabled: f.canPaste },
        { role: 'selectAll', enabled: f.canSelectAll },
      );
      sep();
    } else if (p.selectionText) {
      const snippet = p.selectionText.trim().replace(/\s+/g, ' ');
      items.push(
        { role: 'copy' },
        { label: `Search ${engine().name} for “${snippet.length > 30 ? snippet.slice(0, 30) + '…' : snippet}”`, click: () => this.newTab(searchUrl(snippet)) },
      );
      sep();
    }
    if (!p.linkURL && !p.selectionText && !p.isEditable && p.mediaType === 'none') {
      items.push(
        { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
        { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
        { label: 'Reload', click: () => wc.reload() },
        { type: 'separator' },
        { label: 'Save Page As…', click: () => savePage(this) },
        { label: 'Print…', click: () => wc.print() },
        { label: 'View Page Source', click: () => this.newTab(`view-source:${wc.getURL()}`) },
      );
      sep();
    }
    if (!this.isPrivate && ext) {
      const extItems = ext.extensions.getContextMenuItems(wc, p);
      if (extItems.length) { items.push(...extItems); sep(); }
    }
    items.push({ label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) });
    this.popup(items);
  }

  mainMenu() {
    const wc = this.active?.view.webContents;
    const zoom = wc ? Math.round(wc.getZoomFactor() * 100) : 100;
    this.popup([
      { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => this.newTab() },
      { label: 'New Window', accelerator: 'CmdOrCtrl+N', click: () => new BrowserWin() },
      { label: 'New Private Window', accelerator: 'CmdOrCtrl+Shift+N', click: () => new BrowserWin({ isPrivate: true }) },
      { type: 'separator' },
      { label: 'History', accelerator: 'CmdOrCtrl+H', click: () => openInternal(HISTORY_URL) },
      { label: 'Downloads', click: () => downloadsMenu(this) },
      { label: 'Bookmarks', submenu: bookmarksSubmenu() },
      { label: 'GetConvertor Apps', submenu: appsSubmenu() },
      { label: 'Extensions', submenu: extensionsSubmenu(this) },
      { type: 'separator' },
      {
        label: `Zoom  ${zoom}%`,
        submenu: [
          { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => this.zoom(1) },
          { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => this.zoom(-1) },
          { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => this.zoom(0) },
        ],
      },
      { label: 'Find…', accelerator: 'CmdOrCtrl+F', click: () => this.sendUi('find:open') },
      { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: () => wc?.print() },
      { label: 'Save Page As…', accelerator: 'CmdOrCtrl+S', click: () => savePage(this) },
      { label: 'Developer Hub', accelerator: 'CmdOrCtrl+Shift+E', click: () => this.toggleDevHub() },
      { label: 'View on Devices', accelerator: 'CmdOrCtrl+Shift+M', click: () => this.openDevices() },
      { label: 'Developer Tools', accelerator: isMac ? 'Alt+Cmd+I' : 'F12', click: () => wc?.toggleDevTools() },
      { type: 'separator' },
      { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: () => openInternal(SETTINGS_URL) },
      { label: 'Help', submenu: [
        { label: 'Visit GetConvertor', click: () => this.newTab(BRAND_URL) },
        { label: `About ${APP_NAME}`, click: () => openInternal(`${SETTINGS_URL}#about`) },
      ] },
      { type: 'separator' },
      { label: isMac ? `Quit ${APP_NAME}` : 'Exit', click: () => app.quit() },
    ]);
  }
}

// --------------------------------------------------------- shared menus

function bookmarksSubmenu() {
  const c = currentController();
  const bms = store.get('bookmarks');
  const items = [
    { label: 'Bookmark This Page', accelerator: 'CmdOrCtrl+D', enabled: !!c?.active, click: () => toggleBookmark(currentController()) },
    { label: 'Show Bookmarks Bar', type: 'checkbox', accelerator: 'CmdOrCtrl+Shift+B', checked: store.get('showBookmarksBar'), click: (mi) => store.set('showBookmarksBar', mi.checked) },
    { type: 'separator' },
  ];
  if (!bms.length) items.push({ label: 'No bookmarks yet', enabled: false });
  for (const b of bms.slice(-40)) {
    items.push({ label: (b.title || b.url).slice(0, 60), click: () => openUrlSomewhere(b.url) });
  }
  return items;
}

function extensionsSubmenu(c) {
  if (c?.isPrivate) return [{ label: 'Extensions are off in private windows', enabled: false }];
  const list = ext ? ext.list() : [];
  return [
    { label: 'Manage Extensions', click: () => openInternal(EXTENSIONS_URL) },
    { label: 'Visit Chrome Web Store', click: () => openUrlSomewhere(WEB_STORE_URL) },
    ...(list.length ? [{ type: 'separator' }] : []),
    ...list.slice(0, 20).map((e) => ({
      label: e.name,
      submenu: [
        ...(e.hasSidePanel ? [{ label: 'Open Side Panel', click: () => openSidePanel(e.id).catch(() => {}) }] : []),
        ...(e.optionsUrl ? [{ label: 'Options', click: () => openUrlSomewhere(e.optionsUrl) }] : []),
        { label: 'Remove…', click: () => confirmRemoveExtension(e) },
      ],
    })),
  ];
}

async function confirmRemoveExtension(e) {
  const win = BrowserWindow.getFocusedWindow();
  const opts = { type: 'question', buttons: ['Remove', 'Cancel'], defaultId: 1, cancelId: 1, message: `Remove "${e.name}"?`, noLink: true };
  const { response } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
  if (response === 0) await ext?.remove(e.id);
}

function downloadsMenu(c) {
  const items = [];
  if (!downloads.length) items.push({ label: 'No downloads yet', enabled: false });
  for (const d of downloads.slice(0, 15)) {
    const pct = d.total > 0 ? Math.floor((d.received / d.total) * 100) : null;
    const status = {
      progressing: pct === null ? 'Downloading…' : `${pct}%`,
      paused: 'Paused',
      completed: 'Done',
      cancelled: 'Cancelled',
      interrupted: 'Failed',
    }[d.state];
    const sub = [];
    if (d.state === 'completed') {
      sub.push({ label: 'Open', click: () => shell.openPath(d.path) });
      sub.push({ label: isMac ? 'Show in Finder' : 'Show in Folder', click: () => shell.showItemInFolder(d.path) });
    }
    if (d.item && d.state === 'progressing') sub.push({ label: 'Pause', click: () => d.item?.pause() });
    if (d.item && (d.state === 'paused' || (d.state === 'interrupted' && d.item.canResume()))) sub.push({ label: 'Resume', click: () => d.item?.resume() });
    if (d.item) sub.push({ label: 'Cancel', click: () => d.item?.cancel() });
    sub.push({ label: 'Copy Download Link', click: () => clipboard.writeText(d.url) });
    items.push({ label: `${d.filename}  —  ${status}`, submenu: sub });
  }
  items.push({ type: 'separator' }, { label: 'Open Downloads Folder', click: () => shell.openPath(app.getPath('downloads')) });
  c.popup(items);
}

const uiPrefs = () => ({ reduceMotion: !!store.get('reduceMotion') || perf.isEfficient() });

// Pop-up windows opened by pages (sign-in, payment and share dialogs). The title
// always shows the site's address, so you can see where you're signing in.
// Cove creates pop-ups itself (rather than letting Electron do it) so they are wired
// up before their first page starts loading.
function createPopup(options, extra = {}) {
  const popup = new BrowserWindow({ ...options, autoHideMenuBar: true, icon: ICON, ...extra });
  wirePopup(popup);
  return popup.webContents;
}

function wirePopup(popup) {
  const wc = popup.webContents;
  trackSiteIdentity(wc, legacy.userAgentFor);
  confirmLeave(wc, windowFor);
  const label = () => {
    const host = hostOf(wc.getURL()) || 'about:blank';
    const title = wc.getTitle();
    popup.setTitle(title && title !== wc.getURL() ? `${host} — ${title}` : host);
  };
  wc.on('page-title-updated', (e) => { e.preventDefault(); label(); });
  wc.on('did-navigate', label);
  wc.setWindowOpenHandler(({ disposition }) => ({
    action: 'allow',
    createWindow: (options) => createPopup(options, disposition === 'new-window' ? {} : { width: 1100, height: 800 }),
  }));
  label();
}

// Site menu (click the icon left of the address): compatibility mode for old sites.
function siteMenu(c) {
  const tab = c.active;
  if (!tab) return;
  const url = c.tabUrl(tab);
  if (!/^https?:/.test(url)) return;
  const host = legacy.hostOf(url);
  const current = legacy.profileFor(host);
  const setMode = (id) => { legacy.setSiteProfile(host, id); if (tab.sleeping || tab.pendingUrl) c.wakeTab(tab); else tab.view.webContents.reload(); };
  const origin = new URL(url).origin;
  const granted = permissions.list(c.session, origin);
  c.popup([
    { label: host, enabled: false },
    { label: url.startsWith('https:') ? 'Connection is secure' : 'Connection is not secure', enabled: false },
    { type: 'separator' },
    {
      label: 'Permissions',
      submenu: granted.length
        ? [
          ...granted.map((g) => ({ label: `${g.name}: ${g.allow ? 'Allowed' : 'Blocked'}`, enabled: false })),
          { type: 'separator' },
          { label: 'Reset Permissions (ask again)', click: () => permissions.resetOrigin(c.session, origin) },
        ]
        : [{ label: 'This site hasn\'t asked for any permissions', enabled: false }],
    },
    {
      label: 'Compatibility Mode (for older sites)',
      submenu: [
        { label: 'Off — modern browser', type: 'radio', checked: !current, click: () => setMode(null) },
        { type: 'separator' },
        ...Object.entries(legacy.PROFILES).map(([id, p]) => ({ label: `Identify as ${p.name}`, type: 'radio', checked: current === id, click: () => setMode(id) })),
      ],
    },
    { label: 'Compatibility Settings…', click: () => openInternal(`${SETTINGS_URL}#compat`) },
    { type: 'separator' },
    { label: 'View on Devices…', click: () => c.openDevices(url) },
    {
      label: 'Dev Mode (Test Lab)', type: 'checkbox', checked: testlab.isDevUrl(url), enabled: !c.isPrivate,
      click: (mi) => { testlab.setDevMode(url, mi.checked); if (mi.checked) c.showTests(); },
    },
  ]);
}

// Put background tabs to sleep after inactivity; in efficiency mode also cap awake tabs.
function sleepIdleTabs() {
  const minutes = perf.sleepAfterMinutes(store.get('sleepAfter'));
  const now = Date.now();
  const background = [];
  for (const c of controllers.values()) for (const t of c.tabs.values()) if (t.id !== c.activeId) background.push([c, t]);
  if (minutes) for (const [c, t] of background) if (!t.sleeping && !t.pendingUrl && now - t.lastActive > minutes * 60000) c.sleepTab(t);
  const cap = perf.maxAwakeTabs();
  if (cap) {
    const awake = background.filter(([, t]) => !t.sleeping && !t.pendingUrl).sort((a, b) => a[1].lastActive - b[1].lastActive);
    while (awake.length > cap) { const [c, t] = awake.shift(); c.sleepTab(t); }
  }
}

function toggleBookmark(c) {
  const tab = c?.active;
  if (!tab) return;
  const wc = tab.view.webContents;
  store.toggleBookmark(wc.getURL(), wc.getTitle(), tab.favicon);
}

async function savePage(c) {
  const wc = c?.active?.view.webContents;
  if (!wc) return;
  const name = (wc.getTitle() || 'page').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 100);
  const { canceled, filePath } = await dialog.showSaveDialog(c.win, {
    defaultPath: path.join(app.getPath('downloads'), `${name}.html`),
    filters: [{ name: 'Web Page, Complete', extensions: ['html', 'htm'] }],
  });
  if (!canceled && filePath) wc.savePage(filePath, 'HTMLComplete').catch((err) => dialog.showErrorBox('Save failed', String(err)));
}

async function openFile(c) {
  const { canceled, filePaths } = await dialog.showOpenDialog(c?.win, {
    properties: ['openFile'],
    filters: [{ name: 'Web & documents', extensions: ['html', 'htm', 'pdf', 'svg', 'txt', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'json', 'xml'] }, { name: 'All Files', extensions: ['*'] }],
  });
  if (!canceled && filePaths[0]) openUrlSomewhere(pathToFileURL(filePaths[0]).toString());
}

async function clearBrowsingData(all) {
  store.clearHistory();
  if (all) {
    const ses = session.defaultSession;
    await ses.clearStorageData();
    await ses.clearCache();
    await ses.clearAuthCache();
  }
  return true;
}

function makeDefault() {
  const ok = app.setAsDefaultProtocolClient('http') && app.setAsDefaultProtocolClient('https');
  if (isWin) shell.openExternal('ms-settings:defaultapps');
  return ok;
}

// ------------------------------------------------------------ shortcuts

// Menu accelerators cover the main shortcuts. These are the extras that
// either can't be menu accelerators everywhere or have no menu entry.
function attachShortcuts(wc) {
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const c = controllerFor(wc);
    if (!c) return;
    // Extension keyboard shortcuts (chrome.commands), normal windows only.
    if (!c.isPrivate && ext && extensionCompat.handleInput(input, c.active?.view.webContents)) {
      event.preventDefault();
      return;
    }
    const mod = isMac ? input.meta : input.control;
    const key = input.key;
    let handled = true;

    if (input.control && key === 'Tab') c.cycleTab(input.shift ? -1 : 1);
    else if (input.control && !input.shift && key === 'PageDown') c.cycleTab(1);
    else if (input.control && !input.shift && key === 'PageUp') c.cycleTab(-1);
    else if (isMac && input.meta && input.alt && key === 'ArrowRight') c.cycleTab(1);
    else if (isMac && input.meta && input.alt && key === 'ArrowLeft') c.cycleTab(-1);
    else if (mod && !input.shift && !input.alt && /^[1-9]$/.test(key)) c.selectTabNumber(Number(key));
    else if (key === 'F5' && !mod) c.active?.view.webContents.reload();
    else if (key === 'F5' && mod) c.active?.view.webContents.reloadIgnoringCache();
    else if (key === 'F6' || (!isMac && input.alt && !mod && key.toLowerCase() === 'd')) c.sendUi('ui:focus-address');
    else if (mod && (key === '+' || key === '=') && input.shift) c.zoom(1);
    else if (!isMac && input.alt && key === 'Home') c.navigate(store.get('homepage'));
    else if (!isMac && input.control && input.shift && key.toLowerCase() === 'i') c.active?.view.webContents.toggleDevTools();
    else if (key === 'Escape' && wc !== c.win.webContents && c.active?.loading) { c.active.view.webContents.stop(); handled = false; }
    else handled = false;

    if (handled) event.preventDefault();
  });
}

// Menu shortcuts act on the focused app window if there is one, otherwise
// on the active tab of the current browser window.
function withActive(fn) {
  return () => {
    const aw = appWindows.focused();
    if (aw) return fn(aw.view.webContents, null);
    const c = currentController();
    const wc = c?.active?.view.webContents;
    if (wc) fn(wc, c);
  };
}

function zoomWc(wc, dir, c) {
  if (dir === 0) wc.setZoomLevel(0);
  else wc.setZoomLevel(Math.max(-8, Math.min(9, wc.getZoomLevel() + dir * 0.5)));
  c?.sendState();
}

function appsSubmenu() {
  return [
    ...['PDF', 'Developer', 'Utilities'].flatMap((cat, i) => [
      ...(i ? [{ type: 'separator' }] : []),
      { label: cat, enabled: false },
      ...APPS.filter((a) => a.category === cat).map((a) => ({ label: a.name, click: () => openUrlSomewhere(a.url) })),
    ]),
  ];
}

function buildAppMenu() {
  const template = [
    ...(isMac ? [{
      label: APP_NAME,
      submenu: [
        { label: `About ${APP_NAME}`, click: () => openInternal(`${SETTINGS_URL}#about`) },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'Cmd+,', click: () => openInternal(SETTINGS_URL) },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => { const c = currentController(); if (c) { c.newTab(); c.win.focus(); } else new BrowserWin(); } },
        { label: 'New Window', accelerator: 'CmdOrCtrl+N', click: () => new BrowserWin() },
        { label: 'New Private Window', accelerator: 'CmdOrCtrl+Shift+N', click: () => new BrowserWin({ isPrivate: true }) },
        { label: 'Reopen Closed Tab', accelerator: 'CmdOrCtrl+Shift+T', click: () => currentController()?.reopenClosedTab() },
        { type: 'separator' },
        { label: 'Open File…', accelerator: 'CmdOrCtrl+O', click: () => openFile(currentController()) },
        { label: 'Open Location', accelerator: 'CmdOrCtrl+L', click: () => currentController()?.sendUi('ui:focus-address') },
        { label: 'Save Page As…', accelerator: 'CmdOrCtrl+S', click: () => savePage(currentController()) },
        { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: withActive((wc) => wc.print()) },
        { type: 'separator' },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => {
          const aw = appWindows.focused();
          if (aw) return aw.win.close();
          const c = currentController();
          if (c?.activeId) c.closeTab(c.activeId);
        } },
        { label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W', click: () => BrowserWindow.getFocusedWindow()?.close() },
        ...(isMac ? [] : [{ type: 'separator' }, { label: 'Settings', accelerator: 'Ctrl+,', click: () => openInternal(SETTINGS_URL) }, { label: 'Exit', role: 'quit' }]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'selectAll' },
        { type: 'separator' },
        { label: 'Find…', accelerator: 'CmdOrCtrl+F', click: () => currentController()?.sendUi('find:open') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: withActive((wc) => wc.reload()) },
        { label: 'Force Reload', accelerator: 'CmdOrCtrl+Shift+R', click: withActive((wc) => wc.reloadIgnoringCache()) },
        { type: 'separator' },
        { label: 'Show Bookmarks Bar', type: 'checkbox', accelerator: 'CmdOrCtrl+Shift+B', checked: store.get('showBookmarksBar'), click: (mi) => store.set('showBookmarksBar', mi.checked) },
        { type: 'separator' },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: withActive((wc, c) => zoomWc(wc, 1, c)) },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: withActive((wc, c) => zoomWc(wc, -1, c)) },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: withActive((wc, c) => zoomWc(wc, 0, c)) },
        { type: 'separator' },
        { label: 'Toggle Full Screen', accelerator: isMac ? 'Ctrl+Cmd+F' : 'F11', click: () => { const w = BrowserWindow.getFocusedWindow(); w?.setFullScreen(!w.isFullScreen()); } },
        { label: 'Developer Hub', accelerator: 'CmdOrCtrl+Shift+E', click: () => currentController()?.toggleDevHub() },
        { label: 'View on Devices', accelerator: 'CmdOrCtrl+Shift+M', click: () => currentController()?.openDevices() },
        { label: 'Developer Tools', accelerator: isMac ? 'Alt+Cmd+I' : 'F12', click: withActive((wc) => wc.toggleDevTools()) },
      ],
    },
    {
      label: 'History',
      submenu: [
        { label: 'Back', accelerator: isMac ? 'Cmd+[' : 'Alt+Left', click: withActive((wc) => wc.navigationHistory.goBack()) },
        { label: 'Forward', accelerator: isMac ? 'Cmd+]' : 'Alt+Right', click: withActive((wc) => wc.navigationHistory.goForward()) },
        { label: 'Home', accelerator: isMac ? 'Cmd+Shift+H' : undefined, click: () => currentController()?.navigate(store.get('homepage')) },
        { type: 'separator' },
        { label: 'Show All History', accelerator: 'CmdOrCtrl+H', click: () => openInternal(HISTORY_URL) },
        { label: 'Downloads', accelerator: isMac ? 'Cmd+Shift+J' : 'Ctrl+J', click: () => { const c = currentController(); if (c) downloadsMenu(c); } },
      ],
    },
    { label: 'Bookmarks', submenu: bookmarksSubmenu() },
    { label: 'Apps', submenu: appsSubmenu() },
    { label: 'Extensions', submenu: extensionsSubmenu(null) },
    {
      label: 'Window',
      submenu: [
        { label: 'Next Tab', accelerator: 'Ctrl+Tab', registerAccelerator: false, click: () => currentController()?.cycleTab(1) },
        { label: 'Previous Tab', accelerator: 'Ctrl+Shift+Tab', registerAccelerator: false, click: () => currentController()?.cycleTab(-1) },
        { type: 'separator' },
        { role: 'minimize' },
        ...(isMac ? [{ role: 'zoom' }, { type: 'separator' }, { role: 'front' }] : []),
      ],
    },
    {
      role: 'help',
      submenu: [
        { label: 'Visit GetConvertor', click: () => openUrlSomewhere(BRAND_URL) },
        { label: `About ${APP_NAME}`, click: () => openInternal(`${SETTINGS_URL}#about`) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ------------------------------------------------------------------ IPC

function on(channel, fn) {
  ipcMain.on(channel, (event, ...args) => {
    const c = controllerFor(event.sender);
    if (c && event.sender === c.win.webContents) fn(c, ...args);
  });
}

on('ui:ready', (c) => c.onUiReady());
on('ui:chrome-height', (c, h) => { c.chromeHeight = Math.max(0, Math.round(Number(h) || 0)); c.layout(); });
on('tab:new', (c) => c.newTab());
on('tab:close', (c, id) => c.closeTab(id));
on('tab:activate', (c, id) => c.activate(id));
on('tab:move', (c, id, to) => c.moveTab(id, to));
on('tab:menu', (c, id) => c.tabContextMenu(id));
on('nav:go', (c, input) => c.navigate(input));
on('nav:back', (c) => c.active?.view.webContents.navigationHistory.goBack());
on('nav:forward', (c) => c.active?.view.webContents.navigationHistory.goForward());
on('nav:reload', (c, hard) => (hard ? c.active?.view.webContents.reloadIgnoringCache() : c.active?.view.webContents.reload()));
on('nav:stop', (c) => c.active?.view.webContents.stop());
on('nav:home', (c) => c.navigate(store.get('homepage')));
on('bookmark:toggle', (c) => toggleBookmark(c));
on('bookmark:open', (c, url, newTab) => {
  if (typeof url !== 'string') return;
  if (newTab) c.newTab(url, { active: false });
  else c.navigate(url);
});
on('bookmark:menu', (c, url) => {
  if (typeof url !== 'string') return;
  c.popup([
    { label: 'Open in New Tab', click: () => c.newTab(url) },
    { label: 'Open in New Window', click: () => new BrowserWin({ urls: [url] }) },
    { label: 'Open in Private Window', click: () => new BrowserWin({ urls: [url], isPrivate: true }) },
    { type: 'separator' },
    { label: 'Copy Link', click: () => clipboard.writeText(url) },
    { label: 'Delete', click: () => store.removeBookmark(url) },
    { type: 'separator' },
    { label: 'Hide Bookmarks Bar', click: () => store.set('showBookmarksBar', false) },
  ]);
});
on('find:query', (c, text, opts) => {
  const wc = c.active?.view.webContents;
  if (!wc) return;
  if (text) wc.findInPage(String(text), { forward: opts?.forward !== false, findNext: !!opts?.findNext });
  else { wc.stopFindInPage('clearSelection'); c.sendUi('find:result', { matches: 0, activeMatchOrdinal: 0 }); }
});
on('find:stop', (c) => { c.active?.view.webContents.stopFindInPage('clearSelection'); c.active?.view.webContents.focus(); });
on('menu:main', (c) => c.mainMenu());
on('devhub:toggle', (c) => c.toggleDevHub());
on('devhub:tests', (c) => c.showTests());
on('site:menu', (c) => siteMenu(c));
on('menu:downloads', (c) => downloadsMenu(c));
on('menu:extensions', (c) => c.popup(extensionsSubmenu(c)));

// ------------------------------------------------------------ lifecycle

function urlsFromArgv(argv) {
  return argv.slice(app.isPackaged ? 1 : 2)
    .filter((a) => !a.startsWith('-'))
    .map((a) => (/^[a-z][a-z0-9+.-]*:/i.test(a) && !/^[a-z]:\\/i.test(a) ? a : fs.existsSync(a) ? pathToFileURL(path.resolve(a)).toString() : null))
    .map((u) => (u && /^convertium:/i.test(u) ? u.replace(/^convertium:/i, `${SCHEME}:`) : u))
    .filter((u) => u && new RegExp(`^(https?|file|${SCHEME}):`, 'i').test(u));
}

// `--cove-app=<id>` opens a GetConvertor app on its own (OS shortcuts use this;
// the pre-rename `--convertium-app=` still works).
function appIdsFromArgv(argv) {
  return argv.map((a) => /^--(?:cove|convertium)-app=([\w-]+)$/.exec(a)?.[1]).filter(Boolean);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const pendingOpen = [];
  let started = false;

  app.on('second-instance', (_e, argv) => {
    if (!started) return;
    const urls = urlsFromArgv(argv);
    const appIds = appIdsFromArgv(argv);
    appIds.forEach((id) => appWindows.openApp(id));
    if (urls.length) urls.forEach(openUrlSomewhere);
    else if (appIds.length) return;
    else { const c = currentController(); if (c) { c.win.show(); c.win.focus(); } else new BrowserWin(); }
  });

  app.on('open-url', (e, url) => { // macOS
    e.preventDefault();
    if (started) openUrlSomewhere(url); else pendingOpen.push(url);
  });
  app.on('open-file', (e, file) => { // macOS
    e.preventDefault();
    const url = pathToFileURL(file).toString();
    if (started) openUrlSomewhere(url); else pendingOpen.push(url);
  });

  app.whenReady().then(async () => {
    store = new Store();
    nativeTheme.themeSource = store.get('theme');
    nativeTheme.on('updated', () => { for (const c of controllers.values()) c.applyTheme(); });
    store.onChange((key) => {
      if (['bookmarks', 'searchEngine', 'homepage', 'showBookmarksBar'].includes(key)) buildAppMenu();
      if (key === 'bookmarks') for (const c of controllers.values()) c.sendState();
      if (key === 'bookmarks' || key === 'showBookmarksBar') for (const c of controllers.values()) c.sendBookmarks();
      if (key === 'theme') nativeTheme.themeSource = store.get('theme');
      if (key === 'reduceMotion') for (const c of controllers.values()) c.sendUi('ui:prefs', uiPrefs());
    });
    permissions.init(store);
    legacy.setup(store, {
      goBack: (wc) => { if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); },
      goForward: (wc) => { if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); },
      nativeUserAgent: NATIVE_UA,
      permissionStates: (ses, origin) => permissions.states(ses, origin),
      windowFor,
    });
    httpAuth.setup({ windowFor });
    ai.init(store);
    testlab.init(store, {
      getTabs: () => [...controllers.values()].flatMap((c) => [...c.tabs.values()].map((t) => t.view.webContents)),
      isTab: (wc) => [...controllers.values()].some((c) => c.tabs.get(wc.id)?.view.webContents === wc),
      onDevModeChanged: () => { for (const c of controllers.values()) c.sendState(); },
      openUrl: (u) => openUrlSomewhere(u),
    });
    devhub.init({ store, openSettings: (hash = '') => openInternal(`${SETTINGS_URL}${hash}`) });
    setInterval(sleepIdleTabs, 60 * 1000);
    setupSession(session.defaultSession, false);
    appWindows.init({ openInBrowser: (url) => openUrlSomewhere(url) });

    // Widevine: castLabs builds download/update the CDM via Chromium's component updater.
    if (components) {
      components.whenReady()
        .then(() => console.log('[drm]', widevineStatus().text))
        .catch((err) => console.error('[drm] Widevine CDM unavailable:', err));
    }

    ext = await setupExtensions(session.defaultSession, {
      createTab: async (details) => {
        const target = (details.windowId && controllers.get(details.windowId)) || currentController({ normalOnly: true }) || new BrowserWin({ urls: [] });
        const tab = target.newTab(details.url || NEWTAB_URL, { active: details.active !== false });
        return [tab.view.webContents, target.win];
      },
      selectTab: (wc, win) => {
        const c = !win.isDestroyed() && controllers.get(win.id);
        if (c && !c.suppressSelect && c.activeId !== wc.id) c.activate(wc.id);
      },
      removeTab: (wc, win) => {
        if (!win.isDestroyed()) controllers.get(win.id)?.closeTab(wc.id);
      },
      createWindow: async (details) => {
        const urls = Array.isArray(details.url) ? details.url : details.url ? [details.url] : undefined;
        return new BrowserWin({ urls, isPrivate: !!details.incognito }).win;
      },
      removeWindow: (win) => { if (!win.isDestroyed()) win.close(); },
    }, {
      uiWebContents: () => currentController({ normalOnly: true })?.win.webContents || null,
      focusedWindow: () => currentController({ normalOnly: true })?.win || null,
    });
    localExt.init(store);
    await localExt.loadAll(session.defaultSession);
    buildAppMenu();
    started = true;

    const urls = [...urlsFromArgv(process.argv), ...pendingOpen];
    const appIds = appIdsFromArgv(process.argv);
    const saved = store.get('startup') === 'restore' ? store.get('session') : [];
    if (appIds.length && !urls.length) appIds.forEach((id) => appWindows.openApp(id));
    else if (saved.length && !urls.length) saved.forEach((tabs) => new BrowserWin({ urls: tabs }));
    else new BrowserWin({ urls });

    app.on('activate', () => {
      if (controllers.size === 0) new BrowserWin();
    });
  });

  app.on('web-contents-created', (_e, wc) => {
    wc.on('will-attach-webview', (ev) => ev.preventDefault());
  });

  app.on('window-all-closed', () => {
    if (!isMac) app.quit();
  });

  app.on('before-quit', () => {
    testlab.abortAll();
    devices.abortAll();
    workspace.closeAll();
    saveSession();
    store?.flush();
  });
}
