// Legacy website compatibility (main process half; see legacy-preload.js):
// per-site browser identity (user agent), prompt()/showModalDialog() dialogs,
// Backspace navigation, and per-session certificate exceptions.
const path = require('path');
const { pathToFileURL } = require('url');
const { app, BrowserWindow, ipcMain, dialog } = require('electron');

// Cove's own pages (browser UI, dialogs, Developer Hub) never get legacy shims.
const APP_FILES = pathToFileURL(path.join(__dirname, '..')).href;

const PRELOAD = path.join(__dirname, 'legacy-preload.js');

// Browser identities old sites recognise. Many old sites block "unknown"
// browsers or only enable features for the browser they were built for.
const PROFILES = {
  ie11: { name: 'Internet Explorer 11', ua: 'Mozilla/5.0 (Windows NT 10.0; WOW64; Trident/7.0; rv:11.0) like Gecko' },
  chrome49: { name: 'Chrome 49 (Windows XP era)', ua: 'Mozilla/5.0 (Windows NT 5.1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/49.0.2623.112 Safari/537.36' },
  firefox52: { name: 'Firefox 52 ESR', ua: 'Mozilla/5.0 (Windows NT 6.1; rv:52.0) Gecko/20100101 Firefox/52.0' },
  safari: { name: 'Safari (macOS)', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15' },
  mobile: { name: 'Mobile (Android)', ua: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36' },
};

let store = null;
let deps = { goBack: () => {}, goForward: () => {} };
const certExceptions = new Set(); // hosts allowed despite certificate errors (this run only)
const dialogs = new Map(); // dialog webContents id -> { args, returnValue, event }

const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } };

// Google's sign-in pages. Everywhere else Cove presents a plain Chrome user agent
// (main.js), because many sites refuse "Electron" ones. Google refuses sign-in from
// Electron-based browsers that claim to be Chrome ("This browser or app may not be
// secure"): Electron's Chromium can't send everything real Chrome does, so the claim
// doesn't add up. Cove's real identity (Cove on Chromium, via Electron) is accepted,
// so these pages get exactly that (page-guards.js), and no page patches (see
// legacy:site-info).
const SIGNIN_HOSTS = new Set(['accounts.google.com', 'accounts.youtube.com']);
let nativeUA = null; // Electron's default user agent, before main.js cleans it
const isSigninUrl = (url) => /^https:/i.test(url) && SIGNIN_HOSTS.has(hostOf(url));

// The user agent a URL should get, or null for Cove's normal one. Sign-in pages come
// first: a compatibility profile set on google.com must not break signing in.
function userAgentFor(url) {
  if (nativeUA && isSigninUrl(url)) return nativeUA;
  const id = profileFor(hostOf(url));
  return id ? PROFILES[id].ua : null;
}

// Which compat profile applies to a host (exact host or a parent domain).
function profileFor(host) {
  const map = store.get('siteCompat') || {};
  for (let h = host; h; h = h.includes('.') ? h.slice(h.indexOf('.') + 1) : '') {
    if (map[h] && PROFILES[map[h]]) return map[h];
    if (!h.includes('.')) break;
  }
  return null;
}

// --- prompt() ---------------------------------------------------------

function showPrompt(parent, message, def) {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      parent: parent || undefined, modal: !!parent, width: 460, height: 210, resizable: false,
      minimizable: false, maximizable: false, autoHideMenuBar: true, show: false, title: 'Prompt',
      webPreferences: { preload: path.join(__dirname, 'prompt-preload.js'), sandbox: true, contextIsolation: true },
    });
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); if (!win.isDestroyed()) win.destroy(); } };
    win.__promptFinish = finish;
    win.loadFile(path.join(__dirname, '..', 'ui', 'prompt.html'), { query: { message: message.slice(0, 2000), value: def.slice(0, 2000) } });
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => finish(null));
  });
}

ipcMain.on('prompt:done', (event, value) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  win?.__promptFinish?.(value === null ? null : String(value));
});

// --- showModalDialog() ------------------------------------------------

function showModal(parent, url, args, features) {
  return new Promise((resolve) => {
    const num = (k, d) => { const m = new RegExp(`${k}\\s*[:=]\\s*(\\d+)`, 'i').exec(features); return m ? Number(m[1]) : d; };
    const win = new BrowserWindow({
      parent: parent || undefined, modal: !!parent, width: num('dialogWidth', 640), height: num('dialogHeight', 480),
      autoHideMenuBar: true, show: false, title: '',
      webPreferences: { sandbox: true, contextIsolation: true, session: parent?.webContents.session },
    });
    const id = win.webContents.id;
    dialogs.set(id, { args, returnValue: null });
    let settled = false;
    const settle = (v) => { if (!settled) { settled = true; resolve(v); } };
    // Safety net: if the dialog can't start (e.g. it shares the blocked opener's
    // process), unblock the opener and let the dialog carry on as a normal window.
    const guard = setTimeout(() => settle(null), 5000);
    win.webContents.once('dom-ready', () => clearTimeout(guard));
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => { clearTimeout(guard); const d = dialogs.get(id); dialogs.delete(id); settle(d ? d.returnValue : null); });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.loadURL(url).catch(() => {});
  });
}

