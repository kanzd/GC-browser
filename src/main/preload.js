// Preload for the browser chrome (tab strip + toolbar). Exposes a minimal,
// whitelisted IPC bridge; web pages in tabs never get this preload.
const { contextBridge, ipcRenderer } = require('electron');

const SEND = new Set([
  'ui:ready', 'ui:chrome-height',
  'tab:new', 'tab:close', 'tab:activate', 'tab:move', 'tab:menu',
  'nav:go', 'nav:back', 'nav:forward', 'nav:reload', 'nav:stop', 'nav:home',
  'bookmark:toggle', 'bookmark:open', 'bookmark:menu',
  'find:query', 'find:stop',
  'menu:main', 'menu:downloads', 'menu:extensions',
  'devhub:toggle', 'devhub:tests', 'site:menu',
]);

const RECEIVE = new Set([
  'tabs:state', 'bookmarks:state', 'downloads:state',
  'ui:focus-address', 'ui:fullscreen', 'find:open', 'find:result',
  'devhub:state', 'ui:prefs',
]);

contextBridge.exposeInMainWorld('cv', {
  send(channel, ...args) {
    if (SEND.has(channel)) ipcRenderer.send(channel, ...args);
  },
  on(channel, fn) {
    if (RECEIVE.has(channel)) ipcRenderer.on(channel, (_e, ...args) => fn(...args));
  },
});

// Extension action buttons (<browser-action-list>). Extensions are disabled in
// private windows, so the element is only made available in normal windows.
if (new URLSearchParams(location.search).get('private') !== '1') {
  try {
    require('electron-chrome-extensions/browser-action').injectBrowserAction();
  } catch (err) {
    console.error('Extension toolbar unavailable:', err);
  }
}
