// Preload for the screen-sharing picker (src/ui/share.html).
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('shareApi', {
  onInit: (fn) => ipcRenderer.on('share:init', (_e, data) => fn(data)),
  done: (choice) => ipcRenderer.send('share:done', choice),
});