function setup(s, d = {}) {
  store = s;
  deps = { ...deps, ...d };
  nativeUA = d.nativeUserAgent || null;

  ipcMain.on('legacy:site-info', (event, url) => {
    // Cove's own pages, and Google's sign-in pages (which must see an unmodified browser).
    if (String(url).startsWith(APP_FILES) || isSigninUrl(String(url))) { event.returnValue = { off: true }; return; }
    const host = hostOf(url);
    const dlg = dialogs.get(event.sender.id);
    const isTop = !!event.senderFrame && !event.senderFrame.parent;
    let origin = '';
    try { origin = event.senderFrame?.origin || new URL(url).origin; } catch { /* opaque */ }
    event.returnValue = {
      ie: profileFor(host) === 'ie11',
      backspace: !!store.get('backspaceBack') && isTop,
      isDialog: !!dlg && isTop,
      dialogArguments: dlg && isTop ? dlg.args : undefined,
      perms: deps.permissionStates ? deps.permissionStates(event.sender.session, origin) : {},
      passkeyUi: process.platform !== 'win32', // Windows shows its own passkey window
    };
  });

  // Permissions API: the current state of one permission for the calling frame.
  ipcMain.handle('legacy:perm-state', (event, name) => {
    let origin = '';
    try { origin = event.senderFrame?.origin || ''; } catch { /* gone */ }
    return deps.permissionStates ? deps.permissionStates(event.sender.session, origin)[name] || null : null;
  });

  // Passkey / security-key requests: Electron has no window for these, so a request
  // would wait forever. Show one, with Cancel; the page closes it when it finishes.
  const passkeyDialogs = new Map(); // `${webContents id}:${ticket}` -> AbortController
  ipcMain.handle('legacy:passkey-start', async (event, ticket, kind) => {
    const key = `${event.sender.id}:${ticket}`;
    const ac = new AbortController();
    passkeyDialogs.set(key, ac);
    const parent = deps.windowFor?.(event.sender) || BrowserWindow.fromWebContents(event.sender);
    const host = hostOf(event.senderFrame?.url || event.sender.getURL()) || 'This site';
    const opts = {
      type: 'info',
      title: kind === 'create' ? 'Create a passkey' : 'Sign in with a passkey',
      message: kind === 'create' ? `${host} wants to create a passkey or register a security key.` : `${host} wants you to use a passkey or security key.`,
      detail: 'If you have a USB security key, insert it and touch it now.\n\n'
        + 'Passkeys saved on your phone or in a password manager can\'t be used in Cove yet. Cancel, then choose another way to sign in.',
      buttons: ['Cancel'], defaultId: 0, cancelId: 0, noLink: true, signal: ac.signal,
    };
    try {
      await (parent ? dialog.showMessageBox(parent, opts) : dialog.showMessageBox(opts));
    } catch { /* closed */ }
    passkeyDialogs.delete(key);
    return ac.signal.aborted ? 'done' : 'cancel';
  });
  ipcMain.on('legacy:passkey-end', (event, ticket) => {
    const key = `${event.sender.id}:${ticket}`;
    passkeyDialogs.get(key)?.abort();
    passkeyDialogs.delete(key);
  });

  ipcMain.on('legacy:prompt', async (event, message, def) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    event.returnValue = await showPrompt(parent, message, def);
  });

  ipcMain.on('legacy:modal', async (event, url, args, features) => {
    if (!/^(https?|file):/i.test(url)) { event.returnValue = null; return; }
    const parent = BrowserWindow.fromWebContents(event.sender);
    event.returnValue = await showModal(parent, url, args, features);
  });

  ipcMain.on('legacy:dialog-return', (event, value) => {
    const d = dialogs.get(event.sender.id);
    if (d) d.returnValue = value;
  });

  ipcMain.on('legacy:backspace', (event, dir) => {
    if (!store.get('backspaceBack')) return;
    if (dir === 'forward') deps.goForward(event.sender); else deps.goBack(event.sender);
  });

  // Certificate exceptions the user accepted on an error page (this run only).
  app.on('certificate-error', (event, _wc, url, _error, _cert, callback) => {
    if (certExceptions.has(hostOf(url))) { event.preventDefault(); callback(true); } else callback(false);
  });
}

module.exports = {
  PROFILES,
  setup,
  // Register the legacy preload on a session (normal and private). The per-site user
  // agent is applied per page (page-guards.js), not with session.webRequest: any
  // listener there turns off chrome.webRequest for extensions (ad blockers).
  attachSession(ses) {
    ses.registerPreloadScript({ id: 'cove-legacy', type: 'frame', filePath: PRELOAD });
  },
  profileFor,
  userAgentFor,
  isSigninUrl,
  setSiteProfile(host, id) {
    const map = { ...(store.get('siteCompat') || {}) };
    if (id && PROFILES[id]) map[host] = id; else delete map[host];
    store.set('siteCompat', map);
  },
  allowCertificate: (host) => { if (host) certExceptions.add(host.toLowerCase()); },
  hostOf,
};
