'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('faderDeckUpdate', {
  start: () => ipcRenderer.invoke('faderdeck-update:start'),
  status: () => ipcRenderer.invoke('faderdeck-update:status'),
  open: () => ipcRenderer.invoke('faderdeck-update:open'),
});
