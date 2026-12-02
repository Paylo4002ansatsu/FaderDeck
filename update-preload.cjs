'use strict';

/* global process */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('faderDeckUpdate', {
  start: () => ipcRenderer.invoke('faderdeck-update:start'),
  status: () => ipcRenderer.invoke('faderdeck-update:status'),
  open: () => ipcRenderer.invoke('faderdeck-update:open'),
});

contextBridge.exposeInMainWorld('faderDeckMidi', {
  platform: process.platform,
  status: () => ipcRenderer.invoke('faderdeck-midi:status'),
  selectOutput: (name) => ipcRenderer.invoke('faderdeck-midi:select', name),
  openLoopMidi: () => ipcRenderer.invoke('faderdeck-midi:open-loopmidi'),
});
