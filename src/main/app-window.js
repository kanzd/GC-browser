// GetConvertor app windows: each tool runs in its own window with a slim title
// bar (no tabs, no address bar), like an installed app. Navigation is scoped
// to getconvertor.com; links elsewhere open in a normal browser window.
const path = require('path');
const fs = require('fs');
const {
  BrowserWindow, WebContentsView, ipcMain, Menu, clipboard, nativeImage, nativeTheme,
} = require('electron');
const { getApp } = require('./apps');
const { ICON, CHROME_COLORS, isMac, isWin } = require('./constants');

const TITLEBAR = 40;
const SCOPE = /(^|\.)getconvertor\.com$/i;
const windows = new Map(); // app id -> AppWin
let deps = { openInBrowser: () => {} };

const inScope = (url) => {
  try { return SCOPE.test(new URL(url).hostname); } catch { return false; }
};
const colors = () => (nativeTheme.shouldUseDarkColors ? CHROME_COLORS.dark : CHROME_COLORS.light);

class AppWin {
  constructor(app) {
    this.app = app;
    this.htmlFullscreen = false;
    const c = colors();
    this.win = new BrowserWindow({
      width: 1180,
      height: 800,
      minWidth: 420,
      minHeight: 320,
      title: app.name,
      backgroundColor: c.bg,
      autoHideMenuBar: true,
      show: false,
      icon: fs.existsSync(ICON) ? ICON : undefined,
      ...(isMac
        ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 13 } }
        : isWin ? { titleBarStyle: 'hidden', titleBarOverlay: { color: c.bg, symbolColor: c.symbol, height: TITLEBAR } } : {}),
      webPreferences: {
        preload: path.join(__dirname, 'app-preload.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    this.win.loadFile(path.join(__dirname, '..', 'ui', 'app.html'), { query: { platform: process.platform } });
    this.win.once('ready-to-show', () => this.win.show());
    this.win.webContents.on('will-navigate', (e) => e.preventDefault());

    this.view = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true } });
    this.view.setBackgroundColor('#ffffff');
    this.win.contentView.addChildView(this.view);
    const wc = this.view.webContents;

    const send = () => this.sendState();
    wc.on('did-start-loading', send);
    wc.on('did-stop-loading', send);
    wc.on('did-navigate', send);
    wc.on('did-navigate-in-page', send);
    wc.on('page-title-updated', send);

    // Stay inside GetConvertor; everything else goes to the browser.
    wc.on('will-navigate', (e, url) => {
      if (!inScope(url)) { e.preventDefault(); deps.openInBrowser(url); }
    });
    wc.setWindowOpenHandler(({ url }) => {
      if (url && url !== 'about:blank') deps.openInBrowser(url);
      return { action: 'deny' };
    });

    wc.on('enter-html-full-screen', () => { this.htmlFullscreen = true; this.win.setFullScreen(true); this.layout(); });
    wc.on('leave-html-full-screen', () => { this.htmlFullscreen = false; this.win.setFullScreen(false); this.layout(); });
    wc.on('context-menu', (_e, p) => this.contextMenu(p));
    wc.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && input.key === 'F5') { e.preventDefault(); wc.reload(); }
    });

    this.win.on('resize', () => this.layout());
    this.win.on('closed', () => {
      windows.delete(app.id);
      if (!wc.isDestroyed()) wc.close();
    });
    this.layout();
    wc.loadURL(app.url);
  }

  layout() {
    const [width, height] = this.win.getContentSize();
    const top = this.htmlFullscreen ? 0 : TITLEBAR;
    this.view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
  }

  sendState() {
    const wc = this.view.webContents;
    if (this.win.isDestroyed() || wc.isDestroyed()) return;
    this.win.webContents.send('appwin:state', {
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      pageTitle: wc.getTitle(),
    });
  }

  applyTheme() {
    if (this.win.isDestroyed()) return;
    const c = colors();
    this.win.setBackgroundColor(c.bg);
    if (isWin) this.win.setTitleBarOverlay({ color: c.bg, symbolColor: c.symbol, height: TITLEBAR });
  }

  contextMenu(p) {
    const wc = this.view.webContents;
    const items = [];
    if (p.linkURL) {
      items.push(
        { label: 'Open Link in Convertium', click: () => deps.openInBrowser(p.linkURL) },
        { label: 'Copy Link Address', click: () => clipboard.writeText(p.linkURL) },
        { type: 'separator' },
      );
    }
    if (p.isEditable) {
      items.push({ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' });
    } else if (p.selectionText) {
      items.push({ role: 'copy' }, { type: 'separator' });
    }
    if (p.mediaType === 'image' && p.srcURL) {
      items.push({ label: 'Save Image As…', click: () => wc.downloadURL(p.srcURL) }, { label: 'Copy Image', click: () => wc.copyImageAt(p.x, p.y) }, { type: 'separator' });
    }
    items.push(
      { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: 'Reload', click: () => wc.reload() },
      { label: 'Open in Convertium', click: () => deps.openInBrowser(wc.getURL()) },
      { type: 'separator' },
      { label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) },
    );
    Menu.buildFromTemplate(items).popup({ window: this.win });
  }
}

function fromSender(sender) {
  const win = BrowserWindow.fromWebContents(sender);
  if (!win) return null;
  for (const a of windows.values()) if (a.win === win) return a;
  return null;
}

function onApp(channel, fn) {
  ipcMain.on(channel, (e, ...args) => { const a = fromSender(e.sender); if (a) fn(a, ...args); });
}

onApp('appwin:back', (a) => a.view.webContents.navigationHistory.goBack());
onApp('appwin:forward', (a) => a.view.webContents.navigationHistory.goForward());
onApp('appwin:reload', (a) => (a.view.webContents.isLoading() ? a.view.webContents.stop() : a.view.webContents.reload()));
onApp('appwin:home', (a) => a.view.webContents.loadURL(a.app.url));
onApp('appwin:open-in-browser', (a) => deps.openInBrowser(a.view.webContents.getURL()));
onApp('appwin:icon', (a, dataUrl) => {
  // The title bar renders the app's tile; use it as this window's taskbar icon.
  if (!isMac && typeof dataUrl === 'string' && dataUrl.startsWith('data:image/png;base64,')) {
    const img = nativeImage.createFromDataURL(dataUrl);
    if (!img.isEmpty()) a.win.setIcon(img);
  }
});
ipcMain.handle('appwin:info', (e) => {
  const a = fromSender(e.sender);
  if (!a) return null;
  setTimeout(() => a.sendState(), 0);
  const { id, name, color, icon, category } = a.app;
  return { id, name, color, icon, category };
});

module.exports = {
  init(d) {
    deps = { ...deps, ...d };
    nativeTheme.on('updated', () => { for (const a of windows.values()) a.applyTheme(); });
  },
  openApp(id) {
    const app = getApp(id);
    if (!app) return null;
    let a = windows.get(id);
    if (a && !a.win.isDestroyed()) {
      if (a.win.isMinimized()) a.win.restore();
      a.win.focus();
      return a;
    }
    a = new AppWin(app);
    windows.set(id, a);
    return a;
  },
  // The app window that currently has focus, if any (for menu shortcuts).
  focused() {
    const win = BrowserWindow.getFocusedWindow();
    if (!win) return null;
    for (const a of windows.values()) if (a.win === win) return a;
    return null;
  },
};
