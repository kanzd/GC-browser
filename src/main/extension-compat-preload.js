// Extension compatibility preload. Runs in extension service workers and
// chrome-extension:// pages, before electron-chrome-extensions freezes the
// `chrome` object, and fills in Chrome APIs that Electron doesn't provide:
//   runtime.onInstalled (dispatch), commands (onCommand/getAll), sidePanel,
//   identity (launchWebAuthFlow / getRedirectURL), tts.
// The work itself happens in the main process (extension-compat.js).
const { contextBridge, ipcRenderer } = require('electron');

const isWorker = process.type === 'service-worker';
const isExtensionPage = typeof location !== 'undefined' && location.protocol === 'chrome-extension:';

function mainWorld(isWorker) {
  const bridge = globalThis.__cvCompat;
  delete globalThis.__cvCompat;
  if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.id || !bridge) return;

  // Wrap an async implementation so it supports both promise and callback styles.
  const api = (impl) => function (...args) {
    const cb = typeof args[args.length - 1] === 'function' ? args.pop() : null;
    const p = Promise.resolve().then(() => impl(...args));
    if (!cb) return p;
    p.then((r) => cb(r), (err) => { console.warn(`[Convertium] ${err && err.message}`); cb(undefined); });
    return undefined;
  };
  const makeEvent = () => {
    const ls = new Set();
    return {
      addListener: (f) => { ls.add(f); },
      removeListener: (f) => { ls.delete(f); },
      hasListener: (f) => ls.has(f),
      hasListeners: () => ls.size > 0,
      __dispatch: (...a) => ls.forEach((f) => { try { f(...a); } catch (e) { console.error(e); } }),
    };
  };
  const define = (obj, name, value) => {
    if (obj[name] !== undefined) return;
    try { Object.defineProperty(obj, name, { value, enumerable: true, configurable: true, writable: true }); } catch { /* frozen */ }
  };
  const manifest = chrome.runtime.getManifest();

  // --- sidePanel -------------------------------------------------------
  const panel = { path: manifest.side_panel && manifest.side_panel.default_path, enabled: true, behavior: { openPanelOnActionClick: false } };
  define(chrome, 'sidePanel', {
    setOptions: api(async (o = {}) => { if (o.path) panel.path = o.path; if (o.enabled !== undefined) panel.enabled = !!o.enabled; }),
    getOptions: api(async () => ({ path: panel.path, enabled: panel.enabled })),
    setPanelBehavior: api(async (b = {}) => { panel.behavior = { ...panel.behavior, ...b }; }),
    getPanelBehavior: api(async () => panel.behavior),
    open: api(async (o = {}) => bridge.invoke('side-panel-open', { path: panel.path, tabId: o.tabId, windowId: o.windowId })),
  });

  // --- identity --------------------------------------------------------
  define(chrome, 'identity', {
    getRedirectURL: (path = '') => `https://${chrome.runtime.id}.chromiumapp.org/${String(path).replace(/^\//, '')}`,
    launchWebAuthFlow: api(async (d = {}) => bridge.invoke('auth-flow', { url: d.url, interactive: d.interactive !== false })),
    getAuthToken: api(async () => { throw new Error('chrome.identity.getAuthToken is not supported in Convertium'); }),
    removeCachedAuthToken: api(async () => {}),
    clearAllCachedAuthTokens: api(async () => {}),
    getProfileUserInfo: api(async () => ({ email: '', id: '' })),
    getAccounts: api(async () => []),
    onSignInChanged: makeEvent(),
  });

  // --- tts -------------------------------------------------------------
  define(chrome, 'tts', {
    speak: api(async (text, options = {}) => {
      const { lang, rate, pitch, volume, voiceName, onEvent } = options;
      if (typeof onEvent === 'function') onEvent({ type: 'start', charIndex: 0 });
      await bridge.invoke('tts-speak', String(text), { lang, rate, pitch, volume, voiceName, enqueue: !!options.enqueue });
      if (typeof onEvent === 'function') onEvent({ type: 'end', charIndex: String(text).length });
    }),
    stop: api(async () => bridge.invoke('tts-stop')),
    pause: api(async () => bridge.invoke('tts-pause')),
    resume: api(async () => bridge.invoke('tts-resume')),
    isSpeaking: api(async () => bridge.invoke('tts-is-speaking')),
    getVoices: api(async () => bridge.invoke('tts-voices')),
    onVoicesChanged: makeEvent(),
  });

  // --- commands --------------------------------------------------------
  define(chrome, 'commands', {});
  const cmds = chrome.commands;
  if (cmds) {
    define(cmds, 'onCommand', makeEvent());
    // Electron may expose a native onCommand that never fires: also record its
    // listeners so we can dispatch to them ourselves.
    if (cmds.onCommand && !cmds.onCommand.__dispatch) {
      const ev = cmds.onCommand;
      const ls = new Set();
      const add = ev.addListener.bind(ev);
      const remove = ev.removeListener ? ev.removeListener.bind(ev) : () => {};
      try {
        ev.addListener = (f) => { ls.add(f); return add(f); };
        ev.removeListener = (f) => { ls.delete(f); return remove(f); };
        ev.__dispatch = (...a) => ls.forEach((f) => { try { f(...a); } catch (e) { console.error(e); } });
      } catch { /* not writable */ }
    }
    define(cmds, 'getAll', api(async () => Object.entries(manifest.commands || {}).map(([name, c]) => ({
      name, description: c.description || '', shortcut: (c.suggested_key && (c.suggested_key.default || '')) || '',
    }))));
    bridge.on('command', (name, tab) => {
      if (cmds.onCommand && cmds.onCommand.__dispatch) cmds.onCommand.__dispatch(name, tab);
    });
  }

  // --- `browser` namespace ---------------------------------------------
  // Chromium also exposes a separate `browser` object (used by e.g. uBlock
  // Origin: `self.browser || self.chrome`). It lacks the APIs added by us and by
  // electron-chrome-extensions, so mirror them with live getters onto `chrome`
  // (which that library may still replace before freezing it).
  const ns = globalThis.browser;
  if (ns && ns !== chrome) {
    ['action', 'browserAction', 'commands', 'contextMenus', 'cookies', 'downloads', 'extension', 'i18n',
      'identity', 'notifications', 'permissions', 'privacy', 'runtime', 'sidePanel', 'storage', 'tabs',
      'tts', 'webNavigation', 'windows'].forEach((key) => {
      if (ns[key] !== undefined) return;
      try { Object.defineProperty(ns, key, { get: () => chrome[key], enumerable: true, configurable: true }); } catch { /* frozen */ }
    });
  }

  // --- runtime.onInstalled (service worker only) -----------------------
  if (isWorker && chrome.runtime.onInstalled) {
    const listeners = new Set();
    const ev = chrome.runtime.onInstalled;
    const add = ev.addListener.bind(ev);
    try { ev.addListener = (f) => { listeners.add(f); return add(f); }; } catch { /* not writable */ }
    bridge.on('installed', (details) => setTimeout(() => listeners.forEach((f) => { try { f(details); } catch (e) { console.error(e); } }), 50));
  }
}

if (isWorker || isExtensionPage) {
  try {
    contextBridge.exposeInMainWorld('__cvCompat', {
      invoke: (channel, ...args) => ipcRenderer.invoke(`cv-compat:${channel}`, ...args),
      on: (channel, fn) => { ipcRenderer.on(`cv-compat:${channel}`, (_e, ...args) => fn(...args)); },
    });
    contextBridge.executeInMainWorld({ func: mainWorld, args: [isWorker] });
  } catch (err) {
    console.error('[Convertium] extension compatibility layer failed:', err);
  }
}
