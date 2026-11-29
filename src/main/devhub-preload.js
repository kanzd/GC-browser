// Preload for the Developer Hub dock (src/devhub). Trusted internal UI only.
const { contextBridge, ipcRenderer } = require('electron');

const EVENTS = new Set(['hub:net', 'hub:console', 'hub:tab', 'hub:ai', 'hub:ws', 'hub:tests', 'hub:pane']);
contextBridge.exposeInMainWorld('hub', {
  call: (method, ...args) => ipcRenderer.invoke('devhub:call', method, ...args),
  on(channel, fn) { if (EVENTS.has(channel)) ipcRenderer.on(channel, (_e, payload) => fn(payload)); },
});
