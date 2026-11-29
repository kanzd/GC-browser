// Preload for a GetConvertor app window's title bar (src/ui/app.html).
const { contextBridge, ipcRenderer } = require('electron');

const SEND = new Set(['appwin:back', 'appwin:forward', 'appwin:reload', 'appwin:home', 'appwin:open-in-browser', 'appwin:icon']);

contextBridge.exposeInMainWorld('appwin', {
  info: () => ipcRenderer.invoke('appwin:info'),
  send(channel, ...args) {
    if (SEND.has(channel)) ipcRenderer.send(channel, ...args);
  },
  onState(fn) {
    ipcRenderer.on('appwin:state', (_e, s) => fn(s));
  },
});
