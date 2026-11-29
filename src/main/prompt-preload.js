// Preload for the prompt() dialog window (src/ui/prompt.html).
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('promptApi', { done: (value) => ipcRenderer.send('prompt:done', value) });
